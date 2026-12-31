/**
 * TRSS-Yunzai 抖音适配器（jumpbyte-plugin）
 *
 * 把 jumpbyte-bot 网关（Go，抖音 IM 协议实现）接入 Yunzai 的事件与 Bot 体系，
 * 让抖音私信 / 群聊像 QQ 一样被普通插件收发。
 *
 * 网关本身也由本插件托管：Yunzai 启动时自动检测 Go（缺了装一份便携版）、拉源码、编译、
 * 把网关当子进程跑起来，用户只需扫一次码。手动跑网关是第二选择（见 auto.enable）。
 *
 * 结构：
 *   index.js            —— 装配：加载配置、实例化适配器、注册到 Bot.adapter、配置指令
 *   Model/config.js     —— 配置定义（config/jumpbyte.yaml）
 *   Model/api.js        —— 网关客户端（HTTP 动作 + WS 事件流 + 重连）
 *   Model/gateway.js    —— 网关工作目录：读 bot.json / 监视登录二维码
 *   Model/media.js      —— 会话标识与媒体字节转换
 *   Model/toolchain.js  —— Go 工具链：检测系统 go，缺失就装便携版（sha256 校验）
 *   Model/runner.js     —— 网关进程托管：取源码 → 编译 → 启动 → 守活
 *   Model/selfupdate.js —— 插件自更新（#jp更新）
 *   Model/adapter.js    —— 协议映射（事件↔Yunzai、segment↔网关动作、Bot 对象契约）
 *
 * 注意两件事：
 *   1. JiuLi 模块图热重载时接管原适配器，保留在线账号与主号网关。
 *   2. **本文件只能导出 plugin 子类**。loader 的插件准入判据是 `if (!p?.prototype) return`
 *      （lib/plugins/loader.js#151），而函数声明是有 prototype 的 —— 导出一个普通函数会被
 *      `new` 出来当插件，随后 `collectTask(init.task…)` 读 `undefined.cron` 抛异常，
 *      整个插件加载失败、适配器注册不上。要给外部用的函数放 Model/ 下。
 */
logger.info(logger.yellow("- 正在加载 抖音适配器插件"))

import path from "node:path"
import { directory, directoryRule } from "./Model/directory.js"
import { describeForward } from "./Model/forward.js"
import common from "../../lib/common/common.js"
import { config, configSave } from "./Model/config.js"
import { helpCard, statusCard, replyCard } from "./Model/cards.js"
import { deliverPanel } from "./Model/panel-delivery.js?qqbot=1"
import { installPanel, panelOrigin } from "./Model/panel.js?line=2"
import { InputError, Spark } from "./Model/spark.js?line=2"
import { bindQQ } from "./Model/spark-report.js?qq=1"
import { Access } from "./Model/access.js"
import { GatewayPool } from "./Model/gateway-pool.js"
import JumpByteAdapter from "./Model/adapter.js"
import { updatePlugin } from "./Model/selfupdate.js"
import {
  QR_TTL,
  forgetQRCode,
  readAccountConf,
  readGatewayConf,
  rememberOperator,
  takeQRCode,
} from "./Model/gateway.js"

// 热重载保留 WS、按 UID 保存的计划和执行记录。新面板首次同步时再核对可发送的群。
const previous = Bot.adapter.find(a=>a.path==="JumpByte" && a.id==="douyin")
const adapter = previous || new JumpByteAdapter()
if (previous) {
  Object.setPrototypeOf(adapter,JumpByteAdapter.prototype)
  if (adapter.spark) Object.setPrototypeOf(adapter.spark,Spark.prototype)
  adapter.panel?.retire()
} else Bot.adapter.push(adapter)
const operator = e => JSON.stringify([String(e.self_id),String(e.user_id),e.bot?.adapter?.id])
let panel, publicOrigin = "", invalidOrigin=false
if (Bot.express?.use) {
  try {
    try {
      if (config.panel_origin) publicOrigin = panelOrigin(config.panel_origin)
    } catch {
      invalidOrigin=true
      Bot.makeLog("error","panel_origin 配置无效，面板仅提供本机链接", "JumpByte")
    }
    // 首次从旧版本接管时，其定时器没有外部句柄，继续复用该轮调度，避免重复续火。
    adapter.externalTick ??= !!adapter.spark && !adapter.panel
    panel = installPanel(Bot.express, adapter.spark, publicOrigin, {externalTick:adapter.externalTick})
    adapter.panel = panel
    adapter.spark = panel.spark
    const loader=await import("../../lib/plugins/loader.js").then(m=>m.default).catch(()=>null)
    adapter.spark.access=new Access(adapter.spark,loader)
    if(!adapter.spark.access.install())Bot.makeLog("warn","当前框架不支持 JumpByte 插件限制","JumpByte")
    else Bot.makeLog("mark","已接入抖音消息插件限制","JumpByte")
    adapter.spark.browserEnabled = config.browser_friends === true
    if (!adapter.spark.browserEnabled) adapter.spark.web.stop()
    try {
      if (adapter.pool) Object.setPrototypeOf(adapter.pool, GatewayPool.prototype)
      else adapter.pool = new GatewayPool(adapter)
      adapter.spark.pool = adapter.pool
      if (previous && adapter.runner) adapter.pool.restore().catch(()=>Bot.makeLog("error","副号恢复失败","JumpByte"))
    } catch { Bot.makeLog("error","无法读取副号目录，保留主号连接","JumpByte") }
    if(previous)Bot.makeLog("mark","已热接管网关和会话，保留现有连接","JumpByte")
  } catch {
    Bot.makeLog("error","续火面板初始化失败，请核对 data/jumpbyte/spark 目录及配置", "JumpByte")
  }
}

/**
 * 部署互斥锁。
 *
 * 放模块作用域而不是类字段：loader 每条消息都 `new` 一个插件实例（lib/plugins/loader.js），
 * 实例字段拦不住第二条 `#jp安装` —— 而两次并发部署会同时 `go build` 同一个产物文件。
 */
let deploying = false

/**
 * 适配器配置指令。
 *
 * 指令前缀用 `#jp…`（jumpbyte 的缩写），照 ICQQ 适配器 `#Q设置` 的思路——用协议/后端名当
 * 前缀。不能用 `#抖音…`：同目录的 hl-douyin-plugin 已占了整套
 * `^#?(dy|抖音)(账号|设置|状态|帮助|菜单|登录|…)`，撞车时 priority 小的那个会把指令吃掉。
 *
 * 正则里写 `[Jj][Pp]` 而不是加 `i` 标志：loader 用 `new RegExp(i.reg)` 编译，不传标志位
 * （见 lib/plugins/loader.js#165），大小写只能写在字符类里，ICQQ 的 `^#[Qq]+账号` 同理。
 *
 * 带参数的那几条**不写 `$`**，于是前缀与参数之间的空格可有可无 —— `#jp验证码123456` 与
 * `#jp验证码 123456` 都能进 `SmsCode()`，参数之间才靠空格分隔（见 `arg()`）。也正因如此
 * 它们不在正则里强制要求参数：漏参数时让处理函数回一句用法提示，比正则不匹配、机器人装死
 * 要好排查。无参数的那几条一律带 `$`，免得 `#jp状态哈哈` 也被吃掉。
 */
export class JumpByteAdapterPlugin extends plugin {
  constructor() {
    super({
      name: "JumpByteAdapter",
      dsc: "抖音适配器设置",
      event: "message",
      rule: [
        { reg: /^#?jp(?:续火面板|面板(?:下线)?|设续火表情|复发语音)$/i, fnc:"Panel", permission:"master" },
        { reg: /^#?jp绑定推送(?:\s+[1-9]\d{0,19})?$/i, fnc:"BindPush", permission:"master" },
        { reg: /^#?jp(续火状态|一键续火)(?:\s+([1-9]\d{0,19}))?$/i, fnc:"SparkCommand", permission:"master" },
        { reg: directoryRule, fnc: "Directory" },
        { reg: /^#?jp合并测试$/i, fnc: "TestForward", permission: "master" },
        { reg: /^#?jp(取表情|表情链接|我的头像|自身头像|机器人头像|头像(?:\s*(?:\d+|MS4[\w.-]+))?|引用)$/i, fnc: "MessageInfo" },
        { reg: /^#?jp(?:取|get|pb)(?:上\d+|seq\d+)?$/i, fnc: "InspectMessage", permission: "master" },
        // 取二维码放第一条：装完插件重启后用户第一个要用的就是它
        { reg: "^#?[Jj][Pp](登录|登陆|二维码)$", fnc: "Login", permission: config.permission },
        // 托管类：自动模式下用户会用到的
        { reg: "^#?[Jj][Pp](安装|部署)$", fnc: "Install", permission: config.permission },
        // 「更新网关」要排在「更新插件」前面：两条都带 $ 本不会互吃，但由具体到宽泛更好读
        { reg: "^#?[Jj][Pp](更新|升级)网关$", fnc: "UpdateGateway", permission: config.permission },
        {
          reg: "^#?[Jj][Pp](强制)?(更新|升级)(插件)?$",
          fnc: "Update",
          permission: config.permission,
        },
        { reg: "^#?[Jj][Pp]启动$", fnc: "Up", permission: config.permission },
        { reg: "^#?[Jj][Pp]停止$", fnc: "Down", permission: config.permission },
        { reg: "^#?[Jj][Pp]重启$", fnc: "Restart", permission: config.permission },
        { reg: "^#?[Jj][Pp]日志", fnc: "Logs", permission: config.permission },
        { reg: /^#?jp副号验证码/i, fnc: "SecondaryCode", permission: "master" },
        { reg: "^#?[Jj][Pp]验证码", fnc: "SmsCode", permission: config.permission },
        // 接入类：手动模式用
        { reg: "^#?[Jj][Pp](账号|列表)$", fnc: "List", permission: config.permission },
        { reg: "^#?[Jj][Pp]目录", fnc: "Dir", permission: config.permission },
        { reg: "^#?[Jj][Pp]设置", fnc: "Set", permission: config.permission },
        { reg: "^#?[Jj][Pp]删除", fnc: "Del", permission: config.permission },
        { reg: "^#?[Jj][Pp]状态$", fnc: "Status", permission: config.permission },
        { reg: "^#?[Jj][Pp]会话$", fnc: "Conversations", permission: config.permission },
        { reg: "^#?[Jj][Pp](帮助|菜单)$", fnc: "Help", permission: config.permission },
      ],
    })
  }

  onUnload() {
    panel?.spark.access?.uninstall()
  }

  async Panel(e) {
    if (!e.isMaster) return false
    if (/面板(?:下线)?$/.test(e.msg)) {
      const localOnly=invalidOrigin?()=>[{
        label:"机器人所在电脑",origin:panelOrigin("",Bot.server?.address?.()?.port || new URL(Bot.url).port)
      }]:undefined
      return deliverPanel(e,panel,operator(e),publicOrigin,localOnly)
    }
    if (e.bot?.adapter?.id !== "douyin" || !e.source) return e.reply("请在抖音里引用对应消息使用")
    const ref = await e.bot.resolveQuote(e.source, e.conv_id)
    if (e.msg.endsWith("复发语音")) {
      const seg = ref.message.find(s => s.type === "record")
      if (!seg) return e.reply("未找到抖音语音")
      return (e.group || e.friend).sendMsg(seg)
    }
    if (!panel) return e.reply("面板未挂载")
    try {
      const shared=panel.spark.sticker(e.self_id, ref.message.find(s => s.asface))
      return e.reply(shared ? "已更新本号的续火花，其他没有有效专属表情的账号可共享使用" : "已更新本号的专属续火花")
    } catch (err) {
      return e.reply(err instanceof InputError ? err.message : "表情保存失败")
    }
  }

  async Directory(e) {
    return directory(e)
  }

  async TestForward(e) {
    if (e.bot?.adapter?.id !== "douyin" || !e.isMaster) return false
    const data = Array.from({ length: 10 }, (_, i) => ({
      nickname: e.bot.nickname || "机器人",
      message: i === 9 ? "第 10 条，正文已完整展开。" : "合并转发测试，第 " + (i + 1) + " 条",
    }))
    return e.reply({ type: "node", data })
  }

  async MessageInfo(e) {
    if (e.bot?.adapter?.id !== "douyin") return false
    const cmd = e.msg.replace(/^#?jp/i, "")
    if (cmd === "取表情" || cmd === "表情链接") {
      const ref = e.source || await e.getReply?.()
      const emoji = ref?.message?.find(i => i.type === "image" && i.asface && /^https:\/\//i.test(i.url))
      if (!emoji) return e.reply("请引用有图片地址的抖音表情，例如续火花")
      if (cmd === "表情链接") return e.reply(emoji.url)
      const chat = e.group || e.friend
      return chat.sendEmoji(emoji.url, emoji.summary, {
        width: emoji.width, height: emoji.height, image_type: emoji.image_type,
      })
    }
    if (cmd === "引用") {
      const ref = await e.getReply?.() || e.source
      if (!ref) return e.reply("请引用一条抖音消息再发送 #jp引用")
      if (ref.awe_type === 13600) return e.reply(describeForward(ref))
      const media = ref.message.filter(i => ["image", "video"].includes(i.type))
      return e.reply(media.length ? media : ref.raw_message || "引用中没有可展示的内容")
    }
    const uid = /^(自身|机器人)/.test(cmd) ? e.self_id
      : cmd === "我的头像" ? e.user_id
      : cmd.slice(2).trim() || e.at || e.source?.user_id || e.user_id
    const quotedSec = e.source?.sender?.sec_uid
    const url = await e.bot.getAvatarUrl(uid) ||
      (uid === e.source?.user_id && quotedSec && await e.bot.getAvatarUrl(quotedSec))
    return e.reply(url ? segment.image(url) : "未获取到头像，请先 #jp会话 同步，或提供用户的 sec_uid")
  }

  async InspectMessage(e) {
    if (e.bot?.adapter?.id !== "douyin" || !e.isMaster) return false
    const [, offset, seq] = e.msg.match(/(?:上(\d+)|seq(\d+))?$/i)
    const rows = e.bot.history.list(e.conv_id)
    const anchor = e.source || rows.find(m => m.seq === e.seq)
    const pos = rows.findIndex(m => m.seq === anchor?.seq)
    let target = seq ? rows.find(m => m.seq === Number(seq))
      : offset ? rows[pos - Number(offset)] : anchor
    if (!target) return e.reply("当前会话缓存里没有这条消息")
    if (target.embedded && e.bot.resolveQuote) target = await e.bot.resolveQuote(target, e.conv_id)
    if (!/jppb/i.test(e.msg)) {
      if (target.awe_type === 13600) return e.reply(describeForward(target))
      const emoji = target.message.find(i => i.type === "image" && i.asface)
      if (emoji) return e.reply([
        "表情 · " + (emoji.summary || "未命名"), "类型 " + (target.awe_type || 507),
        emoji.image_type, emoji.width && emoji.height ? emoji.width + " × " + emoji.height : "",
        emoji.url || "无图片地址", "引用原表情发 #jp取表情 可复发表情",
      ].filter(Boolean).join("\n"))
    }
    const { proto, pb_base64, snapshot_proto, snapshot_pb_base64, source, ...info } = target
    const snapshot = !pb_base64 && Boolean(snapshot_pb_base64)
    const raw = pb_base64 || snapshot_pb_base64
    const origin = snapshot ? "引用快照 PB（原消息未取回）" :
      target.pb_origin === "server" ? "原消息 PB（服务端回查）" : "原消息 PB（本地缓存）"
    const json = obj => JSON.stringify(obj, null, 2)
    const sections = [
      "Segment 内容解析\n" + json(target.message),
      "消息信息\n" + json(info),
      raw ? origin + "\n" + json(snapshot ? snapshot_proto : proto) : "没有可用的原消息或引用快照 PB",
    ]
    if (raw) sections.push((snapshot ? "引用快照 Hex" : "PB Hex") + "\n" + Buffer.from(raw, "base64").toString("hex"))
    if (!/jppb/i.test(e.msg)) {
      const digest = sections.map((s, i) => {
        const max = [450, 400, 400, 180][i]
        return s.length > max ? s.slice(0, max) + "…" : s
      })
      await e.reply(digest.join("\n\n"))
      return true
    }
    // #jppb 保留分段诊断卡片，普通 #jp取 不依赖卡片渲染。
    await e.reply({ type: "node", data: sections.map(part => ({
      nickname: e.bot.nickname || "消息解析",
      message: part.length > 1500 ? part.slice(0, 1480) + "\n…已截断" : part,
    })) })
    return true
  }

  /**
   * 回复前记下操作者，然后照常回复。
   *
   * 登录类提醒（cookie 失效要扫码、网关等短信码）是由**网关日志信号**触发的，那一刻没有
   * 「谁触发的」这个概念，只能广播给全部主人 —— 主人配了好几个时就人人收到一条。这里借
   * 基类的 `reply` 收口：走到这儿意味着某条 `#jp` 指令已经通过权限校验并真的在执行，
   * 发指令的人就是「正在管这件事的人」，后续提醒优先私信他（见 Model/gateway.js）。
   *
   * 挂在 `reply` 而不是每个处理函数开头：15 条指令只改一处，且天然错过被框架拦下的无权限
   * 调用 —— `filtPermission` 那句「暂无权限」走的是 `e.reply`，不经过这里（见
   * lib/plugins/loader.js#299）。群聊与非主人由 `rememberOperator` 自己再筛一遍。
   */
  reply(...args) {
    rememberOperator(this.e)
    return super.reply(...args)
  }

  /**
   * 剥掉指令前缀，取出用户输入的参数。
   *
   * 前缀与参数之间的空格**可有可无**：`#jp验证码123456` 和 `#jp验证码 123456` 等价，
   * 靠尾部的 `\s*` 吸掉。参数**之间**才必须有空格，由调用方 `split(/\s+/)` 负责切分
   * （如 `#jp设置 http://… token 备注`）。
   *
   * 这里能直接用 `i` 标志：rule 里的 `[Jj][Pp]` 是因为 loader 编译正则时不传标志位，
   * 而这个 RegExp 由本方法自己造。指令名都是汉字，不含正则元字符，无需转义。
   *
   * @param {string} name 前缀 `#jp` 之后的指令名，如 "验证码"
   * @returns {string} 参数串（已 trim），没写参数时为空串
   */
  arg(name) {
    return this.e.msg.replace(new RegExp(`^#?jp${name}\\s*`, "i"), "").trim()
  }

  /**
   * 到哪些目录里找二维码。
   *
   * 三个来源，按「适配器有多确定」排：托管进程的工作目录（自动模式，最确定）、已连上的
   * 各网关自己的目录（`#jp目录` 接入过的）、配置里写死的 `gateway_dir`（手动同机）。
   *
   * 去重是必需的：自动托管那个目录既挂在 runner 上，连上之后也会出现在 client 上，
   * 不去重会把同一张码算成两张。按 `path.resolve` 比较，免得 `./a` 与 `a` 算成两个。
   *
   * @returns {Array<{dir: string, label: string}>}
   */
  qrDirs() {
    const list = []
    const add = (dir, label) => {
      if (!dir) return
      const key = path.resolve(dir)
      if (!list.some(i => path.resolve(i.dir) === key)) list.push({ dir, label })
    }
    if (adapter.runner) add(adapter.runner.work, "自动托管")
    for (const [base, client] of adapter.clients) if (!client.slot) add(client.dir, client.name || base)
    for (const i of config.bot) add(i.dir, i.name || i.url)
    add(config.gateway_dir, "")
    return list
  }

  /**
   * 取登录二维码：`#jp登录`
   *
   * 这是首次部署的最后一步，也是本插件唯一需要人工介入的地方。
   *
   * **为什么是「来取」而不是「推送」**：TRSS 是多适配器框架，`cfg.master` 是「bot_id → 主人
   * 列表」的映射，主动推码就得替用户决定推给哪个适配器的哪个主人 —— 那个问题没有正确答案。
   * 改成主人自己发指令，码回到他所在的那个会话，身份天然确定。
   *
   * **绝不发群**：抖音登录二维码扫一下就是账号控制权，等同于把号交出去。所以群聊里先拦，
   * 连用法提示都不给（群里那句 `#jp登录` 本身无害，但回一张码就晚了）。
   *
   * 码不是这条指令生成的 —— 网关 `runCli()` 一开头就 `LoadAccount()`，读不到 cookie.json
   * 立刻进扫码流程，码在**进程启动那一刻**就写成了 `qrcode.png`（见 Model/gateway.js）。
   * 这条指令只是把最新那张取出来，所以还得判有效期：`internal/login/qrlogin.go` 里
   * `expireAt` 是 180 秒，过期的图发出去，用户扫完只会看到抖音报错，反而更难排查。
   */
  async Login() {
    if (this.e.isGroup)
      return this.reply("二维码请私聊来取：扫一下就等于把抖音号交出去，不能发群里", true)

    const dirs = this.qrDirs()
    if (!dirs.length)
      return this.reply(
        config.auto?.enable
          ? "还没有网关工作目录可查 —— 自动托管尚未部署，先发 #jp安装"
          : "读不到网关目录，取不到码（跨机部署拿不到对端的 qrcode.png）。请到网关自己的终端扫码",
        true,
      )

    // 多网关时取最新那张：各网关的 qrcode.png 互不相干，谁刚出码谁就是用户现在要扫的
    let best
    for (const i of dirs) {
      const qr = await takeQRCode(i.dir)
      if (qr && (!best || qr.at > best.qr.at)) best = { ...i, qr }
    }

    if (!best)
      return this.reply(
        [
          "网关没有待扫的二维码，也就是说它现在不在等登录：",
          "  · cookie 还有效 —— 不用扫，发 #jp状态 看在线情况",
          "  · 手机号登录的账号 —— 失效走短信不走扫码，用 #jp验证码 <6位数字>",
          "  · 网关没跑起来 —— 发 #jp状态 看进程，#jp日志 看它说了什么",
          "  · 想强制重新出码 —— 发 #jp重启",
        ].join("\n"),
        true,
      )

    const { qr, label } = best
    if (!qr.fresh)
      return this.reply(
        [
          `最近那张二维码是 ${qr.age} 秒前出的，早过了 ${QR_TTL} 秒有效期，发出来也扫不动。`,
          "网关自己会发现码过期并重新登录（进程退出→自动重启，约 5-15 秒），",
          "稍等一下再发一次 #jp登录 就有新码；一直没有就发 #jp重启。",
        ].join("\n"),
        true,
      )

    // 先读成 Buffer 再发：网关随时可能覆写这个文件（码过期就重新出一张），交路径给适配器
    // 等于让它在未知的时刻去读，可能读到下一张甚至半截文件。
    // `Bot.Buffer` 读不到文件时会把原路径还回来（见 lib/util.js），那就等于把本机路径发出去，
    // 所以要判一下类型 —— 走到这里文件却没了，通常是网关正在换码。
    const image = await Bot.Buffer(qr.file)
    if (!Buffer.isBuffer(image))
      return this.reply("二维码文件读不出来了（网关可能正在换码），稍等几秒再发一次 #jp登录", true)

    return this.reply(
      [
        segment.image(image),
        `抖音登录二维码${label ? `（${label}）` : ""}\n`,
        `出码于 ${qr.age} 秒前，还有约 ${QR_TTL - qr.age} 秒有效。\n`,
        "用抖音 App 扫码，并在手机上点确认。确认后适配器会自动接入，不必再发指令。\n",
        "码过期了就再发一次 #jp登录 取新的。",
      ],
      true,
    )
  }

  /**
   * 一条龙部署：`#jp安装`
   *
   * 自动模式下这条一般用不上 —— Yunzai 启动时已经走过一遍。它的用处是「上次装失败了想重来」
   * 或「刚把 auto.enable 打开，不想为此重启 Yunzai」。
   */
  async Install() {
    if (!config.auto?.enable)
      return this.reply(
        "当前是手动模式（auto.enable 为 false）。要自动托管请把 config/jumpbyte.yaml 里的 auto.enable 改成 true",
        true,
      )
    if (config.bot.length)
      return this.reply(
        `已配置${config.bot.length}个网关，自动托管不会介入（免得抢端口）。要改用自动托管请先 #jp删除 <地址>`,
        true,
      )
    return this.deploy()
  }

  /**
   * 更新本插件：`#jp更新`（`#jp强制更新` 走 reset --hard）
   *
   * 实现在 `Model/selfupdate.js`（复用框架 `plugins/other/update.js` 的那一套，
   * 加上凭证掩码与「不自动重启」两处改动，理由都写在那边）。
   */
  Update() {
    return updatePlugin(this.e, msg => this.reply(msg, true))
  }

  /** 更新网关：`#jp更新网关` —— git pull 网关源码 + 强制重编 + 换掉正在跑的进程 */
  async UpdateGateway() {
    return this.deploy({ update: true, rebuild: true, restart: true })
  }

  /** 拉起网关并接入：`#jp启动`。已经在跑的话 up() 会探到并直接复用，不会起第二个 */
  async Up() {
    return this.deploy()
  }

  /** 重启网关：`#jp重启`（cookie 坏了、卡在某个状态时用，比重启整个 Yunzai 轻） */
  async Restart() {
    return this.deploy({ restart: true })
  }

  /**
   * `#jp安装` / `#jp启动` / `#jp更新` / `#jp重启` 的共同实现。
   *
   * 四条指令的差别只是三个开关（要不要先停、要不要 pull、要不要重编），所以合成一个方法而不是
   * 各写一遍 —— 否则「进度回聊天 + 失败提示 + 完成后接入」这三段要复制四份。
   *
   * 进度用**节流**回复而非逐条：下载 Go 会打出十几条进度，逐条 reply 等于把用户的聊天窗刷满，
   * 而 Yunzai 日志里那份是完整的。
   *
   * @param {object} [opts]
   * @param {boolean} [opts.update] 先 git pull
   * @param {boolean} [opts.rebuild] 强制重编
   * @param {boolean} [opts.restart] 先停掉在跑的网关
   */
  async deploy({ update = false, rebuild = false, restart = false } = {}) {
    if (deploying) return this.reply("上一次部署还在进行中，请等它结束（进度见 #jp日志）", true)
    deploying = true
    try {
      if (restart && adapter.runner) {
        this.reply("正在停止现有网关…", true)
        // 忘掉上一轮的出码记录：网关重启会重新出码，不忘的话这中间的 #jp登录 会把旧码发出去
        forgetQRCode(adapter.runner.work)
        await adapter.runner.stop()
      }

      this.reply(
        [
          "开始部署网关，过程中请勿重启 Yunzai：",
          "  检测/安装 Go（约 60MB）→ 取源码 → 编译（1-3 分钟）→ 启动 → 等登录",
          "首次运行需要扫码：网关起来后私聊发 #jp登录，二维码就回到你这个会话里。",
        ].join("\n"),
        true,
      )

      let last = 0
      const send = msg => {
        // 5 秒一条：既能看出「还在动」，又不会把聊天刷满
        if (Date.now() - last < 5000) return
        last = Date.now()
        this.reply(msg, true)
      }

      const conf = await adapter.startGateway(send, { update, rebuild })
      if (!conf) return this.reply("部署失败，详见 #jp日志", true)

      const self_id = await adapter.connect(conf, msg => this.reply(msg, true))
      if (self_id) {
        const acc = await readAccountConf(conf.dir)
        return this.reply(
          `网关已就绪，抖音账号 ${acc?.name || ""}(${self_id}) 已接入`.replace("()", ""),
          true,
        )
      }

      // 连不上多半是还在等扫码：后台接着等，用户扫完码自己就上线了
      adapter
        .awaitGateway(conf)
        .catch(err => Bot.makeLog("error", ["等待网关就绪出错", err], adapter.name))
      this.reply(
        [
          "网关进程已起来但还没登录成功，多半在等扫码。",
          `请私聊发 #jp登录 取二维码（${QR_TTL} 秒内有效，过期再发一次即可）。`,
          "扫完码会自动接入，不用再执行部署指令；进度见 #jp日志",
        ].join("\n"),
        true,
      )
    } catch (err) {
      Bot.makeLog("error", ["部署网关出错", err], adapter.name)
      this.reply(`部署出错：${err.message}\n详见 #jp日志`, true)
    } finally {
      deploying = false
    }
  }

  /**
   * 停止托管的网关：`#jp停止`（不删配置，`#jp启动` 可再拉起来）
   *
   * 「认下的」外部网关（不是我们 spawn 的，见 runner.probeHealth）只有 pid 文件里那个能停 ——
   * 用户自己在终端跑的网关我们没有句柄也不该去杀，只能提示他自己关。
   */
  async Down() {
    const runner = adapter.runner
    if (!runner) return this.reply("当前没有托管中的网关（手动模式请自行停止网关进程）", true)
    const managed = !!runner.proc
    // 停之前忘掉出码记录：进程一停，那张码就没人在轮询 check_qrconnect 了，扫也没用
    forgetQRCode(runner.work)
    const stopped = await runner.stop()
    this.reply(
      stopped
        ? `网关已停止${managed ? "" : "（上一轮的残留进程）"}`
        : runner.adopted
          ? "端口上那个网关不是本插件启动的，停不了，请到它自己的终端里关"
          : "网关本来就没在运行",
      true,
    )
  }

  /**
   * 看网关自己的输出：`#jp日志 [行数]`
   *
   * 托管之后网关的 stdout 不再有终端可看，这条是唯一的窗口。
   *
   * 走**合并转发**而不是直接发：网关启动一次就要打二十来行，直接发是一大坨刷屏的长文本，
   * 在手机上还会被折叠成「点击查看全文」。合并转发点开才展开，也不占聊天窗。复用
   * `lib/common/common.js#makeForwardMsg`（框架自带，`hl-git-plugin` 等也用它）：它带
   * `dec` 描述行，且 group → friend → Bot 三级回落，抖音会话里也成立 —— 本插件的
   * `pickFriend`/`pickGroup` 都挂了 `makeForwardMsg`（见 Model/adapter.js）。
   *
   * 默认 100 行、上限 200：合并转发不怕长，取到 `runner.logs` 的容量上限为止。
   * 二维码点阵不在 `logs` 里（runner 侧已滤掉），不会把这里占满。
   */
  async Logs() {
    const runner = adapter.runner
    if (!runner) return this.reply("当前没有托管中的网关，日志见 Yunzai 控制台", true)
    const n = Math.min(Number(this.arg("日志")) || 100, 200)
    const logs = runner.logs.slice(-n)
    if (!logs.length) return this.reply("网关还没有输出", true)
    // 一条转发消息装一行：折叠预览里能看到最前面几行，展开后每行独立不会被换行搅乱
    const msg = await common.makeForwardMsg(this.e, logs, `网关日志 最近${logs.length}行`)
    return this.reply(msg)
  }

  /**
   * 把短信验证码送进网关：`#jp验证码 123456`（空格可省，`#jp验证码123456` 一样）
   *
   * 网关的 `PromptSmsCode` 只从 stdin 读（cmd/bot/main.go#terminalHooks），托管之后那个
   * stdin 在 Yunzai 手里 —— 这条指令就是那根管子的另一端。没有它，托管起来的网关一旦要
   * 短信登录就彻底卡死，只能杀掉改回手动跑。
   *
   * 只私信不许群聊：验证码属于账号凭据。
   */
  SecondaryCode() {
    const e=this.e
    if(!e.isMaster || e.isGroup || e.group_id || !(e.isPrivate || e.message_type==="private"))return false
    const ok=adapter.pool?.sms(operator(e),this.arg("副号验证码"))
    return this.reply(ok?"已提交，请在面板查看登录状态":"没有此私聊发起的待验证副号，或验证码格式错误")
  }

  SmsCode() {
    // 先拦群聊再看格式：群里发的那条已经泄了，至少别再回一条把用法示例也贴在群里
    if (this.e.isGroup) return this.reply("验证码请私聊发送，别发群里", true)
    const code = this.arg("验证码")
    if (!/^\d{4,8}$/.test(code))
      return this.reply("用法：#jp验证码 123456（空格可省，#jp验证码123456 也行）", true)
    const runner = adapter.runner
    if (!runner?.proc) return this.reply("当前没有托管中的网关，验证码请到网关终端输入", true)
    if (!runner.write(code)) return this.reply("写入网关失败：它的 stdin 已关闭，试试 #jp重启", true)
    this.reply("验证码已送入网关，稍等几秒看 #jp状态", true)
  }

  /**
   * 列出网关。token 只回显前 4 位，避免在群里泄露。
   *
   * 自动托管的那个不在 `config.bot` 里（它的地址与 token 都从 bot.json 现读，没必要落一份到
   * YAML 里再维护同步），所以要单独列 —— 否则自动模式下这条指令会说「暂无网关」，
   * 而用户明明看到抖音号是在线的。
   */
  List() {
    const lines = []
    if (adapter.runner)
      lines.push(`自动托管：${adapter.runner.work}（地址与 token 由 bot.json 现读）`)

    for (const [n, i] of config.bot.entries())
      lines.push(
        `${n + 1}. ${i.url}${i.name ? ` [${i.name}]` : ""}${i.token ? ` token:${i.token.slice(0, 4)}****` : " 无token"}${i.dir ? "\n   目录：" + i.dir : ""}`,
      )

    if (!lines.length)
      return this.reply(
        config.auto?.enable
          ? "暂无网关。自动托管尚未部署，用 #jp安装 触发；手动接入用 #jp目录 <网关目录>"
          : "暂无网关。同机用 #jp目录 <网关目录>，跨机用 #jp设置 <地址> <token>",
        true,
      )
    this.reply(lines.join("\n"), true)
  }

  /**
   * 同机一键接入：`#jp目录 D:\path\to\jumpbyte-bot`
   *
   * 地址与 token 都从该目录的 `bot.json` 读。这是同机部署的推荐做法——网关 token 是 48 位
   * 随机 hex，手抄进聊天框既容易错又会把凭据留在聊天记录里。
   *
   * 路径两端的引号要剥掉：Windows 上从资源管理器「复制为路径」得到的就是带引号的。
   */
  async Dir() {
    const dir = this.arg("目录").replace(/^["']|["']$/g, "")
    if (!dir)
      return this.reply(
        "用法：#jp目录 <网关目录>\n就是 jumpbyte-bot 的工作目录（bot.json 所在），地址与 token 会自动读出来",
        true,
      )

    let info
    try {
      info = await readGatewayConf(dir)
    } catch (err) {
      return this.reply(`${err.message}`, true)
    }

    const conf = { url: info.url, token: info.token, name: "", dir }
    this.reply(
      `已读取 bot.json：${info.url}${info.token ? "（token 已自动填入）" : "（网关未设 token）"}\n正在连接…`,
      true,
    )
    if (!(await adapter.connect(conf, msg => this.reply(msg, true)))) return false

    await this.save(conf)
    const acc = await readAccountConf(dir)
    if (acc?.name || acc?.uid) this.reply(`当前抖音账号：${acc.name || "未命名"}(${acc.uid})`, true)
  }

  /**
   * 手填网关：`#jp设置 http://192.168.1.10:9503 <token> [备注]`
   *
   * 跨机部署用这个（读不到对端的 bot.json）。连接成功才写配置——照 ICQQ 适配器的做法，
   * 避免把连不上的地址存进 YAML。
   *
   * 三个参数之间必须有空格（`split(/\s+/)` 靠它切分），但 `#jp设置` 与地址之间可以没有。
   */
  async Set() {
    const [url, token = "", name = ""] = this.arg("设置").split(/\s+/)
    if (!/^https?:\/\//.test(url || ""))
      return this.reply(
        "用法：#jp设置 <地址> [token] [备注]\n例：#jp设置 http://127.0.0.1:9503 abc123\n地址需以 http:// 或 https:// 开头。同机部署更推荐 #jp目录 <网关目录>，不用手抄 token",
        true,
      )

    const conf = { url: url.replace(/\/+$/, ""), token, name }
    if (!(await adapter.connect(conf, msg => this.reply(msg, true)))) return false
    await this.save(conf)
  }

  /** 写入配置：同 url 视为同一网关，覆盖而非追加 */
  async save(conf) {
    const index = config.bot.findIndex(i => i.url === conf.url)
    if (index === -1) config.bot.push(conf)
    else config.bot[index] = conf
    await configSave()
    this.reply(`网关已保存，共${config.bot.length}个`, true)
  }

  /** 删除一个网关并断开其连接（下次重启不再加载） */
  async Del() {
    const url = this.arg("删除").replace(/\/+$/, "")
    if (!url) return this.reply("用法：#jp删除 <地址>，地址见 #jp账号", true)
    const index = config.bot.findIndex(i => i.url === url)
    if (index === -1) return this.reply(`未找到网关 ${url}，已配置的见 #jp账号`, true)

    config.bot.splice(index, 1)
    adapter.disconnect(url)
    await configSave()
    this.reply(`网关已删除，共${config.bot.length}个`, true)
  }

  /** 网关连通性 + 抖音账号在线状态；托管模式下额外报进程与登录阶段 */
  async Status() {
    const lines = []

    // 托管进程的状态放最前面：自动模式下「网关连不上」几乎都是进程或登录阶段的问题，
    // 而这两件事只有 runner 知道（没有终端可看）。
    const runner = adapter.runner
    if (runner) {
      const info = runner.info()
      const stage = { qrcode: "等待扫码", sms: "等待短信验证码（#jp验证码 <码>）", scanned: "已扫码，等确认" }
      lines.push(
        [
          `托管进程：${info.running ? (info.managed ? `运行中 pid=${info.pid}` : "运行中（外部进程，已认下）") : "未运行"}`,
          `  就绪：${info.ready ? "是" : "否"}${info.login_stage ? ` / ${stage[info.login_stage] || info.login_stage}` : ""}`,
          `  工作目录：${info.work}`,
        ].join("\n"),
      )
    }

    if (!adapter.clients.size) {
      lines.push(
        runner
          ? "尚无已连接的账号。若停在等待扫码，私聊发 #jp登录 取二维码；也可用 #jp日志 看网关输出"
          : config.auto?.enable
            ? "没有已连接的网关，也没有托管中的进程。用 #jp安装 触发自动部署"
            : "没有已连接的网关。手动模式下请先启动 jumpbyte-bot，再用 #jp目录 <网关目录> 或 #jp设置 <地址> [token] 接入",
      )
      return this.reply(lines.join("\n"), true)
    }

    for (const [base, client] of adapter.clients) {
      let state
      /** 有账号处于 invalid（cookie 失效）时补一句怎么恢复 */
      let invalid = false
      try {
        const info = await client.health()
        const accounts = await client.action("get_accounts").catch(() => info.accounts || [])
        invalid = accounts.some(i => i.state === "invalid")
        state =
          accounts
            .map(
              i => `${i.uid} ${i.state}${i.message && i.message !== i.state ? `(${i.message})` : ""}`,
            )
            .join(" / ") || "未登录账号"
      } catch (err) {
        state = `不可访问：${err.message}`
      }
      const line = [
        `${base}${client.name ? ` [${client.name}]` : ""}`,
        `  事件流：${client.ws?.readyState === 1 ? "已连接" : "未连接"}`,
        `  账号：${state}`,
      ]
      // 同机部署能读到 cookie.json，顺带告知登录方式：cookie 失效后自愈走扫码还是短信
      const acc = client.dir ? await readAccountConf(client.dir) : undefined
      if (acc)
        line.push(
          `  登录：${acc.phone ? `手机号 ${acc.phone.replace(/^(\d{3})\d+(\d{2})$/, "$1****$2")}（失效走短信）` : "扫码（失效走扫码，用 #jp登录 取码）"}`,
        )
      // cookie 失效时网关会自己重新登录，但要人工递一次凭据（码或验证码）。
      // 托管模式下这两件事都能在聊天里做完；手动模式才需要回到网关终端。
      if (invalid)
        line.push(
          acc?.phone
            ? `  cookie 已失效，网关会重新发短信，${adapter.runner?.proc ? "请用 #jp验证码 <6位数字> 送入" : "请到网关终端输入验证码"}`
            : `  cookie 已失效，网关会重新出码${client.dir ? "，私聊发 #jp登录 取二维码" : "，请到网关终端扫码（同机部署配 gateway_dir 就能用 #jp登录 取码）"}`,
        )
      lines.push(line.join("\n"))
    }
    this.reply(lines.join("\n"), true)
  }

  /** 手动刷新会话列表（好友表 / 群表） */
  async Conversations() {
    const self_id = this.e.self_id
    const bot = Bot[self_id]
    if (bot?.adapter !== adapter) return this.reply("请在抖音账号的会话里使用该指令", true)
    try {
      const count = await adapter.syncConversations(self_id)
      this.reply(`已同步${count}个会话：私信联系人 ${bot.fl.size} 个，群 ${bot.gl.size} 个`, true)
    } catch (err) {
      this.reply(`同步失败：${err.message}`, true)
    }
  }

  async BindPush(e) {
    if(!panel)return false
    const result=bindQQ(panel.spark,e,e.msg.trim().split(/\s+/)[1])
    if(!result)return false
    await e.reply(result)
    return true
  }

  async SparkCommand(e) {
    if(!e.isMaster)return false
    if(!panel)return e.reply("续火面板未挂载")
    const {spark}=panel
    const [,cmd,wanted]=e.msg.match(/^#?jp(续火状态|一键续火)(?:\s+([1-9]\d{0,19}))?$/i)
    const scope=e.bot?.adapter?.id==="douyin" ? String(e.self_id) : ""
    const ids=[...spark.accounts.keys()].filter(id=>(!scope||scope===id)&&(!wanted||id===wanted))
    if(!ids.length)return e.reply("没有匹配的抖音账号，请用 #jp面板 核对 UID")
    if(cmd==="续火状态"){
      if(ids.length>12)return e.reply("请用 #jp续火状态 抖音UID 查看单个账号")
      const fallback=ids.map(id=>{
        const a=spark.summary(id)
        return `${id} · ${a.busy?"执行中":a.online?"在线":"离线"} · 今日已发 ${a.sent}/${a.total}`
      }).join("\n")
      return replyCard(e,()=>statusCard(spark,ids),fallback)
    }
    if(ids.length!==1)return e.reply("已接入多个账号，请用 #jp一键续火 抖音UID 指定一个账号")
    const id=ids[0]
    try {
      spark.checkRun(id,true)
      const plan=spark.plan(id)
      spark.run(id,true).catch(()=>Bot.makeLog("warn","续火中断，请在面板核对执行记录",id))
      return e.reply(`已提交 ${id} 的续火任务，共 ${plan.targets.length} 人。${plan.smartSkip===false?"智能跳过已关闭，已发好友也会重发。":"自动跳过今日已发好友。"}待确认不重发。\n用 #jp续火状态 ${id} 查看进度。`)
    } catch(err) {
      return e.reply(err instanceof InputError?err.message:"请在面板检查续火设置")
    }
  }

  Help(e=this.e) {
    return replyCard(e,helpCard,"常用指令：#jp登录、#jp状态、#jp面板、#jp续火状态、#jp一键续火、#jp会话、#jp头像、#jp取")
  }
}

logger.info(logger.green("- 抖音适配器插件 加载完成"))
