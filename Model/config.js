/**
 * 适配器配置（config/jumpbyte.yaml）
 *
 * 复用框架的 `lib/plugins/config.js`：它负责「读 YAML → 与默认值深合并 → 有差异就落盘」，
 * 并按 `cfg.bot.file_watch` 决定是否热更新配置文件，因此这里只声明字段与默认值。
 *
 * 注意 makeConfig 内部用 lodash.merge 合并，数组是**按下标**合并的：
 * `bot` 数组的默认值必须为空，否则用户删账号后会被默认值重新填回来。
 */
import makeConfig from "../../../lib/plugins/config.js"

const { config, configSave, configFile } = await makeConfig(
  "jumpbyte",
  {
    /** 说明文字，由下方 keep 覆写，仅为了让它排在 YAML 最前面 */
    tips: "",
    /** 配置指令所需权限，见 lib/plugins/loader.js#filtPermission */
    permission: "master",
    /** 本机备注，按机器人 UID 和联系人 UID 隔离，不修改抖音账号。 */
    local_remarks: {},
    /** 面板对外地址（不含路径），留空时生成本机和局域网入口。推荐 HTTPS 反代，HTTP 直连不加密。 */
    panel_origin: "",
    /** 低内存默认关闭。仅在明确启用后允许额外的 Chromium 好友同步。 */
    browser_friends: false,

    /**
     * 自动托管网关（默认开启，这是推荐用法）。
     *
     * 开着的话装完插件 `#重启` 就能用：适配器自己检测 Go（缺了装一份便携版）、克隆网关源码、
     * 编译、把网关当子进程拉起来、读它生成的 bot.json 接进来。用户唯一要做的是扫一次码
     * —— 对机器人发 `#jp登录`，二维码就回到那个会话里。
     *
     * 关掉它就退回手动模式：自己编译、自己开终端跑网关，再用 `#jp目录` / `#jp设置` 接入。
     * 跨机部署必须关掉（网关在别的机器上，本机托管无从谈起）。
     */
    auto: {
      /** 总开关。置 false 则完全不碰 Go 与子进程，只做纯适配器 */
      enable: true,

      /**
       * 允许自动下载安装便携 Go（约 60MB，解压后约 250MB）。
       *
       * 装到 `data/jumpbyte/go`，**不写系统环境变量、不改 PATH、不进注册表** ——
       * 只在编译时把 GOROOT 塞进那次 spawn 的 env。卸载就是删目录。
       *
       * 置 false 则只用系统已装的 Go，没有就报错让用户自己装。
       */
      install_go: true,

      /** 网关源码仓库。默认使用支持引用、PB 和用户资料的 fork。 */
      repo: "https://github.com/HL-z7/jumpbyte-bot.git",

      /** 每次启动时 git pull 一次网关源码。网关还在活跃开发，但自动更新可能引入未测的改动 */
      update: false,

      /** 源码目录。留空用 data/jumpbyte/jumpbyte-bot */
      src_dir: "",

      /**
       * 网关工作目录（bot.json / cookie.json / qrcode.png / bot.db 落在这）。
       * 留空用 data/jumpbyte/gateway。网关的 config.Dir 是 "."，所以这就是它的 cwd。
       */
      work_dir: "",

      /** 网关监听端口。仅在首次生成 bot.json 时用，之后以 bot.json 为准 */
      port: 9503,

      /** 网关发送通道：http（默认，imapi）/ ws（安卓端身份，群聊被风控时换它） */
      send_channel: "http",

      /** 网关进程意外退出后自动重启（带退避，最长 60 秒一次） */
      restart: true,

      /** 等待网关就绪的秒数。首次要拉依赖 + 可能要扫码，别设太短 */
      wait: 90,

      /** Go 模块代理。默认 goproxy.cn，境外机器可改 https://proxy.golang.org,direct */
      goproxy: "https://goproxy.cn,direct",
    },

    /**
     * 网关列表，一个网关对应一个抖音账号（jumpbyte-bot 是单账号进程）
     * @property {string} url   网关 HTTP 地址，如 http://127.0.0.1:9503
     * @property {string} token 网关 bot.json 里的 token；网关未设 token 时留空
     * @property {string} name  备注名，仅用于日志与账号列表
     * @property {string} dir   该网关的工作目录，缺省用下面的 gateway_dir
     */
    bot: [],
    /** 与主网关同时启用的额外账号，各自使用独立网关与工作目录。 */
    extra_bot: [],

    /**
     * 网关工作目录（`bot.json` / `cookie.json` / `qrcode.png` 所在），仅同机部署有意义。
     *
     * **自动模式下不用填**：`auto.work_dir`（默认 data/jumpbyte/gateway）就是它，适配器
     * 自己知道。这一项是给手动模式用的 —— 你自己在别处跑了个网关，告诉适配器它在哪。
     *
     * 填了它能省掉两件手工活：
     *   1. `#jp目录 <路径>` 一键接入 —— 地址与 token 都从 bot.json 读，不用把 48 位
     *      hex 抄进聊天框（抄错要重来，抄对了 token 也留在聊天记录里）
     *   2. cookie 失效时网关会重新出码并写 qrcode.png，适配器记下它，`#jp登录` 就能取到
     *
     * 跨机部署留空，用 `#jp设置 <地址> <token>` 手填。
     */
    gateway_dir: "",

    /**
     * 网关需要登录时（首次部署、cookie 失效）私信提醒主人。
     *
     * **提醒里不含二维码**，只有一句「请发 #jp登录」。因为 TRSS 是多适配器框架，
     * `cfg.master` 是「bot_id → 主人列表」的映射 —— 主动推码就得替用户决定推给哪个适配器的
     * 哪个主人，而那个问题没有正确答案。改成主人自己来要：码回给他所在的那个会话，
     * 身份天然确定，也堵死了码被发进群的可能（二维码扫一下就是账号控制权）。
     *
     * 置 false 只是不再主动提醒，`#jp登录` 照样能取码。
     */
    qr_push: true,

    /**
     * 把登录提醒**固定**发给某个人，格式 `Bot账号:主人账号`（与 `config/other.yaml` 的
     * `master` 写法一致，如 `"10000:20000"`）。
     *
     * 留空（默认）时按「最后一个下过 `#jp` 指令的主人」定向 —— 谁在管这个抖音号，提醒就给谁；
     * 一个都定不出来（Yunzai 刚启动、还没人发过指令）才广播给全部主人。填了它就不再猜，
     * 所有登录提醒只发这一个人；填错（不在主人列表里）会记一条 warn 并退回自动定向。
     */
    notify_master: "",

    /**
     * `#jp更新` 成功后自动重启 Yunzai（默认开）。
     *
     * 本插件目录含 `index.js`，按 loader 的规则不注册热重载 —— 更新完的代码不重启就是躺在
     * 磁盘上不生效，而「更新了但没生效」比「更新时断一下」更容易让人困惑（用户会以为更新
     * 失败，再更新一次，还是老代码）。
     *
     * 重启会断掉这台 Yunzai 上**所有**适配器几十秒，重启前会先回一句提示。
     * 置 `false` 则只提示、由你自己挑时候发 `#重启`。
     */
    update_restart: true,

    /** 上行 `{"type":"ping"}` 间隔（秒）。网关另有 30s 的 WS 控制帧 ping，ws 库会自动回 pong */
    heartbeat: 30,
    /** 断线重连间隔（秒） */
    reconnect: 5,
    /** HTTP 动作超时（秒）。发视频要走 TOS 分片上传，别设太短 */
    timeout: 120,

    /**
     * 收图取哪一档解密链接：origin / large / medium / thumb
     * 网关事件里的 links.* 都是**已解密**的本地代理链接，可直接当图片 url 用
     */
    image_quality: "origin",

    /**
     * 图片直传（默认开）。
     *
     * 同机部署可由适配器读取网关工作目录的 cookie.json 并加密上传。
     * 关闭或直传失败后改用网关 upload_image，推荐跨机部署使用新版网关。
     */
    image_direct: true,

    /**
     * 图片上传失败时的退路。
     *
     * 开着 `image_direct` 的话正常不会走到这里 —— 只有直传与网关 `upload_image` 都失败
     * （cookie 失效、抖音改接口、跨机部署等）才轮到它。不给退路的话整条消息连文字一起
     * 发不出去，渲染图类插件（miao-plugin 的 `#帮助` 等）在抖音上完全哑掉。四档取值：
     *
     *   `auto`（默认）链接是公网地址就用 `emoji`，否则退回 `link`，并在日志里说明原因。
     *   `emoji` 用 `send_emoji` 按 URL 发。抖音表情不加密，但**客户端对外部 URL 的支持
     *           并不可靠**（实测发出去可能什么都不显示），所以这只是退路的退路。
     *   `link`  改发一条直链文本，与文件的降级同一套机制。
     *   `off`   不降级，照旧抛错（想让失败暴露在日志里时用）。
     */
    image_fallback: "auto",

    /**
     * 引用回复是否真的用 `send_reply`。
     *
     * **默认关**。网关的 `send_reply` 会返回成功（status=0 且带 server_msg_id），但抖音客户端
     * 把这条消息渲染成**空白** —— 用户什么都看不到。它的 content 是 `imapiReplyContent`
     * （`refmsg_type: 7` + 嵌一层被引用消息的 content JSON，见网关 internal/engine/imactions.go），
     * 逆自网页版真机抓包；手机客户端似乎不认这个形态。
     *
     * 这件事影响面很大：Yunzai 里 `reply(msg, true)` 是惯例写法（本插件自己每条指令回复都带
     * quote），照着发等于**句句发不出来**。所以默认把 `segment.reply` 丢掉、只发正文 ——
     * 抖音私信本来也是一对一，没有引用照样看得懂上下文。
     *
     * 置 `true` 恢复用 `send_reply`（网页版抖音上可能正常，或网关日后修好了）。
     */
    reply_quote: false,

    /** 原生卡片在部分客户端会显示占位符。默认短记录合成一条，长记录生成长图。 */
    native_forward: false,
    /** 合并前逐条将文本和媒体发给机器人自己并保留，目标仅收到一张卡片。 */
    forward_via_self: false,

    /**
     * 自定义图床，**只在退路里用**（`image_direct` 正常工作时不会碰它）。
     *
     * 用处：直传失效（cookie 过期、跨机部署读不到 cookie.json）时，退路要把图换成一个
     * 公网 URL —— 不配图床就用 `Bot.fileToUrl`，那意味着要把 Yunzai 的文件服务暴露到公网
     * （那个端口上还挂着锅巴面板之类的东西），链接还有有效期（`cfg.bot.file_to_url_time`），
     * 过期后聊天记录里的图变死链。图床把这两件事一起解决了。
     *
     * 自己搭一个只需三十行 Node，见 `自建图床.md`。
     */
    image_host: {
      /**
       * 上传接口地址，如 `http://1.2.3.4:5733/api/upload`。
       * **留空则不启用**，退回 `Bot.fileToUrl`。
       */
      url: "",

      /** 表单里文件字段的名字。多数图床用 `file`，也有用 `image` / `smfile` 的 */
      field: "file",

      /**
       * 从响应 JSON 里取图片 URL 的**点路径**，如 `url` / `data.url` / `data.links.url`。
       *
       * 留空则按 `url` → `data.url` → `data.link` → `data` 依次试探（覆盖常见图床），
       * 试探不中就报错。填明确路径比依赖试探可靠。
       */
      url_path: "url",

      /**
       * 额外请求头，图床要鉴权时用，如 `{ Authorization: "Bearer xxx" }`。
       * 不要自己写 `Content-Type` —— 表单边界由 fetch 自己生成，手写会让服务端解不出文件。
       */
      headers: {},

      /** 上传超时（秒）。走公网且图可能有几百 KB，别设太短 */
      timeout: 30,
    },

    /**
     * 是否把 `message_self`（自己发出的消息）也投递成 Yunzai 事件。
     * 需同时在网关 bot.json 里开 `emit_self`；该事件不带 sender_id 与媒体子对象，
     * 默认关闭以免与自身回复形成回环。
     */
    emit_self: false,

    /**
     * 上传原始字节上限。网关 maxBody 为 12MB，base64 后膨胀 4/3，
     * 故原始文件必须小于 9MB，这里留出请求体余量取 8MB。
     */
    upload_limit: 8388608,

    /**
     * 发视频用的默认封面（网关强制要求 cover 非空）。
     * 支持本地路径 / http(s) / base64://，留空则由 FFmpeg 提取视频首帧。
     */
    video_cover: "",

    /** at 无法映射成抖音协议动作，降级为 `@昵称` 文本前缀；置 false 则直接丢弃 at */
    at_to_text: true,
  },
  {
    tips: [
      "欢迎使用 TRSS-Yunzai JumpByte Plugin (抖音适配器) ! 作者：H",
      "官网：https://hlz7.com",
      "",
      "自动模式（默认）：auto.enable 为 true 时，启动会自动检测 Go、拉源码、编译并托管网关，",
      "  网关起来后对机器人发 #jp登录 取二维码，扫一次即可（也可用 #jp安装 手动触发全流程）",
      "手动模式：auto.enable 置 false，自己编译启动 jumpbyte-bot，再用 #jp目录 <网关目录> 接入",
      "跨机部署：#jp设置 <网关地址> <token>",
      "常用指令：#jp登录 / #jp状态 / #jp日志 / #jp验证码 <码> / #jp账号 / #jp会话 / #jp帮助",
      "指令默认仅主人可用（permission 字段可改），验证码与二维码只在私聊回应",
      "",
      "发图默认本地加密，关闭 image_direct 后由新版网关加密上传；",
      "  万一失效可填 image_host.url 接一个图床作退路，搭建教程见插件目录的 自建图床.md",
    ],
  },
)

export { config, configSave, configFile }
