/**
 * 锅巴配置支持：把抖音适配器的配置暴露给锅巴（Guoba-Plugin）面板。
 *
 * 锅巴自动扫描 `plugins/<name>/guoba.support.js` 并调用本文件导出的 `supportGuoba()`，
 * 用其中的 `configInfo.schemas` 生成表单，打开面板时调 `getConfigData()`，
 * 点确定时调 `setConfigData(data, { Result })`。
 *
 * 落盘走的是与指令、手改 YAML 完全相同的那一条路 —— `Model/config.js` 的 `config` 单例加
 * `configSave()`（框架 `lib/plugins/config.js` 提供）。所以锅巴、`#jp设置` 与直接编辑
 * `config/jumpbyte.yaml` 三处改的是同一份配置，任一处保存后另两处立即读到新值。
 *
 * 两件事需要留意：
 *
 *   1. **`bot` 数组不进面板**。它是「已接入的网关列表」，由 `#jp目录` / `#jp设置` 在**连接
 *      成功后**才写入 —— 那个校验（读 bot.json、连 WS、等 hello 帧）是这份配置有意义的前提，
 *      在表单里手填等于绕过它，存一堆连不上的地址。面板里只做只读展示。
 *
 *   2. **改完大多要重启**。本插件目录含 `index.js`，按 loader 的规则不注册热重载；而
 *      `auto.*` 那几项是在启动时读一遍去装 Go、编译、拉起进程的。保存后的提示里会说明
 *      哪些立即生效、哪些要 `#重启` 或 `#jp重启`。
 *
 * 作者：H　官网：https://hlz7.com
 */
import path from "node:path"
import { fileURLToPath } from "node:url"
import lodash from "lodash"
import { config, configSave } from "./Model/config.js"

/** 插件根目录（本文件就在根下），用于给锅巴一个绝对路径的图标 */
const PLUGIN_ROOT = path.dirname(fileURLToPath(import.meta.url))

/** 表单里出现但不是配置路径的字段，`setConfigData` 要跳过它们 */
const VIRTUAL_FIELDS = new Set(["gatewayList", "gatewayHelp"])

/**
 * 已接入网关的只读概览，`token` 只留前 4 位。
 *
 * 完整 token 不回填：锅巴面板是浏览器里的页面，回填意味着那串 48 位 hex 随接口发到前端、
 * 留在浏览器缓存与开发者工具里。它等同于网关的调用权限（能拿它直接发消息）。
 */
function gatewayList() {
  const rows = config.bot.map((i, n) => ({
    index: n + 1,
    url: i.url || "",
    name: i.name || "",
    token: i.token ? `${i.token.slice(0, 4)}****` : "（网关未设 token）",
    dir: i.dir || "",
  }))
  if (config.auto?.enable && !rows.length)
    rows.push({
      index: 0,
      url: "（自动托管，地址与 token 由 bot.json 现读）",
      name: "自动托管",
      token: "—",
      dir: "",
    })
  return rows
}

/**
 * 锅巴约定的入口，返回插件信息与配置表单定义。
 *
 * @returns {{pluginInfo: object, configInfo: object}}
 */
export function supportGuoba() {
  return {
    pluginInfo: {
      name: "jumpbyte-plugin",
      title: "抖音适配器",
      description:
        "把抖音私信 / 群聊接入 Yunzai：自动托管 jumpbyte-bot 网关（装 Go、编译、守活），扫一次码即用",
      author: "H",
      authorLink: "https://hlz7.com",
      link: "https://github.com/HL-z7/jumpbyte-plugin-private",
      isV3: true,
      isV2: false,
      showInMenu: "auto",
      // iconify 图标名，见 https://icon-sets.iconify.design。不给 iconPath 是因为
      // 插件目录里没有图标文件，锅巴读不到文件时会退回这里
      icon: "ri:tiktok-fill",
      iconColor: "#fe2c55",
    },

    configInfo: {
      schemas: [
        {
          component: "Divider",
          label: "抖音适配器 · by H （hlz7.com）",
        },
        {
          field: "permission",
          label: "指令权限",
          bottomHelpMessage:
            "全部 #jp 指令所需权限。不建议改：owner / admin 只在群里校验，私聊等于放开给任何人，而这些指令能取二维码、停网关，等于抖音号的控制权。#jp登录 与 #jp验证码 写死仅私聊，不受此项影响",
          component: "Select",
          componentProps: {
            options: [
              { label: "仅主人（推荐）", value: "master" },
              { label: "主人 + 群主（私聊不校验）", value: "owner" },
              { label: "主人 + 群主 + 群管理（私聊不校验）", value: "admin" },
            ],
          },
        },

        { component: "Divider", label: "网关自动托管（改动需 #jp重启 或 #重启）" },
        {
          field: "auto.enable",
          label: "自动托管网关",
          bottomHelpMessage:
            "开着的话启动时自动检测 Go、拉网关源码、编译、把网关当子进程跑起来，你只需扫一次码。关掉则完全不碰 Go 与子进程，只做纯适配器（跨机部署必须关）",
          component: "Switch",
        },
        {
          field: "auto.install_go",
          label: "允许自动安装便携 Go",
          bottomHelpMessage:
            "缺 Go 时下一份便携版（约 60MB）到 data/jumpbyte/go，校验官方 sha256。不写环境变量、不改 PATH、不进注册表，卸载就是删目录。关掉则只用系统已装的",
          component: "Switch",
        },
        {
          field: "auto.repo",
          label: "网关源码仓库",
          bottomHelpMessage: "默认使用 HL-z7/jumpbyte-bot。已有源码目录请核对 origin 地址。",
          component: "Input",
        },
        {
          field: "auto.update",
          label: "每次启动更新网关源码",
          bottomHelpMessage:
            "启动时 git pull 一次。网关还在活跃开发，自动更新可能引入未测的改动 —— 平时关掉，想更新时发 #jp更新网关",
          component: "Switch",
        },
        {
          field: "auto.port",
          label: "网关监听端口",
          bottomHelpMessage: "仅首次生成 bot.json 时用，之后以 bot.json 为准",
          component: "InputNumber",
          componentProps: { min: 1, max: 65535 },
        },
        {
          field: "auto.send_channel",
          label: "发送通道",
          bottomHelpMessage:
            "http（imapi）是默认。群聊在该通道可能被风控拒掉（status_code 7523），换 ws 用安卓端身份可绕开",
          component: "Select",
          componentProps: {
            options: [
              { label: "http —— imapi（默认）", value: "http" },
              { label: "ws —— 安卓端身份，群聊被风控时用", value: "ws" },
            ],
          },
        },
        {
          field: "auto.restart",
          label: "网关退出后自动重启",
          bottomHelpMessage: "带退避，最长 60 秒一次",
          component: "Switch",
        },
        {
          field: "auto.wait",
          label: "等待网关就绪(秒)",
          bottomHelpMessage: "首次要拉 Go 模块依赖、可能还要扫码，别设太短",
          component: "InputNumber",
          componentProps: { min: 10, max: 600 },
        },
        {
          field: "auto.goproxy",
          label: "Go 模块代理",
          bottomHelpMessage: "国内用 goproxy.cn；境外机器可改 https://proxy.golang.org,direct",
          component: "Input",
        },
        {
          field: "auto.src_dir",
          label: "源码目录",
          bottomHelpMessage: "留空用 data/jumpbyte/jumpbyte-bot",
          component: "Input",
        },
        {
          field: "auto.work_dir",
          label: "网关工作目录",
          bottomHelpMessage:
            "bot.json / cookie.json / qrcode.png 落在这。留空用 data/jumpbyte/gateway",
          component: "Input",
        },

        { component: "Divider", label: "登录" },
        {
          field: "qr_push",
          label: "需要登录时私信提醒主人",
          bottomHelpMessage:
            "cookie 失效后网关会自动重新登录，但要人递一次凭据。提醒里**只有一句「请发 #jp登录」，不含二维码**。关掉只是不再提醒，#jp登录 照样能取码",
          component: "Switch",
        },
        {
          field: "notify_master",
          label: "固定提醒谁",
          bottomHelpMessage:
            '写成 "Bot账号:主人账号"（同 config/other.yaml 的 master），如 "10000:20000"。留空则发给最后一个用过 #jp 指令的主人，一个都定不出来时才广播给全部主人',
          component: "Input",
          componentProps: { placeholder: "10000:20000" },
        },

        { component: "Divider", label: "插件更新" },
        {
          field: "update_restart",
          label: "#jp更新 后自动重启",
          bottomHelpMessage:
            "本插件目录含 index.js，按框架规则不注册热重载 —— 更新完不重启就是代码躺在磁盘上不生效。重启会断掉这台 Yunzai 上所有适配器几十秒，重启前会先回一句提示。关掉则只提示、由你自己发 #重启",
          component: "Switch",
        },

        { component: "Divider", label: "发图" },
        {
          field: "image_direct",
          label: "图片直传（建议保持开启）",
          bottomHelpMessage:
            "适配器读取网关目录的 cookie.json 并加密上传。关闭或直传失败时改由网关上传，跨机部署需更新网关。",
          component: "Switch",
        },
        {
          field: "image_fallback",
          label: "直传失败时的退路",
          bottomHelpMessage:
            "直传与网关 upload_image 都失败（cookie 失效、跨机部署）时怎么办。auto：链接是公网地址就按 URL 发图，否则退回发链接",
          component: "Select",
          componentProps: {
            options: [
              { label: "auto —— 自动选（推荐）", value: "auto" },
              { label: "emoji —— 总按 URL 发图（客户端支持不可靠）", value: "emoji" },
              { label: "link —— 总发一条直链文本", value: "link" },
              { label: "off —— 不降级，直接报错", value: "off" },
            ],
          },
        },
        {
          field: "image_host.url",
          label: "图床上传接口",
          bottomHelpMessage:
            "只在退路里用得上（直传正常工作时不会碰它）。有图床就不必把 Yunzai 的文件服务暴露到公网，图也不会因链接过期变死链。自己搭一个只需三十行 Node，教程见插件目录的 自建图床.md。留空则用 Bot.fileToUrl",
          component: "Input",
          componentProps: { placeholder: "http://1.2.3.4:5733/api/upload" },
        },
        {
          field: "image_host.field",
          label: "图床文件字段名",
          bottomHelpMessage: "multipart 里文件那一项叫什么。多数图床是 file，也有用 image 的",
          component: "Input",
          componentProps: { placeholder: "file" },
        },
        {
          field: "image_host.url_path",
          label: "图片地址在响应里的路径",
          bottomHelpMessage:
            "点路径，如 url / data.url / data.links.url。留空则按 url → data.url → data.link 依次试探；填明确路径更可靠",
          component: "Input",
          componentProps: { placeholder: "url" },
        },
        {
          field: "image_host.timeout",
          label: "图床上传超时(秒)",
          component: "InputNumber",
          componentProps: { min: 5, max: 300 },
        },
        {
          field: "image_quality",
          label: "收图取哪一档",
          bottomHelpMessage: "网关下发的都是已解密的本地代理链接，可直接当图片 url 用",
          component: "Select",
          componentProps: {
            options: [
              { label: "origin —— 原图", value: "origin" },
              { label: "large", value: "large" },
              { label: "medium", value: "medium" },
              { label: "thumb —— 缩略图", value: "thumb" },
            ],
          },
        },
        {
          field: "upload_limit",
          label: "上传原始字节上限",
          bottomHelpMessage:
            "网关请求体上限 12MB，base64 后膨胀 4/3，所以原始文件必须小于 9MB。默认 8388608（8MB）",
          component: "InputNumber",
          componentProps: { min: 102400, max: 9437184, step: 1048576 },
        },
        {
          field: "video_cover",
          label: "发视频的默认封面",
          bottomHelpMessage:
            "支持本地路径、http(s) 或 base64://，留空自动提取首帧。发送视频和波形语音需要 FFmpeg 与 FFprobe。",
          component: "Input",
        },

        { component: "Divider", label: "消息与协议" },
        {
          field: "native_forward",
          label: "原生合并转发",
          bottomHelpMessage: "实验性。开启后抖音可能将正文替换为 [文本]。关闭后短记录发单条文本，长记录优先发长图。",
          component: "Switch",
        },
        {
          field: "forward_via_self",
          label: "合并转发使用自聊中转",
          bottomHelpMessage: "需开启原生合并转发。最多 20 条文本、图片、视频或波形语音会逐条发到机器人自聊并保留，目标仅收到一张卡片。",
          component: "Switch",
        },
        {
          field: "reply_quote",
          label: "引用回复用 send_reply",
          bottomHelpMessage:
            "**默认关，别轻易打开**。网关返回成功，但抖音客户端把这条消息渲染成空白 —— 而 reply(msg, true) 是 Yunzai 的惯例写法，开了等于句句发不出来。关掉则丢掉引用只发正文",
          component: "Switch",
        },
        {
          field: "at_to_text",
          label: "at 降级为 @昵称 文本",
          bottomHelpMessage: "抖音没有 at 结构。关掉则直接丢弃 at 段",
          component: "Switch",
        },
        {
          field: "emit_self",
          label: "自己发的消息也投成事件",
          bottomHelpMessage:
            "需同时在网关 bot.json 里开 emit_self。该事件不带 sender_id 与媒体子对象，开启易与自身回复形成回环",
          component: "Switch",
        },

        { component: "Divider", label: "连接" },
        {
          field: "heartbeat",
          label: "心跳间隔(秒)",
          bottomHelpMessage: "上行 ping，用于探活半开连接（TCP 不报错但对端已经不在了）",
          component: "InputNumber",
          componentProps: { min: 5, max: 300 },
        },
        {
          field: "reconnect",
          label: "断线重连间隔(秒)",
          component: "InputNumber",
          componentProps: { min: 1, max: 300 },
        },
        {
          field: "timeout",
          label: "动作超时(秒)",
          bottomHelpMessage: "发视频要走 TOS 分片上传，别设太短",
          component: "InputNumber",
          componentProps: { min: 10, max: 600 },
        },

        { component: "Divider", label: "已接入的网关（只读）" },
        {
          field: "gatewayList",
          label: "网关列表",
          bottomHelpMessage:
            "只读。增删请用指令：#jp目录 <网关目录>（同机，自动读 bot.json）/ #jp设置 <地址> [token]（跨机）/ #jp删除 <地址>。指令会先连上再落盘，在这里手填等于绕过那道校验、存一堆连不上的地址。token 只显示前 4 位",
          component: "GSubForm",
          componentProps: {
            multiple: true,
            schemas: [
              {
                field: "url",
                label: "地址",
                component: "Input",
                componentProps: { disabled: true },
              },
              {
                field: "name",
                label: "备注",
                component: "Input",
                componentProps: { disabled: true },
              },
              {
                field: "token",
                label: "token",
                component: "Input",
                componentProps: { disabled: true },
              },
              {
                field: "dir",
                label: "工作目录",
                component: "Input",
                componentProps: { disabled: true },
              },
            ],
          },
        },

        {
          field: "gatewayHelp",
          label: "常用指令",
          bottomHelpMessage:
            "#jp登录 取二维码（仅私聊）· #jp状态 看进程与账号 · #jp日志 看网关输出 · #jp验证码 <码> 送短信码 · #jp更新 更新插件 · #jp更新网关 更新网关 · #jp帮助 全部指令",
          component: "Input",
          componentProps: { disabled: true, placeholder: "见下方说明" },
        },
      ],

      /**
       * 锅巴打开面板时读取。
       *
       * `config` 是框架 `makeConfig` 造出来的响应式对象，直接 cloneDeep 交出去即可 ——
       * 它已经是「YAML 与默认值深合并」后的完整配置树。再补上两个只读的表单专用字段。
       */
      getConfigData() {
        return {
          ...lodash.cloneDeep(config),
          gatewayList: gatewayList(),
          gatewayHelp: "",
        }
      },

      /**
       * 锅巴点确定时写入。
       *
       * 锅巴提交的是**扁平点路径**（`auto.enable`、`image_host.url`），点路径与配置树的嵌套
       * 天然对应，所以逐个 `lodash.set` 回 `config` 即可。
       *
       * **先校验、再改 config**，不是边改边验：`config` 是模块级的活对象，适配器正在用它
       * （每条消息都读 `config.image_fallback` 之类）。若边改边验，第三项校验不通过时前两项
       * 已经生效了 —— 面板上显示「保存失败」，实际却有一半改动在跑着，且没落盘，重启后又变回去。
       *
       * 三件事要挡住：
       *   - 虚拟字段（`gatewayList` / `gatewayHelp`）不落盘，它们不是配置项。
       *   - `bot` 数组不接受表单提交：schemas 里没有它，但万一锅巴带回来了也要忽略 ——
       *     覆盖它等于把已接入的网关配置弄坏。
       *   - `image_host.url` 填了却不是 http(s) 时直接拒绝：那种值的表现是「发图静默失败、
       *     日志里一句图床请求失败」，拦在保存前比事后排查省事。
       *
       * @param {object} data 锅巴提交的扁平表单值
       * @param {{Result: object}} ctx 锅巴注入的结果构造器
       */
      async setConfigData(data, { Result }) {
        try {
          // 第一趟：挑出真正有变化的项，什么都不写
          const patch = []
          for (const [keyPath, value] of Object.entries(data || {})) {
            if (VIRTUAL_FIELDS.has(keyPath)) continue
            // bot 是「连接成功才写入」的产物，不能由表单覆盖
            if (keyPath === "bot" || keyPath.startsWith("bot.")) continue
            if (lodash.isEqual(lodash.get(config, keyPath), value)) continue
            patch.push([keyPath, value])
          }

          // 第二趟：校验。用提交值而不是 config 里的值 —— 此刻还没写进去
          const submitted = new Map(patch)
          if (submitted.has("image_host.url")) {
            const api = String(submitted.get("image_host.url") || "").trim()
            if (api && !/^https?:\/\//.test(api))
              return Result.error("图床上传接口要以 http:// 或 https:// 开头")
          }

          if (!patch.length) return Result.ok({}, "没有改动")

          // 第三趟：落地并写盘
          for (const [keyPath, value] of patch) lodash.set(config, keyPath, value)
          await configSave()

          // 哪些改动要重启才生效，说清楚 —— 否则用户会以为保存没生效
          const notes = []
          if (patch.some(([k]) => k.startsWith("auto.")))
            notes.push("自动托管相关的改动要 #jp重启（换端口/目录/仓库则需 #重启）")
          if (submitted.has("permission"))
            notes.push("指令权限在插件加载时读入 rule，要 #重启 才生效")
          const tail = notes.length ? `。${notes.join("；")}` : "，已即时生效"
          return Result.ok({}, `保存成功，共 ${patch.length} 项改动${tail}`)
        } catch (err) {
          Bot.makeLog("error", ["锅巴保存配置失败", err], "JumpByte")
          return Result.error(err.message)
        }
      },
    },
  }
}
