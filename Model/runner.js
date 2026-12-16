/**
 * 网关进程托管：取源码 → 编译 → 启动 → 守活
 *
 * 网关（jumpbyte-bot）本来要用户自己编译、自己开终端跑、自己盯着登录。这个模块把这套
 * 手工流程搬进 Yunzai：Yunzai 起来时顺手把网关拉起来，Yunzai 退出时把它带走。
 *
 * ## 为什么是「托管子进程」而不是「合进 Yunzai」
 *
 * 抖音 IM 的协议实现（a_bogus 签名、protobuf 收包、图片 AES-GCM 解密、CENC 视频解密）
 * 全在 Go 侧，8000 多行。把它翻成 JS 不现实，所以网关必然是独立进程 —— 本模块要做的只是
 * 让「独立进程」这件事对用户不可见。
 *
 * ## 三件手工活各自怎么消掉
 *
 *   1. **取源码** —— 目录不存在就 `git clone`（框架自带 git，插件更新也靠它）。
 *   2. **编译** —— Go 工具链由 Model/toolchain.js 保证，编译产物落在数据目录。
 *      源码 commit 没变就跳过重编，避免每次启动都等一分钟。
 *   3. **登录** —— 网关的短信验证码从 stdin 读、二维码打在终端上。这里把子进程的 stdio
 *      全接成管道：stdout 转成 Yunzai 日志并识别登录提示，stdin 留给 `#jp验证码`。
 *      这是**唯一**能让「网关在后台跑」和「登录要人工输入」共存的办法。
 */
import { spawn } from "node:child_process"
import fs from "node:fs/promises"
import path from "node:path"
import { DATA_DIR, ensureGo, goEnv } from "./toolchain.js"

/** 编译产物名（Windows 需要 .exe，否则 Windows 不认为它可执行） */
const BIN = process.platform === "win32" ? "jumpbyte-bot.exe" : "jumpbyte-bot"

/** 源码默认落点 */
export const DEFAULT_SRC = path.join(DATA_DIR, "jumpbyte-bot")
/** 网关工作目录默认落点（bot.json / cookie.json / qrcode.png / bot.db 都在这） */
export const DEFAULT_WORK = path.join(DATA_DIR, "gateway")

/**
 * 子进程日志里值得单独提出来的几种状态。
 *
 * 网关把登录提示打在 stdout 上，而托管之后没人看终端 —— 必须把这几句捞出来变成
 * 「Yunzai 里看得见的事」，否则用户只会看到网关一直连不上却不知道它在等自己扫码。
 */
const SIGNALS = [
  { re: /请用\s*App\s*扫码登录|二维码已存本地/, kind: "qrcode" },
  // 号码后面紧跟着「，请输入：」，所以不能用 \S+ 一路吃到底 —— 那会把提示语一起当成号码
  // 塞进「网关在等短信验证码（…）」和私信里。
  { re: /短信验证码已发往\s*([^，,\s]+)/, kind: "sms" },
  { re: /已扫码：([^，,\s]+)/, kind: "scanned" },
  { re: /\[gateway\]\s*已启动/, kind: "ready" },
  { re: /cookie 已失效|cookie 失效/, kind: "invalid" },
  { re: /登录失败|启动失败/, kind: "failed" },
]

/**
 * 认一行日志属于哪种状态；认不出返回 undefined。
 *
 * 提出来是因为有两个调用点：`log()` 要据此更新登录阶段，行切逻辑要据此判断
 * 「这段没有换行的残料值不值得当场出账」（见 `lineFeeder`）。
 */
function matchSignal(line) {
  for (const s of SIGNALS) {
    const m = s.re.exec(line)
    if (m) return { kind: s.kind, m }
  }
  return undefined
}

/**
 * 「这行是个停在原地等输入的提示」的判据：以冒号结尾。
 *
 * 网关的验证码提示是 `fmt.Print`，**不带换行**（见 cmd/bot/main.go#terminalHooks 的
 * `PromptSmsCode`：`fmt.Print("短信验证码已发往 " + mobile + "，请输入：")`）—— 它要的就是
 * 让光标停在冒号后面等人打字。但管道是按换行切行的，这段于是会一直压在缓冲里，
 * 而下一个换行要等到**有人把验证码送进去之后**才来 —— 那正是这条提示想催的事。
 * 不当场认下它，「网关在等验证码」的私信就永远晚一步，甚至等不到。
 */
const PROMPT_TAIL = /[：:]\s*$/

/**
 * 托管一个网关进程。
 *
 * 一个实例对应一个网关（网关是单账号进程，所以也就对应一个抖音号）。
 */
export default class GatewayRunner {
  /**
   * @param {object} conf 自动化配置，见 config.js 的 `auto` 段
   * @param {string} conf.repo     源码仓库地址
   * @param {string} conf.src_dir  源码目录
   * @param {string} conf.work_dir 网关工作目录
   * @param {boolean} conf.install_go 允许自动装 Go
   * @param {string} conf.goproxy  Go 模块代理
   * @param {number} conf.port     网关监听端口
   */
  constructor(conf = {}) {
    this.conf = conf
    this.src = path.resolve(conf.src_dir || DEFAULT_SRC)
    this.work = path.resolve(conf.work_dir || DEFAULT_WORK)
    this.bin = path.join(this.work, BIN)
  }

  /** 子进程句柄，未启动为 undefined */
  proc = undefined
  /** 最近若干行日志，`#jp日志` 用（不落盘：跟 Yunzai 日志重复，且含二维码等一次性内容） */
  logs = []
  /** 当前登录阶段：undefined / "qrcode" / "sms" / "scanned"，供 #jp状态 显示 */
  loginStage = undefined
  /** 是否已看到网关启动成功那行 */
  ready = false
  /** 端口上本来就有活网关，我们只是认下它（没有子进程句柄，管不了 stdin，也不该去杀它） */
  adopted = false
  /** 主动停止标记：置位后 exit 不再自动重启 */
  stopping = false
  /** 连续启动失败次数，用于退避 */
  fails = 0
  /** 盯「认下的」外部网关的轮询定时器，见 watchAdopted */
  adoptTimer = undefined

  /** 记一行网关日志：进 Yunzai 日志 + 环形缓冲，并识别登录阶段 */
  log(level, line) {
    if (!line) return
    if (this.conf.privateLog) {
      // 副号只消费状态，不记录二维码、短信提示、个人资料或原始网关日志。
      const kind = matchSignal(line)?.kind
      if (!kind) return
      if (kind === "ready") this.ready = true
      if (["qrcode","scanned","sms"].includes(kind)) this.loginStage = kind
      this.onSignal?.(kind)
      return
    }
    line = line.replace(/([?&]access_token=)[^&\s]+/gi, "$1***")
    Bot.makeLog(level, line, "JumpByte网关")
    // 二维码图形行不进环形缓冲：盲文点阵有十几行，进去之后 `#jp日志 30` 基本被它占满，
    // 而用户要的是「网关说了什么」。真正需要看码的场合走 qrcode.png 私信推送。
    // Yunzai 日志里那份仍在（debug 级），排查时翻得到。
    if (!this.isQRArt(line)) {
      this.logs.push(`${new Date().toLocaleTimeString("zh-CN")} ${line}`)
      if (this.logs.length > 200) this.logs.shift()
    }

    const sig = matchSignal(line)
    if (!sig) return
    const { kind, m } = sig
    if (kind === "ready") this.ready = true
    else if (kind === "qrcode" || kind === "sms" || kind === "scanned") this.loginStage = kind
    else if (kind === "invalid") this.ready = false
    if (kind === "sms")
      Bot.makeLog(
        "warn",
        `网关在等短信验证码（${m[1]}），请用 #jp验证码 <6位数字> 送进去`,
        "JumpByte",
      )
    this.onSignal?.(kind, m, line)
  }

  /**
   * 造一个「按行喂日志」的 chunk 处理器：每个流一个，各自持有自己的半行缓冲。
   *
   * 管道给的是任意大小的块，一个 chunk 可能截在半行中间，所以要自己攒行。除此之外还要
   * 处理一种反常情况：**有的输出永远等不到换行**。验证码提示停在冒号后面等人打字，
   * 而那个换行是用户输入带来的 —— 也就是说「提醒用户去输入」这句话要等用户先输入才出得来。
   * 所以残料只要像个验证码提示就当场出账，并清掉缓冲（不清的话下一个换行到达时，
   * 整段会连着后面的输出被重复记一次）。
   *
   * @param {string} level 该流对应的日志级别
   */
  lineFeeder(level) {
    let buf = ""
    const emit = line => {
      const t = line.trimEnd()
      if (!t.trim()) return
      this.log(this.isQRArt(t) ? "debug" : level, t)
    }
    return chunk => {
      buf += String(chunk)
      const lines = buf.split(/\r?\n/)
      buf = lines.pop() ?? ""
      for (const line of lines) emit(line)
      // 只认「在等短信验证码」这一种没有换行的提示：网关其余输出都自带换行（fmt.Println）。
      // 把所有以冒号结尾的残料都当成整行会误伤 —— 比如 `二维码已存本地: <路径>` 恰好断在
      // 冒号后面时，一行就被切成两行。
      if (buf && PROMPT_TAIL.test(buf) && matchSignal(buf)?.kind === "sms") {
        emit(buf)
        buf = ""
      }
    }
  }

  /**
   * 保证源码就位：没有就 clone，有就（可选）pull。
   *
   * 用 git 而不是下 zip：网关还在活跃开发（群聊功能标着「等待后续分析」），后续更新
   * `git pull` 一句就行；而且框架自身的插件管理也用 git，环境里必然有。
   *
   * @param {(msg: string) => void} onLog
   * @param {boolean} [update] 已存在时是否 pull
   */
  async ensureSource(onLog = () => {}, update = false) {
    const hasSrc = await Bot.fsStat(path.join(this.src, "go.mod"))
    if (!hasSrc) {
      onLog(`正在获取网关源码：${this.conf.repo}`)
      await Bot.mkdir(path.dirname(this.src))
      // --depth 1：只要能编译，不需要历史，省下大半流量
      const ret = await Bot.exec(
        ["git", "clone", "--depth", "1", this.conf.repo, this.src],
        { timeout: 600000 },
      )
      if (ret.error)
        throw Bot.makeError(`源码克隆失败：${ret.stderr || ret.error.message}`, { cause: ret.error })
      onLog("源码已就位")
    } else if (update) {
      onLog("正在更新网关源码…")
      const ret = await Bot.exec(["git", "-C", this.src, "pull", "--ff-only"], { timeout: 300000 })
      if (ret.error) Bot.makeLog("warn", ["源码更新失败，用现有版本继续", ret.stderr], "JumpByte")
      else onLog(ret.stdout.includes("Already up to date") ? "源码已是最新" : "源码已更新")
    }
    return this.src
  }

  /** 源码当前 commit，用于判断产物是否需要重编 */
  async srcRevision() {
    const ret = await Bot.exec(["git", "-C", this.src, "rev-parse", "HEAD"], { quiet: true })
    return ret.error ? "" : ret.stdout.trim()
  }

  /** 记录产物是哪个 commit 编出来的 */
  stampFile() {
    return path.join(this.work, ".build-stamp")
  }

  /**
   * 编译网关。
   *
   * `CGO_ENABLED=0` 出静态二进制（`goEnv` 里已设）：源码依赖 modernc.org/sqlite，
   * 那是纯 Go 实现的 sqlite，正因如此才不需要 C 编译器 —— 这也是网关能被「自动编译」的前提。
   *
   * @param {(msg: string) => void} onLog
   * @param {boolean} [force] 忽略 stamp 强制重编
   */
  async build(onLog = () => {}, force = false) {
    const rev = await this.srcRevision()
    const stamp = await fs.readFile(this.stampFile(), "utf8").catch(() => "")
    if (!force && rev && stamp.trim() === rev && (await Bot.fsStat(this.bin))) {
      onLog("网关已是最新编译产物，跳过编译")
      return this.bin
    }

    const go = await ensureGo({ srcDir: this.src, install: this.conf.install_go, onLog })
    await Bot.mkdir(this.work)
    onLog(`正在编译网关（首次要拉 Go 模块依赖，约 1-3 分钟）`)

    const ret = await Bot.exec(
      [go.exe, "build", "-ldflags=-s -w", "-o", this.bin, "./cmd/bot"],
      { cwd: this.src, env: goEnv(go, this.conf.goproxy), timeout: 1800000 },
    )
    if (ret.error)
      throw Bot.makeError(`网关编译失败：${ret.stderr || ret.stdout || ret.error.message}`, {
        cause: ret.error,
      })
    if (!(await Bot.fsStat(this.bin))) throw Bot.makeError(`编译没报错，但产物 ${this.bin} 不存在`)

    if (rev) await fs.writeFile(this.stampFile(), rev, "utf8")
    onLog(`编译完成：${this.bin}`)
    Bot.makeLog("mark", `网关编译完成 ${this.bin}`, "JumpByte")
    return this.bin
  }

  /**
   * 准备网关工作目录，必要时生成 `bot.json`。
   *
   * 网关的 `config.Dir` 是 `"."`（见其 internal/config/config.go），也就是**进程的工作目录**，
   * 所以 bot.json / cookie.json / qrcode.png / bot.db 都会落在我们给它的 cwd 里。
   *
   * bot.json 缺失时我们自己写而不是让网关生成：端口、`emit_self`、`send_channel` 这几项要跟
   * 适配器配置对齐，等网关用默认值生成完再改就得重启一次。token 用与网关 `randToken` 相同的
   * 24 字节随机 hex，适配器随后从文件读，不经过任何人的手。
   */
  async prepareWork() {
    await Bot.mkdir(this.work)
    const file = path.join(this.work, "bot.json")
    if (await Bot.fsStat(file)) return file

    const { randomBytes } = await import("node:crypto")
    const conf = {
      host: "127.0.0.1",
      port: Number(this.conf.port) || 9503,
      token: randomBytes(24).toString("hex"),
      queue_limit: 1000,
      emit_self: !!this.conf.emit_self,
      send_channel: this.conf.send_channel || "http",
    }
    await fs.writeFile(file, `${JSON.stringify(conf, undefined, 2)}\n`, "utf8")
    Bot.makeLog("mark", `已生成网关配置 ${file}（token 自动生成，无需手抄）`, "JumpByte")
    return file
  }

  /**
   * 判断一行是不是终端二维码的图形部分。
   *
   * 二维码渲染成半块/盲文点阵有四五十行，逐行进日志会把日志刷没。图形行降到 debug，
   * 真正需要用户看到的是「码已经出了」这件事 —— 由 qrcode.png 的私信推送负责。
   */
  isQRArt(line) {
    return /^[\s▀-▟⠀-⣿█▀▄▐▌]{8,}$/.test(line)
  }

  /**
   * 启动网关子进程。
   *
   * stdio 全走管道是这套托管的关键：
   *   - stdout/stderr → Yunzai 日志，顺带识别「在等扫码/在等短信」这类状态；
   *   - stdin 留着，`#jp验证码 123456` 就是往这里写一行 —— 网关的短信验证码只从 stdin 读，
   *     没有这条管道，托管起来的网关一旦要短信登录就彻底卡死。
   *
   * @param {(msg: string) => void} onLog
   */
  async start(onLog = () => {}) {
    if (this.proc) {
      onLog("网关已在运行")
      return this.proc
    }
    this.stopping = false
    await this.prepareWork()
    // 起新的之前先收掉上一轮漏活下来的：它占着端口，不收掉新进程必然 net.Listen 失败
    await this.killOrphan()

    if (this.stopping || this.proc) return this.proc
    const proc = spawn(this.bin, [], {
      cwd: this.work,
      env: { ...process.env, GOBOT_QR: "braille" },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    })
    this.proc = proc
    const onExit = () => {
      if (this.proc === proc && proc.pid && !proc.killed) proc.kill("SIGTERM")
    }
    process.once("exit", onExit)
    proc.once("close", () => process.off("exit", onExit))
    this.ready = false
    this.loginStage = undefined
    this.adopted = false

    // 监听器必须在任何 await 之前挂上。ChildProcess 的 "error"（产物被删、被杀毒软件隔离、
    // 没有执行权限时的 ENOENT/EACCES）在 spawn 后的下一个 tick 就发出来，而 EventEmitter
    // 的 "error" 没人接就会升级成 uncaughtException —— 那是**整个 Yunzai 崩掉**，不是网关
    // 起不来。中间只要夹一个 await（曾经是写 pid 文件那句），就正好赶不上。
    proc.on("error", err => {
      this.proc = undefined
      this.ready = false
      this.log(
        "error",
        err.code === "ENOENT"
          ? `网关产物不在 ${this.bin}，请用 #jp安装 重新编译`
          : `网关进程启动失败：${err.message}`,
      )
    })

    proc.on("exit", (code, signal) => {
      this.proc = undefined
      this.ready = false
      // spawn 没成功的话根本没有「退出」可言，那条路由上面的 "error" 处理器负责报。
      // Node 在 spawn 失败时也可能补一个 exit，且不保证它排在 error 之后，所以判据用
      // 「有没有 pid」而不是标志位。此时也绝不能排重启：产物不存在，重启一万次还是不存在。
      if (!proc.pid) return
      this.log("warn", `网关进程已退出（code=${code} signal=${signal}）`)
      if (this.stopping || !this.conf.restart) return
      // 退避重启：网关起不来（端口占用、cookie 坏了）时无脑重启会变成刷屏死循环
      this.fails++
      const wait = Math.min(5000 * this.fails, 60000)
      this.log("mark", `${wait / 1000}秒后自动重启网关（第${this.fails}次）`)
      this.timer = setTimeout(
        () => this.start().catch(err => this.log("error", `重启失败：${err.message}`)),
        wait,
      )
    })

    // 按行切，每个流一份独立缓冲（见 lineFeeder）
    for (const [stream, level] of [
      [proc.stdout, "info"],
      [proc.stderr, "warn"],
    ])
      stream.on("data", this.lineFeeder(level))

    // spawn 失败时 pid 是 undefined（产物不存在、被杀毒软件拿走时就是这样）。此时不能报
    // 「已启动」再让 up() 白等一分钟才超时 —— 直接抛，把具体原因摆在用户面前。
    // 上面挂的 "error" 处理器仍会异步补一条 ENOENT/EACCES 详情。
    if (!proc.pid) {
      this.proc = undefined
      throw Bot.makeError(`网关进程没能启动：产物 ${this.bin} 不可执行或不存在`)
    }
    // 记 pid：下一轮进程（尤其是 execve 式重启后的自己）只能靠这个文件认出这个孩子
    await fs.writeFile(this.pidFile(), String(proc.pid), "utf8").catch(() => {})

    onLog("网关进程已启动")
    Bot.makeLog("mark", `网关已启动 pid=${proc.pid} cwd=${this.work}`, "JumpByte")
    return proc
  }

  /**
   * 探一下端口上是否已经有活着的网关。
   *
   * 这个探测撑起两件事：
   *   1. 用户自己已经跑了一个网关 —— 直接复用，别再起第二个去抢端口。
   *   2. **上次的托管进程漏活了下来** —— 非 Windows 上 `Bot.restart()` 走 `process.execve`
   *      原地换进程映像，`process.on("exit")` 根本不会触发（见 lib/bot.js#restart），
   *      子进程就成了孤儿还占着 9503。此时新进程再 spawn 一个必然 `net.Listen` 失败。
   *      认下这个孤儿比杀掉重启更稳：它的 cookie 与连接都是好的。
   */
  async probeHealth(timeout = 3000) {
    try {
      const res = await fetch(await this.healthURL(), { signal: AbortSignal.timeout(timeout) })
      return res.ok
    } catch {
      return false
    }
  }

  /**
   * 盯着「认下的」外部网关，它死了就接管。
   *
   * 为什么非要轮询：`adopted` 的进程不是我们 spawn 的，**没有句柄也就没有 `exit` 事件**。
   * 等它自己崩了（cookie 失效、被 OOM killer 收走、抖音踢掉连接），runner 这边毫不知情 ——
   * `adopted` 仍是 true、`auto.restart` 永不触发，只有 api.js 的 WS 在那儿无穷重连。
   * 用户看到的就是「一直断开重连，重启 bot 又好了」（重启时 probeHealth 探不通，
   * 于是走完整路径重新 spawn）。
   *
   * 我们 spawn 的进程不需要这套：`exit` 事件比轮询快也比轮询准。
   *
   * 连续失败 3 次（通常约 6 秒）才动手：网关重启自己、抖音那侧抖动都会让单次探测失败，
   * 一次不通就接管等于把好端端的网关杀了重来。
   *
   * @param {number} [every] 轮询间隔（毫秒）
   */
  watchAdopted(every = 2000) {
    clearInterval(this.adoptTimer)
    let miss = 0
    let probing = false
    const timer = this.adoptTimer = setInterval(async () => {
      // 只在「认下的且没有自己的子进程」这个状态下才管事
      if (probing || !this.adopted || this.proc || this.stopping) return
      probing = true
      const healthy = await this.probeHealth(1500)
      probing = false
      if (timer !== this.adoptTimer || !this.adopted || this.proc || this.stopping) return
      if (healthy) {
        miss = 0
        return
      }
      if (++miss < 3) {
        this.log("debug", `认下的网关探测失败（${miss}/3）`)
        return
      }

      clearInterval(timer)
      this.adoptTimer = undefined
      this.adopted = false
      this.ready = false
      this.log("warn", "认下的外部网关已经没了，改由本插件接管并重新启动")
      if (!this.conf.restart) {
        this.log("warn", "auto.restart 为 false，不自动重启；需要时发 #jp启动")
        return
      }
      // start() 里会先 killOrphan 收掉可能还残留的 pid，再 spawn 自己的
      try {
        await this.start(msg => this.log("mark", msg))
      } catch (err) {
        this.log("error", `接管网关失败：${err.message}`)
      }
    }, every)
    // unref：这个定时器不该拦着 Node 退出
    this.adoptTimer.unref?.()
    return this.adoptTimer
  }

  /** pid 文件：孤儿进程只剩 pid 可认，`#jp停止` 靠它把上一轮的残留收掉 */
  pidFile() {
    return path.join(this.work, "runner.pid")
  }

  /**
   * 往网关 stdin 写一行（`#jp验证码` 用）。
   *
   * 网关的 `PromptSmsCode` 用 `bufio.Reader.ReadString('\n')` 读，所以必须带换行才会被读到。
   */
  write(line) {
    if (!this.proc?.stdin?.writable) return false
    return this.proc.stdin.write(`${line}\n`)
  }

  /**
   * 停止网关。
   *
   * 先 SIGTERM：网关自己装了 SIGTERM 处理，会关掉网关 HTTP 服务、断开 WS 再退出，
   * 比直接杀干净。给 5 秒宽限，赖着不走再 SIGKILL。
   *
   * 也收掉 pid 文件里记的上一轮残留进程：`process.execve` 式重启不触发退出钩子，
   * 老网关会变成孤儿继续占端口。
   *
   * Windows 上 `kill("SIGTERM")` 实际是 TerminateProcess（没有真信号），所以那条优雅退出
   * 路径走不到 —— 这点无法绕开，好在网关的状态都在文件里，硬杀不会损坏什么。
   */
  async stop() {
    this.stopping = true
    clearTimeout(this.timer)
    // 停掉「认下的网关」轮询：否则它会在几十秒后判定「网关没了」，把刚被 #jp停止 的
    // 网关又拉起来一个
    clearInterval(this.adoptTimer)
    this.adoptTimer = undefined
    // 先收孤儿：`#jp停止` 时端口上那个可能是上一轮认下的（没有句柄，只能按 pid 杀）
    const killed = await this.killOrphan()
    const proc = this.proc
    if (!proc) {
      this.adopted = false
      this.ready = false
      return killed
    }
    proc.kill("SIGTERM")
    for (let i = 0; i < 10; i++) {
      if (!this.proc) {
        await Bot.rm(this.pidFile())
        return true
      }
      await Bot.sleep(500)
    }
    proc.kill("SIGKILL")
    await Bot.rm(this.pidFile())
    return true
  }

  // 旧版 execve 重启会继承 PID，普通重启后旧网关则由 init 收养。
  async isOrphan(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid || pid === this.proc?.pid) return false
    try {
      process.kill(pid, 0)
      if (process.platform !== "linux") return true
      const [exe, cwd, work, status] = await Promise.all([
        fs.readlink(`/proc/${pid}/exe`),
        fs.readlink(`/proc/${pid}/cwd`),
        fs.realpath(this.work),
        fs.readFile(`/proc/${pid}/status`, "utf8"),
      ])
      const parent = Number(status.match(/^PPid:\s+(\d+)/m)?.[1])
      return (parent === 1 || parent === process.pid) && cwd === work &&
        exe.replace(/ \(deleted\)$/, "") === path.join(work, BIN)
    } catch {
      return false
    }
  }

  async killOrphan() {
    const pid = Number(await fs.readFile(this.pidFile(), "utf8").catch(() => 0))
    if (!(await this.isOrphan(pid))) return false
    Bot.makeLog("mark", `发现上一轮残留的网关进程 pid=${pid}，正在结束`, "JumpByte")
    try {
      process.kill(pid, "SIGTERM")
      for (let i = 0; i < 20 && await this.isOrphan(pid); i++) await Bot.sleep(100)
      if (await this.isOrphan(pid)) process.kill(pid, "SIGKILL")
    } catch (err) {
      if (err.code !== "ESRCH") {
        Bot.makeLog("warn", [`结束残留进程 ${pid} 失败`, err.message], "JumpByte")
        return false
      }
    }
    await Bot.rm(this.pidFile())
    return true
  }

  /**
   * 重启时先回收已确认的旧子进程，避免接入即将因日志管道关闭而退出的网关。
   * 其他健康的外部网关仍可直接接入。
   *
   * 最后那个「等」很重要：编译完立刻返回的话，适配器马上去 `/health` 会连不上 —— 网关要先
   * 探测 cookie、连 IM，才轮到启动 HTTP 服务。等的是端口而不是固定睡几秒，
   * 因为首次登录可能要用户扫码，那是分钟级的。
   *
   * @param {object} [opts]
   * @param {(msg: string) => void} [opts.onLog]
   * @param {boolean} [opts.update] 顺手 git pull
   * @param {boolean} [opts.rebuild] 强制重编
   * @param {number} [opts.wait] 等待网关就绪的秒数
   */
  async up({ onLog = () => {}, update = false, rebuild = false, wait = 60 } = {}) {
    if (!this.proc && process.platform === "linux") await this.killOrphan()
    if (!this.proc && !update && !rebuild && (await this.probeHealth())) {
      this.adopted = true
      this.ready = true
      onLog(`端口上已有运行中的网关，直接接入（${await this.healthURL()}）`)
      // 认下的进程没有 exit 事件，只能靠轮询发现它死掉，否则它崩了没人重启，
      // 表现为「WS 一直重连、重启 Yunzai 才好」（见 watchAdopted）
      this.watchAdopted()
      return true
    }

    await this.ensureSource(onLog, update)
    await this.build(onLog, rebuild)
    await this.start(onLog)
    this.fails = 0

    const url = await this.healthURL()
    for (let i = 0; i < wait * 2; i++) {
      if (!this.proc) throw Bot.makeError("网关进程已退出，见上方网关日志")
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(3000) })
        if (res.ok) {
          onLog("网关已就绪")
          return true
        }
      } catch {
        // 还没起来，继续等
      }
      // 首次登录要人工扫码，这里只提示不放弃
      if (i === 20 && this.loginStage === "qrcode")
        onLog("网关正在等待扫码登录，二维码已存到工作目录，稍后会私信推送")
      if (i === 20 && this.loginStage === "sms")
        onLog("网关正在等待短信验证码，请用 #jp验证码 <6位数字> 送入")
      await Bot.sleep(500)
    }
    throw Bot.makeError(`等待网关就绪超时（${wait}秒），见 #jp日志`)
  }

  /** 从工作目录的 bot.json 推出 health 地址（端口可能被用户改过） */
  async healthURL() {
    let port = Number(this.conf.port) || 9503
    try {
      const json = JSON.parse(await fs.readFile(path.join(this.work, "bot.json"), "utf8"))
      if (Number(json.port)) port = Number(json.port)
    } catch {
      // 读不到就用配置里的端口
    }
    return `http://127.0.0.1:${port}/health`
  }

  /** 运行状态摘要，`#jp状态` 用 */
  info() {
    return {
      running: !!this.proc || this.adopted,
      // 认下的网关不是我们 spawn 的，句柄拿不到，只能报 pid 文件里记的那个
      pid: this.proc?.pid,
      managed: !!this.proc,
      adopted: this.adopted,
      ready: this.ready,
      login_stage: this.loginStage,
      src: this.src,
      work: this.work,
      bin: this.bin,
    }
  }
}

