/**
 * 网关工作目录的读取与监视（仅同机部署可用）
 *
 * 解决两个纯体力问题：
 *
 *   1. **token 抄不进聊天框**。网关的 token 是 `crypto/rand` 生成的 24 字节 hex，
 *      也就是 48 个字符（见 config/bot.go#randToken）。让用户从 `bot.json` 里手抄一串
 *      48 位 hex 进 QQ 输入框，抄错要重来、抄对了 token 也永久留在聊天记录里。
 *      同机部署时 `bot.json` 就在硬盘上，直接读比手抄可靠。
 *
 *   2. **cookie 失效后无人知晓**。网关的 cookie 探测失效会自动重新登录，扫码分支会把
 *      二维码存成 `<网关目录>/qrcode.png`（cmd/bot/main.go#saveQRPng）。但网关是个后台
 *      进程，没人盯着终端 —— 于是这里监听该文件，记下最新那张码，并提醒主人来取。
 *
 * ## 二维码为什么不主动推
 *
 * TRSS 是多适配器框架，`cfg.master` 是「bot_id → 主人列表」的映射，每个适配器各有主人。
 * 主动推码等于要在这里替用户决定「推给哪个适配器的哪个主人」—— 而这个问题没有正确答案。
 * 所以改成按需索取：这里只记码、只发一条**不含码**的提醒，真正的码由 `#jp登录` 回给
 * 发指令的那个会话。身份天然确定，也顺手堵死了「码被发进群」的可能（扫一下就是账号控制权）。
 *
 * 跨机部署读不到对端文件，此模块的能力自然失效，走 `#jp设置 <地址> <token>` 手填即可。
 */
import fs from "node:fs/promises"
import path from "node:path"
import chokidar from "chokidar"
import cfg from "../../../lib/config/config.js"
import { config } from "./config.js"

/**
 * 从网关工作目录读出接入信息。
 *
 * `bot.json` 的字段见网关 `internal/config/bot.go`：host / port / token / queue_limit /
 * emit_self / send_channel。缺省值也照它对齐（host 空或 0.0.0.0 时回落 127.0.0.1，
 * 端口默认 9503），这样即便用户只写了半份配置也能算出正确地址。
 *
 * @param {string} dir 网关工作目录（bot.json 所在）
 * @returns {Promise<{url: string, token: string, dir: string, emit_self: boolean, send_channel: string}>}
 */
export async function readGatewayConf(dir) {
  const file = path.join(dir, "bot.json")
  let raw
  try {
    raw = await fs.readFile(file, "utf8")
  } catch (err) {
    throw Bot.makeError(`读不到 ${file}：${err.message}（网关至少要启动一次才会生成）`, {
      cause: err,
    })
  }

  let json
  try {
    json = JSON.parse(raw)
  } catch (err) {
    throw Bot.makeError(`${file} 不是合法 JSON：${err.message}`, { cause: err })
  }

  // host 是网关的 bind 地址：0.0.0.0 / :: / 空都表示「监听全部网卡」，
  // 从本机访问要用回环地址，与网关 gateway.go#linkAddr 的处理一致。
  let host = String(json.host || "").trim()
  if (!host || host === "0.0.0.0" || host === "::") host = "127.0.0.1"
  // IPv6 字面量要加方括号才能拼进 URL
  if (host.includes(":")) host = `[${host}]`
  const port = Number(json.port) || 9503

  return {
    url: `http://${host}:${port}`,
    token: String(json.token || "").trim(),
    dir,
    emit_self: !!json.emit_self,
    send_channel: String(json.send_channel || "http"),
  }
}

/**
 * 读账号信息（`cookie.json`），用于在状态里显示登录方式。
 *
 * 只取展示需要的三个字段。**cookie 本体绝不返回**：它等价于账号密码，一旦进了日志或
 * 聊天记录就等于泄号，所以这里只回一个「有没有」的布尔值。
 *
 * @returns {Promise<{uid: string, name: string, phone: string, has_cookie: boolean}|undefined>}
 */
export async function readAccountConf(dir) {
  try {
    const json = JSON.parse(await fs.readFile(path.join(dir, "cookie.json"), "utf8"))
    // 网关支持单层对象 / 单元素数组 / 纯字符串三种形态（config.go#LoadAccount）
    const a = Array.isArray(json) ? json[0] : typeof json === "string" ? { cookie: json } : json
    return {
      uid: String(a?.uid || ""),
      name: String(a?.name || ""),
      phone: String(a?.phone || ""),
      has_cookie: !!a?.cookie,
    }
  } catch {
    return undefined
  }
}

/** 已在监视的目录 -> chokidar watcher，避免重复注册 */
const watchers = new Map()

/**
 * 二维码有效期（秒），与网关 `internal/login/qrlogin.go` 的 `expireAt` 对齐。
 *
 * 那边是 `time.Now().Add(180 * time.Second)`（服务端下发 `expire_time` 时以它为准）。
 * 拿这个数当判据是为了让 `#jp登录` 能区分「码还能扫」和「码早废了」—— 后者直接把过期的
 * 图发出去，用户扫完只会看到抖音报错，反而更难排查。
 */
export const QR_TTL = 180

/**
 * 网关目录（已 resolve） -> 最近一次出码 `{ file, at }`。
 *
 * `at` 是**我们看到文件变动的时刻**而不是文件 mtime：两者在同机上几乎相等，但这个值
 * 由本进程写入，不受时钟回拨或跨文件系统 mtime 精度影响。
 */
const latestQR = new Map()

/**
 * 记下最新出的二维码（`watchQRCode` 的回调里调用）。
 *
 * @param {string} dir 网关工作目录
 * @param {string} file 二维码 PNG 绝对路径
 */
export function recordQRCode(dir, file) {
  latestQR.set(path.resolve(dir), { file, at: Date.now() })
}

/**
 * 取出该网关最新的二维码，供 `#jp登录` 发给下指令的人。
 *
 * 内存里没有记录时**回落到磁盘**：Yunzai 重启（或 `#重启`）会清空 `latestQR`，但网关进程
 * 若被认下（见 runner.probeHealth）就还在等那张码，文件也还在。此时用 mtime 当出码时间。
 *
 * @param {string} dir 网关工作目录
 * @returns {Promise<{file: string, at: number, age: number, fresh: boolean}|undefined>}
 *   `age` 是出码至今的秒数，`fresh` 表示还在 `QR_TTL` 内（也就是还扫得动）
 */
export async function takeQRCode(dir) {
  if (!dir) return undefined
  const key = path.resolve(dir)
  let rec = latestQR.get(key)
  if (!rec) {
    const file = path.join(key, "qrcode.png")
    const stat = await Bot.fsStat(file)
    if (!stat) return undefined
    rec = { file, at: stat.mtimeMs }
  }
  const age = Math.floor((Date.now() - rec.at) / 1000)
  return { ...rec, age, fresh: age < QR_TTL }
}

/** 丢掉某个网关的出码记录（重启网关前调用，避免把上一轮的旧码当成新码） */
export function forgetQRCode(dir) {
  latestQR.delete(path.resolve(dir))
}

/**
 * 监视网关目录下的 `qrcode.png`，变动即回调。
 *
 * 用 chokidar 而不是 `fs.watch`：框架各处（lib/config、lib/plugins/config.js）都用它，
 * 且它已处理好 Windows 上的重复事件与写入未完成问题。`awaitWriteFinish` 是关键 ——
 * 网关写 PNG 与我们读文件是两个进程，不等写完会读到半截文件。
 *
 * @param {string} dir 网关工作目录
 * @param {(file: string) => void} onQR 二维码就绪回调，参数是 PNG 绝对路径
 * @returns {import("chokidar").FSWatcher|undefined} 新建的 watcher；已在监视则返回 undefined。
 *   返回 watcher 是为了让调用方能 `once("ready")` 等首次扫描完成 —— 扫描期间出现的文件会被
 *   `ignoreInitial` 当成「原本就有」而不触发事件。
 */
export function watchQRCode(dir, onQR) {
  const file = path.resolve(dir, "qrcode.png")
  if (watchers.has(file)) return undefined

  const watcher = chokidar.watch(file, {
    // 首次扫描时不为已存在的旧二维码触发事件：那多半是上次登录留下的，早就过期了
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 100 },
  })
  watcher
    .on("add", () => onQR(file))
    .on("change", () => onQR(file))
    // watcher 是 EventEmitter，不接 error 会把异常抛成 uncaughtException 打崩进程
    .on("error", err => Bot.makeLog("error", ["二维码监视出错", err], "JumpByte"))
  watchers.set(file, watcher)
  return watcher
}

/** 停止监视某个目录（删网关配置时调用） */
export function unwatchQRCode(dir) {
  const file = path.resolve(dir, "qrcode.png")
  const watcher = watchers.get(file)
  if (!watcher) return
  watcher.close()
  watchers.delete(file)
  latestQR.delete(path.resolve(dir))
}

/**
 * 挑几个能用来发私信的 Bot。
 *
 * 抖音号自己掉线时发不出消息（要人工重新登录才有的这些提示，前提就是它掉线了），
 * 所以排掉本适配器的 Bot，用其他在线的（通常是 QQ）来推。
 * 一个都挑不出来时返回 undefined，让 `sendMasterMsg` 用它的默认值 —— 它内部会等
 * `connect.<bot_id>` 事件最多 5 分钟（见 lib/bot.js#sendFriendMsg），
 * 所以 Yunzai 刚启动、QQ 还没连上时消息也不会丢。
 */
function masterSenders() {
  const senders = Object.keys(cfg.master).filter(id => Bot[id] && Bot[id].adapter?.id !== "douyin")
  return senders.length ? senders : undefined
}

/**
 * 最近操作过本适配器的主人，登录类提醒的首选收件人。
 *
 * 提醒由**网关日志信号**触发（cookie 失效、网关等短信码），那一刻并没有「谁触发的」这个
 * 概念，所以最初只能 `sendMasterMsg` 广播 —— 而 `cfg.master` 里有几个主人就发几份，
 * 一次登录人人收到一条。记下最后一个下过 `#jp` 指令的私聊会话，就能把提醒收敛到
 * 「在管这个抖音号的那个人」身上。
 *
 * 不设有效期：这条记录回答的是「谁在管这个号」，而不是「谁此刻守在键盘前」—— 提醒本身
 * 是条待办（去发 `#jp登录`），隔多久看到都仍然有效。人换了就让新的人随便发一条 `#jp` 指令
 * 顶掉，或者在配置里写死 `notify_master`。
 *
 * 只记私聊、且只记**该 Bot 自己的主人**（见 `rememberOperator`），所以拿它当收件人不会把
 * 「去扫码」这类提示发给陌生人。进程重启就清空，那时回落广播。
 */
let operator

/**
 * 记下操作者，由 `#jp` 指令的 reply 钩子调用（见 index.js）。
 *
 * 三道校验都不能省：
 *   - **仅私聊**。提醒里带的是「请发 #jp登录」这类引导，群里发等于把账号维护流程摊开给群友。
 *   - **必须是这个 Bot 的主人**。钩子跑在框架权限判定**之前**（lib/plugins/loader.js#273 的
 *     accept 与插件方法调用都早于 #299 的 filtPermission），普通用户发一句 `#jp状态` 同样会
 *     走到这里 —— 记下他就等于把提醒发给了陌生人。
 *   - **不能是抖音号自己**。它掉线才需要这些提醒，用它当收件人必然发不出去。
 *
 * @param {object} e Yunzai 消息事件
 * @param {Record<string, string[]>} [masters] `cfg.master`，bot_id → 主人列表（测试可注入）
 * @returns {boolean} 是否记下了
 */
export function rememberOperator(e, masters = cfg.master) {
  if (!e || e.isGroup) return false
  const self_id = String(e.self_id ?? "")
  const user_id = String(e.user_id ?? "")
  if (!self_id || !user_id) return false
  if (!masters[self_id]?.includes(user_id)) return false
  if (Bot[self_id]?.adapter?.id === "douyin") return false
  operator = { self_id, user_id }
  return true
}

/**
 * 定出登录提醒该发给谁：配置里写死的优先，其次是最近的操作者。
 *
 * 抽成不碰全局的纯函数，判据一眼可数。两处都要再验一遍「是不是这个 Bot 的主人」——
 * `notify_master` 是手填的（可能写错或指向已删掉的号），`operator` 则可能因为用户改了
 * `config/other.yaml` 而失效。验不过就退回 undefined，由调用方回落广播。
 *
 * @param {{self_id: string, user_id: string}|undefined} op 内存里记下的操作者
 * @param {Record<string, string[]>} masters `cfg.master`，bot_id → 主人列表
 * @param {string} [pinned] 配置项 `notify_master`，格式 `bot_id:user_id`
 * @returns {{self_id: string, user_id: string}|undefined}
 */
export function pickOperator(op, masters = {}, pinned = "") {
  const ok = i => (i && masters[i.self_id]?.includes(i.user_id) ? i : undefined)

  const text = String(pinned || "").trim()
  if (text) {
    // 与 config/other.yaml 的 master 同一种写法：冒号左边是 Bot，右边是人。
    // uid 里可能带冒号（QQBot 的 openid 就是 `前缀:openid`），所以只切第一个。
    const at = text.indexOf(":")
    if (at > 0) {
      const hit = ok({ self_id: text.slice(0, at), user_id: text.slice(at + 1) })
      if (hit) return hit
      Bot.makeLog("warn", `notify_master 配的 ${text} 不在主人列表里，已忽略`, "JumpByte")
    } else {
      Bot.makeLog("warn", `notify_master 要写成 Bot账号:主人账号，收到的是 ${text}`, "JumpByte")
    }
  }

  return ok(op)
}

/**
 * 发一条登录类提醒：能定位到收件人就只发他，否则回落广播给全部主人。
 *
 * 回落是必需的：Yunzai 刚启动、还没人下过 `#jp` 指令时没有「操作者」可言，
 * 这时宁可多几个人收到「去扫码」，也不要没人知道号掉了。想让它永远只发一个人，
 * 在 `config/jumpbyte.yaml` 里填 `notify_master`。
 *
 * 定向那次**发失败也回落广播**：`sendFriendMsg` 的 Promise 会带着适配器那侧的错误拒绝
 * （对方把机器人删了、那个适配器正好也掉线），此时静默失败等于没提醒 —— 而这条消息的
 * 全部意义就是「让人知道」。收件人所在的 Bot 已经不在 `Bot` 上时同理直接广播，
 * 否则 `sendFriendMsg` 会挂在 `connect.<bot_id>` 上干等 5 分钟。
 *
 * @param {string} msg 提醒正文
 * @returns {Promise<string>} 日志用的去向描述
 */
async function notifyMaster(msg) {
  const to = pickOperator(operator, cfg.master, config.notify_master)
  if (to && Bot[to.self_id])
    try {
      await Bot.sendFriendMsg(to.self_id, to.user_id, msg)
      return `已私信主人 ${to.user_id}`
    } catch (err) {
      Bot.makeLog("warn", [`私信主人 ${to.user_id} 失败，改为通知全部主人`, err], "JumpByte")
    }
  await Bot.sendMasterMsg(msg, masterSenders())
  return "已通知全部主人"
}

/**
 * 提醒主人「该登录了」——**只发通知，不发码**。
 *
 * 多适配器下码要发给谁没有正确答案（`cfg.master` 是 bot_id → 主人列表的映射），
 * 所以这里发的是一句纯文本提醒；真正的二维码要主人发 `#jp登录` 才回给他所在的那个会话。
 * 这样既确定了身份，也保证码不会落到群里。
 *
 * 收件人优先取「最近操作过本适配器的那个主人」（见 `notifyMaster`），定位不到才广播 ——
 * 宁可多几个人收到「去扫码」，也不要没人知道号掉了。码本身仍然只有主动索取的人拿得到。
 *
 * @param {string} [label] 网关备注名，用于多网关时区分
 * @param {string} [reason] 触发原因，拼进提示语
 */
export async function notifyQRCode(label = "", reason = "登录已失效") {
  if (!config.qr_push) return
  try {
    const to = await notifyMaster(
      `抖音账号${label ? ` [${label}]` : ""}${reason}，网关已生成新的登录二维码。\n` +
        `请对我发送：#jp登录\n我会把二维码回到你这个会话里（${QR_TTL} 秒内有效，过期再发一次即可）。`,
    )
    Bot.makeLog("mark", `${to}用 #jp登录 取二维码`, "JumpByte")
  } catch (err) {
    Bot.makeLog("error", ["登录提醒发送失败，请用 #jp登录 主动取码", err], "JumpByte")
  }
}

/**
 * 网关在等短信验证码时提醒主人。
 *
 * 跟二维码提醒是同一件事的另一半：手机号登录的账号 cookie 失效后，网关会重新发短信并
 * **卡在 stdin 上等**。托管模式下那行提示只进了 Yunzai 日志，没人盯着 —— 半夜失效的话
 * 抖音号会一直掉线，直到用户想起来看 `#jp状态`。这条私信就是把「现在需要你」送出来。
 *
 * 沿用 `qr_push` 开关而不是新加一个：两者是同一类「登录要人工介入」的通知，
 * 关掉推送的人不会只想关掉其中一种。
 *
 * @param {string} phone 网关打出的收码号码（已由网关打码）
 * @param {string} [label] 网关备注名
 */
export async function pushSmsPrompt(phone, label = "") {
  if (!config.qr_push) return
  try {
    const to = await notifyMaster(
      `抖音账号${label ? ` [${label}]` : ""}正在登录，网关已把验证码发往 ${phone}。\n` +
        "收到后私聊发送：#jp验证码 123456\n（验证码属于账号凭据，别发群里）",
    )
    Bot.makeLog("mark", `${to}输入短信验证码`, "JumpByte")
  } catch (err) {
    Bot.makeLog("error", ["短信提示推送失败，请用 #jp状态 查看登录阶段", err], "JumpByte")
  }
}
