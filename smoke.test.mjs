/**
 * 冒烟测试：不启动 Yunzai、不联网、不下载，只验证纯逻辑分支
 *
 * 跑法：node plugins/jumpbyte-plugin/smoke.test.mjs
 *
 * 这些模块的重头戏（下载 Go、编译网关、spawn 子进程）都有外部依赖，没法在单元测试里跑。
 * 但它们中间夹着一层纯函数——版本比较、平台标识、二维码行识别、health 地址推导、
 * pid 文件路径——这些出错时表现为「莫名其妙不工作」而不是报错，正是需要测的部分。
 *
 * 依赖 `global.Bot` 的几个方法（exec / fsStat / makeLog…）在这里打一层最小假桩：
 * 被测的纯逻辑不碰它们，但模块顶层导入时会引用到。
 */
import assert from "node:assert/strict"
import path from "node:path"

// ---- 最小 Bot 假桩：只填被测路径会碰到的方法 ----
globalThis.Bot = {
  makeLog: () => {},
  makeError: (msg, opts) => Object.assign(new Error(msg), opts),
  fsStat: async () => false,
  mkdir: async () => true,
  rm: async () => true,
  sleep: ms => new Promise(r => setTimeout(r, ms)),
  exec: async () => ({ error: new Error("stub"), stdout: "", stderr: "" }),
  // 发图路径要用到：Buffer 取字节、fileToUrl 换降级链接。
  // 真的 fileToUrl 返回的是 URL 对象（lib/bot.js#fileToUrl 末尾 `new URL(...)`），
  // 桩要照着来 —— 降级逻辑要读 `.hostname` 判是不是公网地址
  Buffer: async file => (Buffer.isBuffer(file) ? file : Buffer.from(String(file))),
  fileToUrl: async () => new URL("http://127.0.0.1:2536/File/stub.png"),
  String: v => (typeof v === "string" ? v : JSON.stringify(v)),
}
globalThis.logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  trace: () => {},
  yellow: s => s,
  green: s => s,
  red: s => s,
  cyan: s => s,
  blue: s => s,
  magenta: s => s,
}

const tests = []
const test = (name, fn) => tests.push([name, fn])

// ---------------- toolchain.js ----------------
const tc = await import("./Model/toolchain.js")

test("parseVersion 认得 go 前缀与两段/三段版本", () => {
  assert.deepEqual(tc.parseVersion("go1.25.9"), [1, 25, 9])
  assert.deepEqual(tc.parseVersion("go1.25"), [1, 25, 0])
  assert.deepEqual(tc.parseVersion("1.24.0"), [1, 24, 0])
  assert.equal(tc.parseVersion("nonsense"), undefined)
  assert.equal(tc.parseVersion(""), undefined)
})

test("versionGte 逐位比较，不是字符串比较", () => {
  assert.equal(tc.versionGte("go1.25.9", "1.25.0"), true)
  assert.equal(tc.versionGte("go1.25.0", "1.25.0"), true)
  assert.equal(tc.versionGte("go1.24.9", "1.25.0"), false)
  // 字符串比较会认为 "1.9" > "1.10"，这里必须是 false
  assert.equal(tc.versionGte("go1.9.0", "1.10.0"), false)
  assert.equal(tc.versionGte("go1.100.0", "1.99.0"), true)
  // 版本号解析不出来时不能瞎猜「够用」
  assert.equal(tc.versionGte("garbage", "1.25.0"), false)
})

test("platformKey 落在 Go 官方发布命名上", () => {
  const key = tc.platformKey()
  assert.ok(
    key === undefined || /^(windows|linux|darwin)-(amd64|arm64)$/.test(key),
    `platformKey 返回了非法值 ${key}`,
  )
})

test("FALLBACK 每个平台都有 64 位 hex 校验和", async () => {
  // 兜底版本必须版本号与校验和成对：只有版本号没校验和等于放弃完整性校验
  const src = await import("node:fs/promises").then(fs =>
    fs.readFile(new URL("./Model/toolchain.js", import.meta.url), "utf8"),
  )
  const hashes = src.match(/"[0-9a-f]{64}"/g) || []
  assert.equal(hashes.length, 6, `期望 6 个平台的校验和，实得 ${hashes.length}`)
})

test("goEnv 不污染系统、把缓存指到数据目录", () => {
  const env = tc.goEnv({ exe: "go", portable: false }, "https://example.invalid")
  assert.equal(env.CGO_ENABLED, "0", "必须关 cgo，否则 Windows 上编不出来")
  assert.equal(env.GOPROXY, "https://example.invalid")
  assert.ok(env.GOMODCACHE.includes("jumpbyte"), "模块缓存要落在插件数据目录")
  assert.ok(env.GOCACHE.includes("jumpbyte"))
  // 系统 go 不该被塞 GOROOT：那会覆盖它自己的正确值
  assert.equal(env.GOROOT, undefined)

  const portable = tc.goEnv({ exe: "x", portable: true })
  assert.ok(portable.GOROOT?.endsWith(path.join("data", "jumpbyte", "go")))
  assert.ok(portable.PATH.startsWith(path.resolve(tc.GO_DIR, "bin")), "便携版 bin 要排在 PATH 最前")
})

test("readGoRequirement 读不到就返回 undefined 而不是编一个默认值", async () => {
  assert.equal(await tc.readGoRequirement("./不存在的目录"), undefined)
})

// ---------------- runner.js ----------------
const { default: GatewayRunner, DEFAULT_SRC, DEFAULT_WORK } = await import("./Model/runner.js")

test("默认目录都在 data/jumpbyte 下（被 data/.gitignore 忽略）", () => {
  assert.ok(DEFAULT_SRC.includes(path.join("data", "jumpbyte")))
  assert.ok(DEFAULT_WORK.includes(path.join("data", "jumpbyte")))
})

test("构造时路径与产物名按平台解析", () => {
  const r = new GatewayRunner({})
  assert.equal(r.src, path.resolve(DEFAULT_SRC))
  assert.equal(r.work, path.resolve(DEFAULT_WORK))
  assert.ok(r.bin.endsWith(process.platform === "win32" ? "jumpbyte-bot.exe" : "jumpbyte-bot"))
  assert.equal(r.pidFile(), path.join(r.work, "runner.pid"))
  assert.equal(r.stampFile(), path.join(r.work, ".build-stamp"))
  // 自定义目录要被采纳
  const r2 = new GatewayRunner({ src_dir: "tmp/s", work_dir: "tmp/w" })
  assert.equal(r2.src, path.resolve("tmp/s"))
  assert.equal(r2.work, path.resolve("tmp/w"))
})

test("isQRArt 只吃二维码图形行，不吃正常日志", () => {
  const r = new GatewayRunner({})
  assert.equal(r.isQRArt("█▀▀▀▀▀█ ▄▄▄ █▀▀▀▀▀█"), true)
  assert.equal(r.isQRArt("⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿"), true)
  assert.equal(r.isQRArt("[gateway] 已启动 127.0.0.1:9503"), false)
  assert.equal(r.isQRArt("请用 App 扫码登录"), false)
  assert.equal(r.isQRArt(""), false)
})

test("日志信号识别出登录阶段与就绪", () => {
  const r = new GatewayRunner({})
  const seen = []
  r.onSignal = kind => seen.push(kind)

  r.log("info", "请用 App 扫码登录")
  assert.equal(r.loginStage, "qrcode")

  r.log("info", "短信验证码已发往 138****0000")
  assert.equal(r.loginStage, "sms")

  r.log("info", "已扫码：张三")
  assert.equal(r.loginStage, "scanned")

  r.log("info", "[gateway] 已启动 127.0.0.1:9503")
  assert.equal(r.ready, true)

  r.log("warn", "cookie 已失效，重新登录")
  assert.equal(r.ready, false, "cookie 失效后不能还报就绪")

  assert.deepEqual(seen, ["qrcode", "sms", "scanned", "ready", "invalid"])
  // 普通日志不该触发任何信号
  const before = seen.length
  r.log("info", "收到一条消息")
  assert.equal(seen.length, before)
})

test("短信信号只取号码，不把提示语一起吃进去", () => {
  const r = new GatewayRunner({})
  let phone
  r.onSignal = (kind, m) => {
    if (kind === "sms") phone = m[1]
  }
  // 网关实际打的是「短信验证码已发往 138****0000，请输入：」——号码后面紧跟中文逗号，
  // 用 \S+ 会把后半句当成号码推给主人
  r.log("info", "短信验证码已发往 138****0000，请输入：")
  assert.equal(phone, "138****0000")

  // 「已扫码：张三，请在手机上点确认」同理
  let name
  r.onSignal = (kind, m) => {
    if (kind === "scanned") name = m[1]
  }
  r.log("info", "已扫码：张三，请在手机上点确认")
  assert.equal(name, "张三")
})

test("lineFeeder 攒半行、切多行、不漏尾巴", () => {
  const r = new GatewayRunner({})
  const seen = []
  r.log = (level, line) => seen.push(line)
  const feed = r.lineFeeder("info")

  // 一个 chunk 截在半行中间：前半不能出账
  feed("[bot] 启动中\n[gateway] 已启")
  assert.deepEqual(seen, ["[bot] 启动中"])
  // 后半到达后拼成整行
  feed("动 127.0.0.1:9503\n")
  assert.deepEqual(seen, ["[bot] 启动中", "[gateway] 已启动 127.0.0.1:9503"])
  // 空行不出账
  feed("\n\n")
  assert.equal(seen.length, 2)
})

test("lineFeeder 当场认下不带换行的验证码提示，且不重复记", () => {
  const r = new GatewayRunner({})
  const seen = []
  r.log = (level, line) => seen.push(line)
  const feed = r.lineFeeder("info")

  // 网关用 fmt.Print 打这句、光标停在冒号后等人输入，换行要等用户送完验证码才来。
  // 卡着不出账的话，「快去输验证码」的提醒要等用户先输入才发得出去。
  feed("短信验证码已发往 138****0000，请输入：")
  assert.deepEqual(seen, ["短信验证码已发往 138****0000，请输入："])

  // 用户送入验证码后网关继续输出：那个迟来的换行不能让同一句再记一遍
  feed("\n[bot] 登录成功\n")
  assert.deepEqual(seen, ["短信验证码已发往 138****0000，请输入：", "[bot] 登录成功"])
})

test("lineFeeder 不把恰好断在冒号后的普通行当成整行", () => {
  const r = new GatewayRunner({})
  const seen = []
  r.log = (level, line) => seen.push(line)
  const feed = r.lineFeeder("info")

  // 只有验证码提示才「永远等不到换行」，其余输出都是 fmt.Println。
  // 全都按冒号收尾提前出账会把一行切成两行。
  feed("二维码已存本地: ")
  assert.deepEqual(seen, [])
  feed("D:\\data\\qrcode.png（扫图也行）\n")
  assert.deepEqual(seen, ["二维码已存本地: D:\\data\\qrcode.png（扫图也行）"])
})

test("二维码点阵不进环形缓冲，#jp日志 不会被图形刷没", () => {
  const r = new GatewayRunner({})
  r.log("info", "请用 App 扫码登录")
  for (let i = 0; i < 30; i++) r.log("debug", "█▀▀▀▀▀█ ▄▄▄ █▀▀▀▀▀█")
  r.log("info", "二维码已存本地: /tmp/qrcode.png")
  assert.equal(r.logs.length, 2, "缓冲里应只剩两条真消息")
  assert.ok(r.logs.every(l => !r.isQRArt(l.split(" ").slice(1).join(" "))))
})

test("日志环形缓冲截在 200 行，#jp日志 不会无限吃内存", () => {
  const r = new GatewayRunner({})
  for (let i = 0; i < 500; i++) r.log("info", `line ${i}`)
  assert.equal(r.logs.length, 200)
  assert.ok(r.logs.at(-1).includes("line 499"))
  assert.ok(r.logs[0].includes("line 300"))
})

test("产物不存在时 start 报错退场，不打崩进程、不留 pid 文件", async () => {
  const os = await import("node:os")
  const fsp = await import("node:fs/promises")
  const work = await fsp.mkdtemp(path.join(os.tmpdir(), "jp-smoke-"))
  const stubMkdir = Bot.mkdir
  Bot.mkdir = async d => {
    await fsp.mkdir(d, { recursive: true })
    return true
  }
  try {
    // 产物没编出来（或被杀毒软件拿走）时 spawn 会**异步**发一个 "error"。EventEmitter 的
    // "error" 没人接就升级成 uncaughtException —— 那是整个 Yunzai 崩掉。所以这里既要拿到
    // 异常，也要在事件派发完之后确认这个测试进程还活着。
    const r = new GatewayRunner({ work_dir: work, restart: true })
    await assert.rejects(() => r.start(), /不可执行或不存在/)
    assert.equal(r.proc, undefined)
    await new Promise(res => setTimeout(res, 300))
    assert.equal(r.proc, undefined, "spawn 失败后不该留着句柄")
    const hasPid = await fsp.stat(r.pidFile()).then(
      () => true,
      () => false,
    )
    assert.equal(hasPid, false, "没有 pid 就不该写 pid 文件，否则下次 killOrphan 白读一遍")
  } finally {
    Bot.mkdir = stubMkdir
    await fsp.rm(work, { recursive: true, force: true })
  }
})

test("healthURL 以 bot.json 的端口为准，读不到回落配置", async () => {
  const r = new GatewayRunner({ port: 9999, work_dir: "./不存在的目录" })
  assert.equal(await r.healthURL(), "http://127.0.0.1:9999/health")
})

test("write 在没有子进程时安全返回 false 而不是抛异常", () => {
  const r = new GatewayRunner({})
  assert.equal(r.write("123456"), false)
})

test("info 区分「我们起的」与「认下的」", () => {
  const r = new GatewayRunner({})
  let info = r.info()
  assert.equal(info.running, false)
  assert.equal(info.managed, false)
  assert.equal(info.adopted, false)

  r.adopted = true
  info = r.info()
  assert.equal(info.running, true, "认下的外部网关也算在跑")
  assert.equal(info.managed, false, "但它不是我们管的，停不了")
})

test("killOrphan 读不到 pid 文件时不误杀任何东西", async () => {
  const r = new GatewayRunner({ work_dir: "./不存在的目录" })
  assert.equal(await r.killOrphan(), false)
})

test("无效 PID、自身和当前子进程不能作为孤儿回收", async () => {
  const r = new GatewayRunner()
  r.proc = { pid: 222 }
  for (const pid of [-1, 0, 1, 1.5, NaN, process.pid, 222]) assert.equal(await r.isOrphan(pid), false)
  if (process.platform === "linux") assert.equal(await r.isOrphan(process.ppid), false)
})

test("停止期间完成的旧健康探测不能重新启动网关", async () => {
  const r = new GatewayRunner({ restart: true })
  r.adopted = true
  let calls = 0
  let started = 0
  let finish
  r.probeHealth = async () => ++calls < 3 ? false : new Promise(resolve => { finish = resolve })
  r.start = async () => { started++ }
  r.killOrphan = async () => false
  r.watchAdopted(10)
  await new Promise(resolve => setTimeout(resolve, 120))
  await r.stop()
  assert.equal(calls, 3)
  finish(false)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(started, 0)
})

test("watchAdopted 连续探测失败才接管，一次抖动不动手", async () => {
  const r = new GatewayRunner({ work_dir: "./不存在的目录", restart: true })
  r.adopted = true
  let probes = 0
  let started = 0
  // 全程探不通：认下的网关死了
  r.probeHealth = async () => {
    probes++
    return false
  }
  r.start = async () => {
    started++
  }
  // 20ms 一轮，跑够 5 轮
  const timer = r.watchAdopted(20)
  try {
    await new Promise(res => setTimeout(res, 160))
    // 3 次失败才接管：网关自己重启、抖音抖动都会让单次探测失败，一次不通就杀等于帮倒忙
    assert.ok(probes >= 3, `探测次数应 ≥3，实得 ${probes}`)
    assert.equal(started, 1, "只该接管一次")
    assert.equal(r.adopted, false, "接管后不该还标着 adopted")
  } finally {
    clearInterval(timer)
  }
})

test("watchAdopted 探得通就一直不动，也不碰自己 spawn 的进程", async () => {
  const r = new GatewayRunner({ work_dir: "./不存在的目录", restart: true })
  r.adopted = true
  let started = 0
  r.probeHealth = async () => true
  r.start = async () => {
    started++
  }
  const timer = r.watchAdopted(20)
  try {
    await new Promise(res => setTimeout(res, 120))
    assert.equal(started, 0, "网关活着就不该接管")
    assert.equal(r.adopted, true)

    // 有自己的子进程时这套轮询要完全让路：那条路上 exit 事件比轮询快也更准
    r.proc = { pid: 1 }
    r.probeHealth = async () => false
    await new Promise(res => setTimeout(res, 120))
    assert.equal(started, 0, "有 proc 时不该接管")
  } finally {
    clearInterval(timer)
  }
})

test("stop 会停掉 watchAdopted，否则刚停的网关会被拉起来", async () => {
  const r = new GatewayRunner({ work_dir: "./不存在的目录", restart: true })
  r.adopted = true
  let started = 0
  r.probeHealth = async () => false
  r.start = async () => {
    started++
  }
  r.killOrphan = async () => false
  r.watchAdopted(20)
  await r.stop()
  await new Promise(res => setTimeout(res, 120))
  assert.equal(started, 0, "#jp停止 之后不该再自动拉起")
  assert.equal(r.adoptTimer, undefined)
})

test("WS 重连退避：翻倍且封顶 60 秒", async () => {
  const { default: GatewayClient } = await import("./Model/api.js")
  const c = new GatewayClient({ url: "http://127.0.0.1:1" })
  // config.reconnect 默认 5 秒
  const seen = []
  for (let i = 1; i <= 8; i++) {
    c.fails = i
    seen.push(c.backoff / 1000)
  }
  assert.deepEqual(seen, [5, 10, 20, 40, 60, 60, 60, 60], "应 5→10→20→40 后封顶 60")
  // 网关整个没了时固定 5 秒会往日志里刷 12 组/分钟，真正有用的那行被埋掉
  c.fails = 0
  assert.equal(c.backoff, 5000, "首次断线仍用最短间隔")
  c.managed = true
  for (const [fails, expected] of [[0, 1000], [1, 1000], [2, 2000], [30, 3000]]) {
    c.fails = fails
    assert.equal(c.backoff, expected)
  }
})

// ---------------- gateway.js（登录提醒的收件人） ----------------
const gw = await import("./Model/gateway.js")

test("pickOperator 只认仍是该 Bot 主人的记录，notify_master 优先", () => {
  const masters = { 10000: ["20000"], 30000: ["40000"], stdin: ["stdin"] }
  const op = { self_id: "10000", user_id: "20000" }

  assert.deepEqual(gw.pickOperator(op, masters), op)
  // 没记录（Yunzai 刚起来还没人下过指令）时回落广播
  assert.equal(gw.pickOperator(undefined, masters), undefined)
  // 用户改了 config/other.yaml，这人已经不是主人了
  assert.equal(gw.pickOperator(op, { 10000: ["30000"] }), undefined)
  // 那个 Bot 整个从 master 映射里消失
  assert.equal(gw.pickOperator(op, {}), undefined)

  // 配了 notify_master 就不再猜，压过内存里的记录
  assert.deepEqual(gw.pickOperator(op, masters, "30000:40000"), {
    self_id: "30000",
    user_id: "40000",
  })
  // uid 里带冒号（QQBot 的 openid）只切第一个冒号
  assert.deepEqual(gw.pickOperator(undefined, { 10000: ["30000:ABC"] }, "10000:30000:ABC"), {
    self_id: "10000",
    user_id: "30000:ABC",
  })
  // 配错了（不在主人列表 / 没写冒号）退回自动定向，不能把提醒发给不存在的人
  assert.deepEqual(gw.pickOperator(op, masters, "10000:99999"), op)
  assert.deepEqual(gw.pickOperator(op, masters, "20000"), op)
})

test("rememberOperator 只认私聊里的、该 Bot 自己的主人", () => {
  // accept/reply 钩子跑在框架权限判定**之前**（loader.js#273 早于 #299 的 filtPermission），
  // 所以普通用户发一句 #jp状态 也会走到这里 —— 记下他就等于把「去扫码」发给了陌生人。
  const masters = { 10000: ["20000"] }
  const ok = { self_id: "10000", user_id: "20000", isGroup: false }

  assert.ok(gw.rememberOperator(ok, masters), "私聊里的主人要记下")
  assert.equal(gw.rememberOperator({ ...ok, isGroup: true }, masters), false, "群聊不记")
  assert.equal(gw.rememberOperator({ ...ok, user_id: "99999" }, masters), false, "非主人不记")
  assert.equal(gw.rememberOperator({ ...ok, self_id: "20000" }, masters), false, "别的 Bot 不记")
  // 缺字段的事件不能把它打崩：accept 钩子跑在每条消息上
  assert.equal(gw.rememberOperator(undefined, masters), false)
  assert.equal(gw.rememberOperator({}, masters), false)
})

// ---------------- adapter.js（发图降级与会话同步守卫） ----------------
const { default: JumpByteAdapter } = await import("./Model/adapter.js")
const { config } = await import("./Model/config.js")

/** 最小目标上下文：只有 makeMsg / makeImage 会读到的字段 */
const fakeData = action => ({ self_id: "1", conv_id: "0:1:1:2", bot: { gateway: { action } } })

/** 网关 upload_image 失败的真实错法：CommitUploadInner 不给加密信息，HTTP 层是 500 */
const uploadBoom = async name => {
  if (name !== "upload_image") throw new Error(`不该调到 ${name}`)
  throw Bot.makeError("upload_image: CommitUpload 失败: 无加密信息", { code: 500 })
}

test("图片上传成功照旧走 send_image", async () => {
  const a = new JumpByteAdapter()
  const actions = await a.makeMsg(
    fakeData(async (name, p) => {
      assert.equal(name, "upload_image")
      assert.equal(p.data, Buffer.from("png").toString("base64"), "要传裸 base64")
      return { oid: "o", skey: "s" }
    }),
    [{ type: "image", file: Buffer.from("png") }],
  )
  assert.equal(actions.length, 1)
  assert.equal(actions[0].action, "send_image")
  assert.deepEqual(actions[0].params.image, { oid: "o", skey: "s" })
})

test("上传失败降级成直链，并与相邻文字并成一条", async () => {
  const a = new JumpByteAdapter()
  const old = config.image_fallback
  try {
    config.image_fallback = "link"
    // 「图 + 一句话」本来是两条（抖音一条只能一种内容）；图变成链接后应合成单条 send_text
    const actions = await a.makeMsg(fakeData(uploadBoom), [
      { type: "image", file: Buffer.from("png") },
      "看这个",
    ])
    assert.equal(actions.length, 1, "降级后不该再有独立的发图动作")
    assert.equal(actions[0].action, "send_text")
    assert.match(actions[0].params.text, /^\[图片\]http:\/\/[^\n]+\n看这个$/)
  } finally {
    config.image_fallback = old
  }
})

test("image_fallback 为 emoji 时改按 URL 发，为 off 时把原错抛出去", async () => {
  const a = new JumpByteAdapter()
  const old = config.image_fallback
  try {
    config.image_fallback = "emoji"
    const actions = await a.makeMsg(fakeData(uploadBoom), [
      { type: "image", file: Buffer.from("png"), summary: "[帮助]" },
    ])
    assert.equal(actions[0].action, "send_emoji")
    assert.match(actions[0].params.url, /^http:\/\//)
    assert.equal(actions[0].params.display_name, "[帮助]")

    // off 档要保留原始错误：想让失败暴露在日志里的人不该收到一条链接
    config.image_fallback = "off"
    await assert.rejects(
      () => a.makeMsg(fakeData(uploadBoom), [{ type: "image", file: Buffer.from("png") }]),
      /无加密信息/,
    )
  } finally {
    config.image_fallback = old
  }
})

test("image_fallback 为 auto 时按链接是否公网选降级方式", async () => {
  const a = new JumpByteAdapter()
  const old = config.image_fallback
  const stub = Bot.fileToUrl
  try {
    config.image_fallback = "auto"

    // 默认的 http://localhost:2536 在用户手机上打不开，只能发链接文本让他自己复制
    Bot.fileToUrl = async () => new URL("http://localhost:2536/File/x.png")
    let actions = await a.makeMsg(fakeData(uploadBoom), [
      { type: "image", file: Buffer.from("png") },
    ])
    assert.equal(actions[0].action, "send_text", "内网地址要退回发链接")

    // 换成公网地址就该改用 send_emoji —— 表情图不加密，客户端按 URL 直取，用户看到真图
    Bot.fileToUrl = async () => new URL("http://203.0.113.7:2536/File/x.png")
    actions = await a.makeMsg(fakeData(uploadBoom), [{ type: "image", file: Buffer.from("png") }])
    assert.equal(actions[0].action, "send_emoji", "公网地址要用表情方式发真图")
  } finally {
    config.image_fallback = old
    Bot.fileToUrl = stub
  }
})

test("isPublicHost 只放过真正够得着的地址", async () => {
  const { isPublicHost } = await import("./Model/media.js")
  // 判错的代价不对称：误判成公网 → 用户收到一张永远转圈的图，还不如一行链接
  for (const i of ["localhost", "127.0.0.1", "0.0.0.0", "::1", "nas.local"])
    assert.equal(isPublicHost(i), false, `${i} 不该算公网`)
  for (const i of ["10.0.0.5", "192.168.1.10", "172.16.0.1", "172.31.255.1", "169.254.1.1"])
    assert.equal(isPublicHost(i), false, `${i} 是私网/链路本地`)
  // 运营商级 NAT（100.64/10）与 IPv6 私有段
  assert.equal(isPublicHost("100.64.0.1"), false)
  assert.equal(isPublicHost("fd12::1"), false)
  assert.equal(isPublicHost("fe80::1"), false)
  // 172.32 已出私网段，别顺手连它一起挡掉
  assert.equal(isPublicHost("172.32.0.1"), true)
  for (const i of ["203.0.113.7", "bot.example.com", "2001:db8::1"])
    assert.equal(isPublicHost(i), true, `${i} 该算公网`)
})

// ---------------- 图床上传 ----------------
// 用真的 fetch 打不了外网，这里换一个桩：Node 内置 fetch 是全局函数，可以直接换掉
const withFetch = async (impl, fn) => {
  const real = globalThis.fetch
  globalThis.fetch = impl
  try {
    return await fn()
  } finally {
    globalThis.fetch = real
  }
}

/** 假响应，只实现 uploadToHost 用到的那三样 */
const fakeRes = (body, ok = true, status = 200) => ({
  ok,
  status,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
})

test("uploadToHost 传 multipart 并按 url_path 取地址", async () => {
  const { uploadToHost } = await import("./Model/media.js")
  const old = { ...config.image_host }
  try {
    Object.assign(config.image_host, {
      url: "http://h/api/upload",
      field: "file",
      url_path: "url",
      headers: { Authorization: "Bearer t" },
    })
    let seen
    const url = await withFetch(
      async (u, init) => {
        seen = { u, init }
        return fakeRes({ status: "success", url: "http://h/images/1.png" })
      },
      () => uploadToHost(Buffer.from([0xff, 0xd8, 0xff]), ""),
    )
    assert.equal(String(url), "http://h/images/1.png")
    assert.equal(seen.u, "http://h/api/upload")
    assert.equal(seen.init.method, "POST")
    assert.equal(seen.init.headers.Authorization, "Bearer t")
    // Content-Type 必须由 fetch 自己生成：手写的 boundary 与请求体不一致，服务端解不出文件
    assert.equal(seen.init.headers["Content-Type"], undefined)
    assert.ok(seen.init.body instanceof FormData, "要用 FormData 而不是手拼请求体")
    // 文件名扩展名按字节嗅探，jpeg 魔数应得 .jpg
    assert.match(seen.init.body.get("file").name, /\.jpg$/)
  } finally {
    Object.assign(config.image_host, old)
  }
})

test("uploadToHost 认得常见响应形状与相对路径，取不到就报错", async () => {
  const { uploadToHost } = await import("./Model/media.js")
  const old = { ...config.image_host }
  const buf = Buffer.from("png")
  try {
    // url_path 留空 → 依次试探 url / data.url / data.link / …
    Object.assign(config.image_host, { url: "http://h/api/upload", url_path: "" })
    let url = await withFetch(
      async () => fakeRes({ data: { url: "http://h/a.png" } }),
      () => uploadToHost(buf),
    )
    assert.equal(String(url), "http://h/a.png")

    // 只回相对路径的图床：按接口地址补全
    url = await withFetch(
      async () => fakeRes({ url: "/images/b.png" }),
      () => uploadToHost(buf),
    )
    assert.equal(String(url), "http://h/images/b.png")

    // 有的图床直接回一行 URL，不是 JSON
    url = await withFetch(
      async () => fakeRes("http://h/c.png"),
      () => uploadToHost(buf),
    )
    assert.equal(String(url), "http://h/c.png")

    // 取不到地址要报错，不能返回 undefined 让上层拿去当 URL 用
    await assert.rejects(
      () => withFetch(async () => fakeRes({ msg: "配额用尽" }), () => uploadToHost(buf)),
      /取不到图片地址/,
    )
    await assert.rejects(
      () => withFetch(async () => fakeRes("nope", false, 500), () => uploadToHost(buf)),
      /HTTP 500/,
    )
  } finally {
    Object.assign(config.image_host, old)
  }
})

test("配了图床就优先用它，图床挂了回落 fileToUrl", async () => {
  const a = new JumpByteAdapter()
  const oldHost = { ...config.image_host }
  const oldMode = config.image_fallback
  try {
    config.image_fallback = "auto"
    Object.assign(config.image_host, { url: "http://h/api/upload", url_path: "url" })

    // 图床给的是公网地址 → 直接走 send_emoji，不该碰 fileToUrl
    let actions = await withFetch(
      async () => fakeRes({ url: "http://203.0.113.9/images/x.png" }),
      () => a.makeMsg(fakeData(uploadBoom), [{ type: "image", file: Buffer.from("png") }]),
    )
    assert.equal(actions[0].action, "send_emoji")
    assert.equal(actions[0].params.url, "http://203.0.113.9/images/x.png")
    assert.equal(actions[0].log, "[图片→图床]")

    // 图床挂了不该把消息也丢掉：回落 fileToUrl（桩给的是 127.0.0.1，于是发链接）
    actions = await withFetch(
      async () => {
        throw new Error("ECONNREFUSED")
      },
      () => a.makeMsg(fakeData(uploadBoom), [{ type: "image", file: Buffer.from("png") }]),
    )
    assert.equal(actions[0].action, "send_text", "图床失败要回落，而不是整条消息报错")
  } finally {
    Object.assign(config.image_host, oldHost)
    config.image_fallback = oldMode
  }
})

test("reply_quote 默认关：引用回复降级成纯文本", async () => {
  const a = new JumpByteAdapter()
  const old = config.reply_quote
  try {
    // send_reply 网关返回成功但抖音客户端渲染成空白，而 reply(msg, true) 是 Yunzai 的惯例写法
    config.reply_quote = false
    a.cacheMsg("m1", { self_id: "1", conv_id: "0:1:1:2", user_id: "2", text: "在吗" })
    let actions = await a.makeMsg(fakeData(async () => ({})), [{ type: "reply", id: "m1" }, "收到"])
    assert.equal(actions[0].action, "send_text")
    assert.equal(actions[0].params.text, "收到")

    config.reply_quote = true
    actions = await a.makeMsg(fakeData(async () => ({})), [{ type: "reply", id: "m1" }, "收到"])
    assert.equal(actions[0].action, "send_reply", "开了就该真用 send_reply")
    assert.equal(actions[0].params.refmsg_uid, "2")
  } finally {
    config.reply_quote = old
  }
})

test("syncConversations 挡得住网关返回 null（Go 的 nil slice）", async () => {
  const a = new JumpByteAdapter()
  const self = "7100000000000000000"
  a.makeBot(self, { action: async () => ({ conversations: null, count: 0 }) })
  try {
    // `const { conversations = [] }` 的默认值只在属性为 undefined 时生效，null 会原样穿过去，
    // 随后 for...of 抛 not iterable —— 每次新号上线都报一次「同步会话失败」
    assert.equal(await a.syncConversations(self), 0)
    assert.equal(globalThis.Bot[self].fl.size, 0)
    assert.equal(globalThis.Bot[self].gl.size, 0)
  } finally {
    delete globalThis.Bot[self]
  }
})

test("syncConversations 跳过没有 conv_id 的残缺会话", async () => {
  const a = new JumpByteAdapter()
  const self = "7100000000000000001"
  const bot = a.makeBot(self, {
      action: async () => ({
        conversations: [
          { conv_id: "", conv_type: 1, members: [] }, // protobuf 解析没命中
          null, // 数组里混进空洞
          { conv_id: "0:1:1:2", conv_type: 1, members: [{ uid: "2", sec_uid: "s2" }] },
          { conv_id: "76812368", is_group: true, conv_type: 2, members: [{ uid: "2", role: 1 }] },
        ],
      }),
  })
  try {
    assert.equal(await a.syncConversations(self), 4, "返回的是网关给的条数")
    assert.deepEqual([...bot.fl.keys()], ["2"], "空 conv_id 不能进好友表")
    assert.deepEqual([...bot.gl.keys()], ["76812368"])
    assert.equal(bot.gml.get("76812368").get("2").is_owner, true)
  } finally {
    delete globalThis.Bot[self]
  }
})

// ---------------- selfupdate.js（凭证掩码） ----------------
const { maskCred, PLUGIN_DIR } = await import("./Model/selfupdate.js")

test("PLUGIN_DIR 是插件目录名，不是 Model", () => {
  // 它拿去喂框架的 getPlugin（按 plugins/<名字>/.git 找仓库），少跳一层就永远找不到。
  // 期望值从本测试文件的位置现推，这样改了目录名两边一起变，测试仍然有意义。
  const here = path.basename(path.dirname(new URL(import.meta.url).pathname))
  assert.equal(PLUGIN_DIR, here)
})

test("maskCred 掩掉 URL 里的凭证，不误伤别的 @", () => {
  // git 鉴权失败时会把完整 remote URL 打进报错，框架的 gitErr 原样回显给用户
  assert.equal(
    maskCred("fatal: unable to access 'https://tok123@gitee.com/fox-glaze/jumpbyte-plugin.git/'"),
    "fatal: unable to access 'https://gitee.com/fox-glaze/jumpbyte-plugin.git/'",
  )
  assert.equal(maskCred("http://user:pass@127.0.0.1:9503/api"), "http://127.0.0.1:9503/api")
  // ssh 形态没有 scheme://，不该被动；正文里的 @ 也不该被吃
  assert.equal(maskCred("git@github.com:foo/bar.git"), "git@github.com:foo/bar.git")
  assert.equal(maskCred("@某人 看 https://gitee.com/x"), "@某人 看 https://gitee.com/x")
})

test("maskCred 下钻合并转发，但不碰 Buffer 与 segment", () => {
  // 更新日志走 Bot.makeForwardArray，形状是 {type:"node", data:[{message}, …]}
  const fwd = {
    type: "node",
    data: [{ message: "更新日志，共1条" }, { message: "https://tok@gitee.com/fox-glaze/x" }],
  }
  assert.deepEqual(maskCred(fwd).data[1], { message: "https://gitee.com/fox-glaze/x" })

  // 图片段整个原样返回：改写它等于把二维码之类的东西弄坏
  const seg = { type: "image", file: Buffer.from("png") }
  assert.equal(maskCred(seg), seg)
  const buf = Buffer.from("abc")
  assert.equal(maskCred(buf), buf)
  assert.deepEqual(maskCred(["a", "https://t@h/x", seg]), ["a", "https://h/x", seg])
})

// ---------------- upload.js（图片直传） ----------------
const { encryptImage, crc32, canonicalQuery, rawURLEncode } = await import("./Model/upload.js")

test("encryptImage 产出的容器与网关的解密逻辑对得上", async () => {
  const crypto = await import("node:crypto")
  const plain = Buffer.from("这是一张假图的字节", "utf8")
  const { blob, skey } = encryptImage(plain)

  // 容器格式 = iv(12) ‖ 密文 ‖ tag(16)，见网关 internal/media/image.go#DecryptImage
  assert.equal(blob.length, 12 + plain.length + 16, "容器长度应为 iv12 + 密文 + tag16")
  assert.equal(skey.length, 64, "skey 必须是 32 字节的 64 位 hex —— 网关按这个长度校验")
  assert.match(skey, /^[0-9a-f]{64}$/)

  // 照网关那侧的步骤解一遍：解不开就等于发出去的图对方看不了
  const key = Buffer.from(skey, "hex")
  const dec = crypto.createDecipheriv("aes-256-gcm", key, blob.subarray(0, 12))
  dec.setAuthTag(blob.subarray(blob.length - 16))
  const back = Buffer.concat([dec.update(blob.subarray(12, blob.length - 16)), dec.final()])
  assert.ok(back.equals(plain), "解密应还原出原图字节")

  // 每次都要换密钥与 iv：复用会让两张图的密文可比对
  const again = encryptImage(plain)
  assert.notEqual(again.skey, skey)
  assert.ok(!again.blob.equals(blob))
})

test("SigV4 的编码与 canonical query 规则", () => {
  // AWS 要 RFC3986：只有 -_.~ 不转义，斜杠也要编码。错一个字符就签不过
  assert.equal(rawURLEncode("a-b_c.d~e"), "a-b_c.d~e")
  assert.equal(rawURLEncode("a/b c+d"), "a%2Fb%20c%2Bd")
  // 键要排序
  assert.equal(canonicalQuery({ b: "2", a: "1", C: "3" }), "C=3&a=1&b=2")
  // 已知向量：CRC32("123456789") = cbf43926
  assert.equal(crc32(Buffer.from("123456789")), "cbf43926")
  assert.equal(crc32(Buffer.alloc(0)), "00000000")
})

test("uploadDir 按「托管 → client.dir → gateway_dir」取，跨机为空", async () => {
  const a = new JumpByteAdapter()
  const old = config.gateway_dir
  try {
    config.gateway_dir = ""
    // 跨机部署：读不到 cookie.json，直传自然不可用
    assert.equal(a.uploadDir({ bot: { gateway: {} } }), "")
    // 手动同机：#jp目录 记下的那个
    assert.equal(a.uploadDir({ bot: { gateway: { dir: "/g/one" } } }), "/g/one")
    // 配置兜底
    config.gateway_dir = "/g/conf"
    assert.equal(a.uploadDir({ bot: { gateway: {} } }), "/g/conf")
    // 自动托管优先级最高
    a.runner = { work: "/g/auto" }
    assert.equal(a.uploadDir({ bot: { gateway: { dir: "/g/one" } } }), "/g/auto")
  } finally {
    config.gateway_dir = old
  }
})

test("自身、好友与群成员头像共用查询，旧网关使用会话头像", async () => {
  const a = new JumpByteAdapter()
  const calls = []
  const bot = a.makeBot("1", { action: async (name, p) => {
    assert.equal(name, "get_user_info")
    calls.push(p)
    if (p.uid === "3") throw Error("旧网关")
    return { uid: p.uid, avatar: "https://avatar/" + p.uid, nickname: "测试" }
  } })
  bot.gml.set("123", new Map([["2", { sec_uid: "MS4x" }]]))
  bot.fl.set("3", { sec_uid: "MS4y", avatar: "https://fallback" })
  assert.equal(await bot.getAvatarUrl(), "https://avatar/1")
  assert.equal(bot.avatar, "https://avatar/1")
  const member = bot.pickMember("123", "2")
  assert.deepEqual(await Promise.all([member.getAvatarUrl(), bot.pickUser("2").getAvatarUrl()]),
    ["https://avatar/2", "https://avatar/2"])
  assert.equal(calls.length, 2)
  assert.equal(calls[1].sec_uid, "MS4x")
  assert.equal(await bot.pickFriend("3").getAvatarUrl(), "https://fallback")
})

test("引用和 PB 按会话隔离，支持长 ID、重复文本和缓存外的原文", async () => {
  const a = new JumpByteAdapter()
  const bot = a.makeBot("1", {})
  let e
  Bot.em = (_, data) => { e = data }
  const send = (id, extra = {}) => a.makeMessage({}, {
    type: "message", id, conv_id: "123", self_uid: "1", sender_id: "2", text: "原文", ...extra,
  })
  const reference = { user_id: "2", text: "原文" }
  send("a", { server_msg_id: "9999999999999999999", proto: [{ f: 1 }], pb_base64: "CAE=" })
  send("b", { conv_id: "456" })
  send("c", { text: "#jp取", reference })
  const group = bot.pickGroup("123")
  assert.equal(e.source.seq, 1)
  assert.equal((await group.getMsg(e.reply_id)).pb_base64, "CAE=")
  assert.equal((await group.getChatHistory(1, 1))[0].proto[0].f, 1)
  assert.equal(await bot.pickGroup("456").getMsg("a"), undefined)
  send("d")
  send("e", { text: "#jp取", reference })
  assert.equal((await group.getMsg(e.reply_id)).embedded, true)
  assert.equal((await e.getReply()).proto, undefined)
  send("f", { text: "#jp取", reference: { ...reference, message_id: "9999999999999999999" } })
  assert.equal(e.source.message_id, "a")
  send("g", { conv_id: "0:1:1:2", text: "#jp引用", reference })
  assert.equal((await bot.pickFriend("2").getMsg(e.reply_id)).raw_message, "原文")
  assert.equal(e.source.proto, undefined)
})

test("抖音指令只允许主人解析 PB，并按当前会话取上一条", async () => {
  Bot.adapter = []
  globalThis.plugin = class { constructor(opts) { Object.assign(this, opts) } }
  const { JumpByteAdapterPlugin } = await import("./index.js")
  const plugin = new JumpByteAdapterPlugin()
  const bot = new JumpByteAdapter().makeBot("1", {})
  bot.history.record({ conv_id: "123", message: [], pb_base64: "CAE=", proto: [{ f: 1 }] })
  bot.history.record({ conv_id: "456", message: [] })
  bot.history.record({ conv_id: "123", message: [] })
  const output = []
  const e = { bot, msg: "#jp取上1", seq: 3, conv_id: "123", reply: m => output.push(m) }
  assert.equal(await plugin.InspectMessage(e), false)
  e.isMaster = true
  await plugin.InspectMessage(e)
  assert.equal(output.length, 1)
  assert.match(output[0], /0801/)
  e.msg = "#jppb上1"
  await plugin.InspectMessage(e)
  assert.equal(output[1].type, "node")
  assert.match(output[1].data[3].message, /0801/)
  e.msg = "#jp引用"
  e.source = { message: [], raw_message: "原文" }
  await plugin.MessageInfo(e)
  assert.equal(output.at(-1), "原文")
  e.isMaster = false
  assert.equal(await plugin.TestForward(e), false)
  e.isMaster = true
  await plugin.TestForward(e)
  assert.equal(output.at(-1).data.length, 10)
  e.source = { awe_type: 507, message: [{ type: "image", summary: "续火花", asface: true,
    url: "https://example.com/fire.gif", image_type: "gif" }] }
  e.msg = "#jp取"
  await plugin.InspectMessage(e)
  assert.match(output.at(-1), /续火花/)
  e.msg = "#jp取表情"
  e.group = { sendEmoji: (...args) => output.push(args) }
  await plugin.MessageInfo(e)
  assert.equal(output.at(-1)[1], "续火花")
  e.source = { awe_type: 13600, forward_json: JSON.stringify({ inline_content: [
    { content: JSON.stringify({ aweType: 700, text: "第一条记录" }) },
    { content: JSON.stringify({ aweType: 13600 }) },
  ] }) }
  e.msg = "#jp取"
  await plugin.InspectMessage(e)
  assert.match(output.at(-1), /第一条记录/)
  assert.match(output.at(-1), /嵌套聊天记录/)
})

test("私聊和群聊 10 个节点只发送一次，#取 等混合内容仍为单卡", async () => {
  const a = new JumpByteAdapter()
  config.native_forward = true
  const calls = []
  const bot = a.makeBot("10", { action: async (op, p) => {
    calls.push([op,p])
    return { server_msg_id: "7100000000000001234" }
  } })
  const nodes = Array.from({ length: 10 }, (_, i) => ({ nickname: "测试", message: "第" + i + "条" }))
  const res = await bot.pickFriend("11").sendForwardMsg(nodes)
  assert.equal(res.message_id, "7100000000000001234")
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], "send_forward")
  assert.equal(calls[0][1].items.length, 10)
  const sent = await bot.pickFriend("11").getMsg(res.message_id)
  assert.equal(sent.forward_lines.length, 10)
  assert.equal(calls[0][1].items[9].text, "第9条")
  await bot.pickGroup("123").sendMsg([{ type: "reply", id: "abc" }, "标题",
    { type: "node", data: [{ message: [{ type: "node", data: nodes }] }] }])
  assert.equal(calls.length, 2)
  assert.equal(calls[1][1].conv_id, "123")
  assert.equal(calls[1][1].items.length, 11)
})

test("转发图片只上传，不单发。内嵌 raw 不可执行", async () => {
  const a = new JumpByteAdapter()
  const calls = []
  const data = fakeData(async (op,p) => {
    calls.push([op,p])
    return op === "upload_image" ? { oid: "id", skey: "key" } : {}
  })
  await a.sendMsg(data, { type:"node", data: [{ message: [
    "文字", { type:"image", file:Buffer.from("test") }, { type:"raw", action:"send_text" },
  ] }] })
  assert.deepEqual(calls.map(c => c[0]), ["upload_image","send_forward"])
  assert.equal(calls[1][1].items[1].image.oid, "id")
})

test("旧网关或超限仅发一条摘要，超时不补发，关闭原生模式直接发摘要", async () => {
  const a = new JumpByteAdapter()
  const nodes = { type: "node", data: [{ message: "第一条" }, { message: "第二条" }] }
  const old = config.native_forward
  try {
    for (const code of [404,413,500,undefined]) {
      const calls = []
      const data = fakeData(async (op,p) => {
        calls.push(op)
        if (op === "send_forward") throw Object.assign(new Error("失败"), { code })
        assert.match(p.text, /第一条[\s\S]*第二条/)
        return {}
      })
      if (code === 404 || code === 413) {
        await a.sendMsg(data,nodes)
        assert.deepEqual(calls, ["send_forward","send_text"])
      } else {
        await assert.rejects(a.sendMsg(data,nodes))
        assert.deepEqual(calls, ["send_forward"])
      }
    }
    config.native_forward = false
    const actions = await a.makeMsg({},nodes)
    assert.deepEqual(actions.map(a=>a.action),["send_text"])
  } finally { config.native_forward = old }
})

test("单条 1 不使用可能显示占位符的转发卡片", async () => {
  const actions = await new JumpByteAdapter().makeMsg({}, { type: "node", data: [{ message: "1" }] })
  assert.equal(actions.length, 1)
  assert.equal(actions[0].action, "send_text")
  assert.equal(actions[0].params.text, "1")
})

test("资料按 UID 去重并回填好友、群成员、实时事件，长 UID 保持精度", async () => {
  const a = new JumpByteAdapter()
  const id = "7100000000000000123"
  const member = { uid: id, sec_uid: "MS4a" }
  let requests = 0
  const client = { action: async (op, p) => {
    if (op === "get_conversations") return { conversations: [
      { conv_id: "123", is_group: true, members: [member] },
      { conv_id: "0:1:1:" + id, members: [member] },
    ] }
    requests++
    return { uid: p.uid, nickname: "昵称", remark: "备注", sec_uid: p.sec_uid }
  } }
  const bot = a.makeBot("1", client)
  await a.syncConversations("1")
  await a.syncConversations("1")
  assert.equal(requests, 1)
  assert.equal(bot.fl.get(id).nickname, "昵称")
  assert.equal((await bot.getGroupMemberMap("123")).get(id).remark, "备注")
  assert.equal(bot.pickMember("123", id).nickname, "昵称")
  const events = []
  const old = Bot.em
  Bot.em = (_, e) => events.push(e)
  try {
    const row = { type: "message", id: "a", self_uid: "1", conv_id: "123", sender_id: id, text: "一" }
    await a.deliverMessage(client, row)
    assert.equal(events[0].sender.remark, "备注")
    assert.equal(events[0].sender.nickname, "昵称")
    await Promise.all(["b","c"].map(id => a.deliverMessage(client, { ...row, sender_id: "3", sender_sec_uid: "MS4b", id })))
    assert.deepEqual(events.map(e => e.message_id), ["a","b","c"])
    assert.equal(events[1].sender.nickname, "昵称")
    assert.equal(a.messageQueues.size, 0)
  } finally { Bot.em = old }
})

test("用户查询区分本人、机器人、引用、同名和权限，列表只回复一张卡", async () => {
  const { directory, directoryRule } = await import("./Model/directory.js")
  const bot = new JumpByteAdapter().makeBot("1", { action: async () => { throw Error("旧网关") } })
  bot.gml.set("123", new Map())
  for (const id of ["1", "2", "3", "4"]) {
    bot.gml.get("123").set(id, { user_id: id })
    bot.profiles.apply(bot, id, { nickname: id === "4" ? "小明" : "同名", remark: "备注" + id, sec_uid: "MS4" + id })
  }
  const e = { bot, self_id:"1", user_id:"2", group_id:"123", source:{user_id:"3"}, reply: v => v }
  const ask = (msg, extra = {}) => {
    assert.ok(directoryRule.test(msg))
    return directory({ ...e, msg, ...extra }, async () => {})
  }
  assert.match(await ask("#jp我的ID"), /UID 2\nsec_uid MS42/)
  assert.match(await ask("#jp自身id"), /UID 1/)
  assert.match(await ask("#jp机器人id"), /UID 1/)
  assert.equal(await ask("#jpid"), "同名\nUID 3")
  assert.match(await ask("#jpID @小明"), /UID 4/)
  assert.match(await ask("#jpID @同名"), /多位同名/)
  assert.equal(await ask("#jp群成员列表"), false)
  assert.equal(await ask("#jp好友列表"), false)
  assert.equal(await ask("#jp查找用户 备注"), false)
  assert.doesNotMatch(await ask("#jp资料"), /备注3|MS43/)
  e.isMaster = true
  assert.match(await ask("#jp资料"), /备注3/)
  assert.match((await ask("#jp查找用户 备注3")).data[1].message, /UID 3/)
  assert.equal((await ask("#jp群成员列表")).type, "node")
  assert.match((await ask("#jp好友列表")).data[0].message, /未确认好友关系/)
  assert.equal((await ask("#jp联系人列表")).type, "node")
  bot.fl.set("4", {nickname:"小明"})
  assert.match((await ask("#jp好友列表")).data[0].message, /私信联系人/)
  await ask("#jp本地备注 3 本地名字")
  assert.equal(bot.gml.get("123").get("3").remark, "本地名字")
  await ask("#jp清除本地备注 3")
  assert.equal(bot.gml.get("123").get("3").remark, "备注3")
})

test("互关好友分页与私信隔离，账号及视频动作可直接调用", async () => {
  const bot = new JumpByteAdapter().makeBot("1", { base: "https://gateway.test", action: async (op, p) => {
    if (op === "get_accounts") return [{ uid: "1" }]
    if (op === "get_video_url") return { play_url: "http://localhost:9503/video?k=1" }
    assert.equal(op, "get_friends")
    return { friends: [{ uid: p.offset ? "3" : "2", nickname: "好友" }], has_more: !p.offset, next_offset: 20 }
  } })
  const list = await bot.getMutualFriends()
  assert.deepEqual([...list.friends.keys()], ["2","3"])
  assert.equal(bot.fl.size, 0)
  assert.equal((await bot.getAccounts())[0].uid, "1")
  assert.equal((await bot.getVideoUrl("t","s")).play_url, "https://gateway.test/video?k=1")
})

test("分享视频按当前会话回查 PB，错误作者只显示引用快照", async () => {
  const { JumpByteAdapterPlugin } = await import("./index.js")
  const plugin = new JumpByteAdapterPlugin()
  const a = new JumpByteAdapter()
  const id = "7718634939600000123"
  let sender = "2"
  const bot = a.makeBot("1", { action: async (op, args) => {
    assert.equal(op, "get_message")
    assert.equal(args.server_msg_id, id)
    return { sender_id: sender, server_msg_id: id, conv_id:"123", proto:[{ f:1 }], pb_base64:"CAE=", text:"[分享视频] 原文", awe_type:800 }
  } })
  const old = Bot.em
  let e
  try {
    Bot.em = (_, value) => { e = { ...value, isMaster:true, msg:"#jp取", reply: text => { e.result = text } } }
    const ref = { user_id:"2", message_id:id, text:"[分享视频] 快照", awe_type:800, snapshot_proto:[{ f:2 }], snapshot_pb_base64:"EAI=" }
    a.makeMessage({}, { type:"message", id:"q", sender_id:"3", self_uid:"1", conv_id:"123", text:"#jp取", reference:ref })
    assert.equal(e.source.snapshot_pb_base64,"EAI=")
    await plugin.InspectMessage(e)
    assert.match(e.result,/原消息 PB（服务端回查）/)
    assert.match(e.result,/0801/)
    sender = "4"
    await plugin.InspectMessage(e)
    assert.match(e.result,/引用快照 PB/)
    assert.match(e.result,/1002/)
    assert.doesNotMatch(e.result,/0801/)
    assert.equal(await bot.resolveQuote(e.source, "456"), e.source)
  } finally { Bot.em = old }
})

test("可读合并只发一次，长图转义特殊字符，失败时回退单条摘要", async () => {
  const { makeForward } = await import("./Model/forward.js")
  const short = { type:"node", data:[{message:"1"},{message:"2"}] }
  const actions = await makeForward(short, null, false)
  assert.equal(actions.length,1)
  assert.equal(actions[0].action,"send_text")
  assert.match(actions[0].params.text,/1\n2/)
  const long = { type:"node", data:[{message:"<测试 & 标题>".repeat(200)}] }
  let file
  const [img] = await makeForward(long, async segment => {
    file = segment.file
    return {action:"send_image", params:{image:{}}}
  }, false)
  assert.equal(img.action,"send_image")
  assert.equal(file.readUInt16BE(0),0xffd8)
  const fallback = await makeForward(long, async () => { throw Error() }, false)
  assert.equal(fallback.length,1)
  assert.equal(fallback[0].action,"send_text")
})

test("私信列表排除自聊和群聊，UID 较小时也能正确还原", async () => {
  const { directory } = await import("./Model/directory.js")
  const a = new JumpByteAdapter()
  const bot = a.makeBot("99", { action: async () => ({ conversations: [
    {conv_id:"0:1:99:99",conv_type:1,members:[{uid:"99"}]},
    {conv_id:"0:1:2:99",conv_type:1,members:[]},
    {conv_id:"0:1:99:200",conv_type:1,members:[{uid:"200",nickname:"朋友"}]},
    {conv_id:"789",conv_type:2,members:[{uid:"4"}]},
  ] }) })
  const list = await directory({ bot, msg:"#jp私信列表", isMaster:true, reply:v=>v })
  assert.deepEqual([...bot.fl.keys()],["2","200"])
  assert.equal(list.type,"node")
  assert.match(list.data[1].message,/朋友/)
  assert.doesNotMatch(list.data[1].message,/UID (99|4)\b/)
})

test("自聊中转仅交给专用动作，超时不补发，超限改为单条", async () => {
  const old = [config.native_forward, config.forward_via_self]
  config.native_forward = config.forward_via_self = true
  try {
    const a = new JumpByteAdapter()
    const nodes = {type:"node",data:[{message:"1"},{message:"2"}]}
    const calls=[]
    let code = 0
    const data = fakeData(async (op,p) => {
      calls.push(op)
      if (op === "send_forward_staged" && code) throw Object.assign(Error("测试"),{code})
      return {}
    })
    await a.sendMsg(data,nodes)
    assert.deepEqual(calls,["send_forward_staged"])
    calls.length=0
    code=500
    await assert.rejects(a.sendMsg(data,nodes))
    assert.deepEqual(calls,["send_forward_staged"])
    calls.length=0
    code=422
    await a.sendMsg(data,nodes)
    assert.deepEqual(calls,["send_forward_staged","send_text"])
    const many = {type:"node", data:Array.from({length:21},()=>({message:"a"}))}
    assert.deepEqual((await a.makeMsg(data,many)).map(v=>v.action),["send_text"])
  } finally { [config.native_forward, config.forward_via_self] = old }
})

test("混合卡片只上传和提交一次，媒体顺序和类型保留", async () => {
  const { makeForward, describeForward } = await import("./Model/forward.js")
  const nodes = { type:"node",data:[{message:["一",{type:"image",file:"pic"},{type:"video",file:"clip"},{type:"record",file:"audio"}]}] }
  const uploads = []
  const actions = await makeForward([nodes],async seg => {
    const key = seg.type === "record" ? "video" : seg.type
    uploads.push(key)
    return { params: { [key]: { uploaded:true } } }
  },true,true,true)
  assert.deepEqual(uploads,["image","video","video"])
  assert.equal(actions.length,1)
  assert.equal(actions[0].action,"send_forward_staged")
  assert.deepEqual(actions[0].params.items.map(item=>Object.keys(item)[1]),["text","image","video","video"])
  const card=describeForward({forward_json:JSON.stringify({inline_content: [
    {content:'{"video":{}}'},{content:'{"resource_url":{},"duration":50}'}
  ]})})
  assert.match(card,/视频[\s\S]+语音/)
  const a=new JumpByteAdapter()
  const parsed=a.makeContent({voice:{duration:2120,resource_url:{url_list:["https://example.com/test.audio"]}}})
  assert.equal(parsed.message.length,1)
  assert.equal(parsed.message[0].type,"record")
  assert.equal(parsed.message[0].duration,2120)
  assert.equal(parsed.message[0].file,"https://example.com/test.audio")
})

test("本地 FFmpeg 将提示音转成可解码的带声视频，视频压缩后仍保留音轨", async () => {
  const { spawnSync } = await import("node:child_process")
  const run = (name, args, input) => {
    const res = spawnSync(name, args, { input, windowsHide: true, maxBuffer: 4 << 20 })
    assert.equal(res.status, 0, res.error?.message || String(res.stderr))
    return res.stdout
  }
  const tone = run("ffmpeg", ["-v","error","-f","lavfi","-i","sine=frequency=523:duration=1","-f","wav","pipe:1"])
  const adapter = new JumpByteAdapter()
  const [voice] = await adapter.makeMsg({}, { type: "record", file: tone })
  assert.equal(voice.action, "send_video")
  const [clip] = await adapter.makeMsg({}, { type: "video", file: Buffer.from(voice.params.data,"base64") })
  for (const item of [voice, clip]) {
    const { data, cover, width, height } = item.params
    assert.deepEqual([width,height],[720,320])
    assert.equal(Buffer.from(cover,"base64").readUInt16BE(), 0xffd8)
    const pcm = run("ffmpeg", ["-v","error","-xerror","-i","pipe:0","-map","0:a:0","-ar","16000","-ac","1","-f","s16le","pipe:1"],Buffer.from(data,"base64"))
    assert.ok(pcm.length >= 30000 && pcm.some(b => b !== 0))
  }
  await assert.rejects(adapter.makeMsg({}, {type:"record",file:Buffer.from("invalid")}), /转码失败/)
})

test("混排卡片预上传图片和波形视频，失败时不单发、不转链接", async () => {
  const old = [config.native_forward, config.forward_via_self, config.image_direct]
  config.native_forward = config.forward_via_self = true
  config.image_direct = false
  try {
    const { spawnSync } = await import("node:child_process")
    const audio = spawnSync("ffmpeg", ["-v","error","-f","lavfi","-i","sine=duration=0.5","-f","wav","pipe:1"], {windowsHide:true}).stdout
    const calls = []
    const adapter = new JumpByteAdapter()
    const data = fakeData(async (op,p) => {
      calls.push(op)
      if (op === "upload_image") return {oid:"pic"}
      if (op === "upload_video") {
        assert.ok(p.cover && p.data)
        return {video:{tkey:"clip"}}
      }
      assert.equal(op,"send_forward_staged")
      assert.equal(p.items[0].text,"前言")
      assert.equal(p.items[1].image.oid,"pic")
      assert.equal(p.items[2].video.video.tkey,"clip")
      return {server_msg_id:"1"}
    })
    data.bot.gateway.features = ["forward_media"]
    const msg = {type:"node",data:[{message:["前言",{type:"image",file:Buffer.from("pic")},{type:"record",file:audio}]}]}
    await adapter.sendMsg(data,msg)
    assert.deepEqual(calls,["upload_image","upload_video","send_forward_staged"])
    calls.length = 0
    data.bot.gateway.action = async op => {calls.push(op); throw Error("上传失败")}
    await assert.rejects(adapter.sendMsg(data,msg),/上传失败/)
    assert.deepEqual(calls,["upload_image"])
  } finally { [config.native_forward, config.forward_via_self, config.image_direct] = old }
})

test("超过图片上传预算时自动压缩", async () => {
  const { default: sharp } = await import("sharp")
  const { imageBuffer } = await import("./Model/transcode.js")
  const old = config.upload_limit
  try {
    config.upload_limit = 32000
    const png = await sharp({create:{width:400,height:400,channels:3,background:"red"}}).png({compressionLevel:0}).toBuffer()
    assert.ok(png.length > config.upload_limit)
    const small = await imageBuffer(png)
    assert.ok(small.length <= config.upload_limit)
    assert.equal((await sharp(small).metadata()).format,"jpeg")
  } finally { config.upload_limit = old }
})

const { Spark, clock } = await import("./Model/spark.js")
const { installPanel, panelOrigin } = await import("./Model/panel.js")
test("面板入口默认回环，仅接受不带身份信息和路径的 HTTP(S) 源地址",()=>{
  assert.equal(panelOrigin("",1721),"http://127.0.0.1:1721")
  assert.equal(panelOrigin("https://panel.example.com/"),"https://panel.example.com")
  assert.equal(panelOrigin("https://192.0.2.10:8443"),"https://192.0.2.10:8443")
  for(const bad of ["https://x/a","https://x/..","https://u@x","https://x?x","file://x","//x","https://x#y"])
    assert.throws(()=>panelOrigin(bad))
})
const { default: express } = await import("express")
const fsTest = await import("node:fs")
const osTest = await import("node:os")
const friendUID = "90071992547409931"
function mockAccount(id, sends) {
  const bot = new JumpByteAdapter().makeBot(id,{closed:false,ws:{readyState:1}}, {state:"online",name:"测试账号"+id})
  const conversation = "0:1:"+id+":"+friendUID
  bot.fl.set(friendUID,{nickname:"好友",conv_id:conversation})
  bot.adapter.syncConversations = async()=>1
  bot.getMutualFriends=async()=>({friends:new Map(),partial:false})
  bot.pickFriend=uid=>({
    bot,conv_id:conversation,
    sendEmoji:async()=>{sends.push([id,uid]);return {server_msg_id:"851"}},
    sendMsg:async()=>{sends.push([id,uid]);return {server_msg_id:"852"}},
  })
  return bot
}
function tempSpark(){
  const dir=fsTest.mkdtempSync(path.join(osTest.tmpdir(),"jp-spark-test-"))
  const file=path.join(dir,"state.json")
  return {file,spark:new Spark(file,async()=>{}),clean:()=>fsTest.rmSync(dir,{force:true,recursive:true})}
}
test("续火按账号和长 UID 隔离，改名不影响，重复执行和重启去重", async()=>{
  const {file,spark,clean}=tempSpark()
  const sends=[]
  try {
    assert.deepEqual(clock(Date.UTC(2026,11,13,16,0)),{day:"2026-12-14",time:"00:00"})
    for(const id of ["12","13"]){
      const bot=mockAccount(id,sends)
      spark.attach(bot)
      await spark.sync(id)
      const plan={enabled:true,time:"00:00",ids:[friendUID],rev:0,mode:"emoji",text:""}
      if(id==="12")assert.throws(()=>spark.configure(id,plan))
      else assert.equal(spark.summary(id).emojiSource,"shared")
      spark.sticker(id,{summary:"续火花",asface:true,url:"https://x.douyinpic.com/fire"})
      assert.throws(()=>spark.configure(id,{...plan,ids:[id]}))
      assert.throws(()=>spark.configure(id,{...plan,ids:["100"]}))
      spark.configure(id,plan)
      bot.fl.get(friendUID).nickname="新昵称"
      const running=spark.run(id)
      await assert.rejects(spark.run(id))
      await running
      await spark.run(id)
      assert.equal(spark.details(id).peers[0].name,"新昵称")
    }
    assert.deepEqual(sends,[["12",friendUID],["13",friendUID]])
    const next=new Spark(file,async()=>{})
    try {
      next.attach(mockAccount("12",sends))
      await next.run("12")
      assert.equal(sends.length,2)
      assert.equal(next.summary("12").sent,1)
    } finally {next.chat.close()}
  } finally {spark.chat.close();clean()}
})
test("无法确认互关就跳过，回执不明确不补发", async()=>{
  const {spark,clean}=tempSpark()
  try{
    const sends=[], bot=mockAccount("14",sends)
    spark.attach(bot)
    bot.getMutualFriends=async()=>({friends:bot.fl})
    await spark.sync("14")
    spark.configure("14",{enabled:true,time:"00:00",ids:[friendUID],rev:0,mode:"text",text:"测试"})
    bot.getMutualFriends=async()=>{throw Error("网页端未登录")}
    await spark.run("14")
    assert.equal(spark.status("14",friendUID),"跳过")
    assert.equal(sends.length,0)
    bot.getMutualFriends=async()=>({friends:bot.fl})
    const chat=bot.pickFriend(friendUID)
    chat.sendMsg=async()=>{sends.push(1);throw Error("超时")}
    bot.pickFriend=()=>chat
    await spark.run("14");await spark.run("14")
    assert.equal(sends.length,1)
    assert.equal(spark.status("14",friendUID),"待确认")
  }finally{spark.chat.close();clean()}
})
test("SQLite 存档重开、分页、双 UID 隔离、过滤面板链接及回显去重",async()=>{
  const {spark,file,clean}=tempSpark()
  spark.attach(mockAccount("15",[]))
  for(let i=1;i<=76;i++)spark.capture("15",friendUID,{text:"消息"+i,mid:String(i)})
  spark.capture("15",friendUID,{text:"重复",mid:"76"})
  spark.capture("15",friendUID,{text:"https://example.org/jumpbyte/#login"})
  spark.chat.close()
  const next=new Spark(file)
  try{
    assert.ok(fsTest.existsSync(path.join(path.dirname(file),"chat.sq3")))
    const page=next.chat.list("15",friendUID)
    assert.equal(page.more,true)
    assert.equal(page.messages.length,50)
    assert.equal(page.messages.at(-1).text,"消息76")
    assert.equal(next.chat.list("15",friendUID,page.messages[0].seq).messages.length,26)
    assert.equal(next.chat.list("16",friendUID).messages.length,0)
    assert.equal(next.chat.list("15","16").messages.length,0)
  }finally{next.chat.close();clean()}
})
test("面板只接收有效的一次性入口，账号范围隔离，退出后失效",async()=>{
  const {spark,clean}=tempSpark()
  const app=express()
  const panel=installPanel(app,spark,"https://panel.example.com")
  spark.attach(mockAccount("16",[]));spark.attach(mockAccount("17",[]))
  const server=app.listen(0,"127.0.0.1")
  try {
    await new Promise(r=>server.once("listening",r))
    const base="http://127.0.0.1:"+server.address().port+"/jumpbyte/"
    const post=(op,body,token)=>fetch(base+"api/"+op,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify(body)})
    assert.equal((await fetch(base)).status,200)
    assert.equal((await post("accounts",{})).status,401)
    const entry=headers=>fetch(base+"api/login",{method:"POST",headers})
    assert.equal((await entry({Origin:"https://panel.example.com"})).status,401)
    assert.equal((await entry({Origin:"https://other.example.com"})).status,403)
    assert.equal((await entry({"X-Forwarded-For":"192.0.2.10"})).status,403)
    spark.pool={list:()=>[],serial:()=>{throw Error("不能访问副号管理")}}
    const ticket=panel.issue("16").split("#")[1]
    const {token}=await (await post("login",{ticket})).json()
    assert.equal((await post("login",{ticket})).status,401)
    const {accounts}=await (await post("accounts",{},token)).json()
    assert.deepEqual(accounts.map(a=>a.id),["16"])
    assert.equal((await post("gateway-begin",{},token)).status,400)
    assert.equal((await post("detail",{id:"17"},token)).status,400)
    spark.db.plans["16"]={...spark.plan("16"),push:{enabled:true,bot:"qq01",user:"99",onlyIssues:false}}
    assert.equal((await (await post("accounts",{},token)).json()).senders,null)
    assert.equal((await (await post("detail",{id:"16"},token)).json()).plan.push,undefined)
    assert.equal((await post("settings",{id:"16",rev:0,enabled:false,time:"00:00",mode:"text",text:"hi",ids:[],push:{}},token)).status,400)
    assert.equal(spark.plan("16").push.user,"99")
    await post("logout",{},token)
    assert.equal((await post("accounts",{},token)).status,401)
  } finally { server.close();panel.close();clean() }
})
test("HTTP 临时入口仅在签发后可用，同源、单次、按主人注销及到期关闭",async()=>{
  const {spark,clean}=tempSpark()
  const app=express()
  const server=app.listen(0,"127.0.0.1")
  await new Promise(r=>server.once("listening",r))
  const origin=panelOrigin("http://127.0.0.1:"+server.address().port)
  const base=origin+"/jumpbyte/"
  const panel=installPanel(app,spark,origin)
  const now=Date.now
  try {
    const post=(op,ticket,token,source=origin)=>fetch(base+"api/"+op,{method:"POST",
      headers:{"Content-Type":"application/json",Origin:source,Authorization:"Bearer "+token},
      body:JSON.stringify({ticket})})
    const issue=owner=>panel.issue("16",owner).split("#")[1]
    assert.equal((await fetch(base)).status,404)
    const old=issue("a"), current=issue("a")
    assert.equal((await fetch(base)).status,200)
    assert.equal((await post("login",old)).status,401)
    assert.equal((await post("login",current,null,"http://other.example")).status,403)
    const {token}=await (await post("login",current)).json()
    assert.equal((await post("login",current)).status,401)
    assert.equal((await post("session",null,token)).status,200)
    const other=issue("b")
    panel.revoke("a")
    assert.equal((await post("session",null,token)).status,401)
    const grant=await (await post("login",other)).json()
    assert.equal((await post("session",null,grant.token)).status,200)
    const unused=issue("c")
    Date.now=()=>now()+121000
    assert.equal((await post("login",unused)).status,401)
    Date.now=()=>now()+901000
    assert.equal((await post("session",null,grant.token)).status,401)
    assert.equal((await fetch(base)).status,404)
  } finally {Date.now=now;server.close();panel.close();clean()}
})
test("抖音已有语音单发原生气泡",async()=>{
 const adapter=new JumpByteAdapter()
 const voice={duration:1400,md5:"f".repeat(32),voice_wave:[1,2],resource_url:{uri:"douyin-user-audio-file/example",url_list:["https://cdn.douyinstatic.com/douyin-user-audio-file/example"]}}
 const item=adapter.makeContent({voice}).message[0]
 const data=fakeData(()=>{})
 data.bot.gateway.features=["send_voice"]
 const actions=await adapter.makeMsg(data,item)
 assert.equal(actions[0].action,"send_voice")
 assert.deepEqual(actions[0].params.voice,voice)
})

test("面板私信图片从同账号同会话回查，跨会话请求及无效群号被拒绝",async()=>{
  const {spark,clean}=tempSpark()
  const bot=mockAccount("18",[])
  const http=express()
  http.get("/img",(req,res)=>res.type("image/png").send(Buffer.from("image")))
  const server=http.listen(0,"127.0.0.1")
  try {
    await new Promise(r=>server.once("listening",r))
    bot.gateway.base="http://127.0.0.1:"+server.address().port
    spark.attach(bot)
    const msg={message_type:"private",conv_id:"0:1:18:"+friendUID,message:[{type:"text",text:"[图片]"},{type:"image"}],server_msg_id:"19",raw_message:"[图片]"}
    spark.incoming(bot,{...msg,message_type:"group"})
    assert.equal(spark.chat.list("18",friendUID).messages.length,0)
    spark.incoming(bot,msg)
    const seq=spark.chat.list("18",friendUID).messages[0].seq
    bot.gateway.action=async(op,p)=>({...p,sender_id:friendUID,image:{link:bot.gateway.base+"/img"}})
    assert.equal((await spark.media("18",friendUID,seq)).body.toString(),"image")
    await assert.rejects(spark.media("18","22",seq))
    bot.gateway.action=async(op,p)=>({...p,sender_id:"22",image:{link:bot.gateway.base+"/img"}})
    await assert.rejects(spark.media("18",friendUID,seq))
  }finally{server.close();spark.chat.close();clean()}
})
test("相同数字的群号和用户 UID 独立存档，群聊不能加入续火或发送私信",async()=>{
 const {spark,clean}=tempSpark()
 try{
  const bot=mockAccount("18",[])
  spark.attach(bot)
  bot.gl.set(friendUID,{conv_id:friendUID,group_name:"测试群"})
  bot.gml.set(friendUID,new Map([["22",{nickname:"成员"}]]))
  await spark.sync("18")
  const group="g:"+friendUID
  const msg={message_type:"group",conv_id:friendUID,user_id:"22",server_msg_id:"1",message:[],raw_message:"群内容"}
  spark.incoming(bot,msg)
  spark.incoming(bot,msg)
  spark.capture("18",friendUID,{text:"私信",mid:"1"})
  assert.equal(spark.history("18",group).messages.length,1)
  assert.equal(spark.history("18",group).messages[0].author.name,"成员")
  assert.equal(spark.details("18").groups[0].preview,"群内容")
  assert.equal(spark.details("18").peers[0].preview,"私信")
  assert.equal(spark.details("18").peers.length,1)
  assert.throws(()=>spark.configure("18",{rev:0,enabled:false,time:"08:00",mode:"text",text:"测试",ids:[group]}))
  await assert.rejects(spark.send("18",group,"text","禁止"))
  await spark.send("18",friendUID,"video","",Buffer.from("sample"))
  assert.equal(spark.history("18",friendUID).messages.at(-1).kind,"video")
  spark.incoming(bot,{...msg,server_msg_id:"2",awe_type:800,raw_message:"[分享视频] 标题",proto:[{f:8,t:"string",v:JSON.stringify({cover_url:"https://p1.douyinpic.com/cover"})}]})
  assert.equal(spark.history("18",group).messages.at(-1).media,"https://p1.douyinpic.com/cover")
 }finally{spark.chat.close();clean()}
})
test("视频封面和视频分别按会话取回，群消息核对作者",async()=>{
 const {spark,clean}=tempSpark()
 const app=express()
 app.get("/img",(req,res)=>res.type("image/jpeg").send(Buffer.from("poster")))
 app.get("/video",(req,res)=>res.type("video/mp4").send(Buffer.from("movie")))
 const server=app.listen(0,"127.0.0.1")
 try{
  await new Promise(r=>server.once("listening",r))
  const bot=mockAccount("18",[])
  const base=bot.gateway.base="http://127.0.0.1:"+server.address().port
  spark.attach(bot)
  const group="g:77"
  spark.incoming(bot,{message_type:"group",conv_id:"77",user_id:"22",message:[{type:"video"}],server_msg_id:"99",raw_message:"[视频]"})
  const seq=spark.history("18",group).messages[0].seq
  let author="22"
  bot.gateway.action=async(op,p)=>({...p,sender_id:author,video:{poster:{link:base+"/img"},play_url:base+"/video"}})
  assert.equal((await spark.media("18",group,seq,true)).body.toString(),"poster")
  assert.equal((await spark.media("18",group,seq)).body.toString(),"movie")
  await assert.rejects(spark.media("18","77",seq))
  author="23"
  await assert.rejects(spark.media("18",group,seq))
 }finally{server.close();spark.chat.close();clean()}
})
test("插件热重载沿用现有适配器、连接与调度，不重启主进程",async()=>{
 const {spark,clean}=tempSpark()
 const old=Bot.adapter, prevApp=Bot.express
 const live=new JumpByteAdapter()
 const primary=mockAccount("704",[])
 live.spark=spark;spark.attach(primary)
 const runner=live.runner={bin:"mock"}
 Bot.adapter=[live]
 try{
   Bot.express=express()
   await import("./index.js?hot_test=1")
   assert.equal(live.externalTick,true)
   assert.equal(live.spark,spark)
   assert.equal(live.runner,runner)
   assert.ok(spark.pool)
   const pool=spark.pool,panel=live.panel
   Bot.express=express()
   await import("./index.js?hot_test=2")
   assert.notEqual(live.panel,panel)
   assert.equal(spark.pool,pool)
   assert.equal(spark.accounts.get("704"),primary)
   assert.equal(Bot.adapter.length,1)
 }finally{live.panel?.retire();spark.chat.close();clean();Bot.adapter=old;Bot.express=prevApp}
})
const {GatewayPool}=await import("./Model/gateway-pool.js")
test("副号独立出码、短信分流、接入和重启恢复，暂停及移除不影响主号",async()=>{
 const {file,spark,clean}=tempSpark()
 const adapter=new JumpByteAdapter()
 const root=path.join(path.dirname(file),"accounts")
 const oldEm=Bot.em
 Bot.em=()=>{}
 adapter.spark=spark
 const primary=mockAccount("700",[])
 spark.attach(primary)
 adapter.runner={bin:file,conf:{}}
 fsTest.writeFileSync(file,"{}")
 const {WebSocketServer}=await import("ws")
 let next="701"
 class MockRunner extends GatewayRunner{
   async start(){
     this.resume=fsTest.existsSync(path.join(this.work,"cookie.json"))
     await this.prepareWork()
     fsTest.writeFileSync(path.join(this.work,"cookie.json"),"{}")
     fsTest.writeFileSync(path.join(this.work,"qrcode.png"),"synthetic")
     const uid=next
     const app=express()
     const accounts=[{uid,state:"online",name:"sample"}]
     app.get("/health",(req,res)=>res.json({code:0,data:{protocol:1,accounts}}))
     app.post("/api/:op",(req,res)=>res.json({code:0,data:{friends:[],has_more:false,conversations:[]}}))
     this.server=app.listen(this.conf.port,"127.0.0.1")
     await new Promise(r=>this.server.once("listening",r))
     this.ws=new WebSocketServer({server:this.server})
     this.ws.on("connection",ws=>ws.send(JSON.stringify({type:"hello",accounts,protocol:1})))
     this.proc={stdin:{on(){},writable:true,write:()=>true}}
     if(!this.resume)this.log("info","二维码已存本地")
   }
   async stop(){
     this.proc=null
     for(const client of this.ws?.clients||[])client.terminate()
     this.ws?.close()
     if(this.server)await new Promise(r=>{this.server.close(r);this.server.closeAllConnections()})
   }
 }
 const make=()=>new GatewayPool(adapter,root,MockRunner)
 let pool=make()
 const poll=()=>pool.serial(()=>pool.poll())
 try{
   const {ticket}=await pool.begin("owner","operator")
   assert.match(pool.view("owner",ticket).image,/^data:image/)
   assert.throws(()=>pool.view("other",ticket))
   await assert.rejects(pool.begin("other","operator"))
   const r=pool.job.runner
   r.log("info","短信验证码已发往 sample，请输入：")
   assert.equal(pool.sms("other","123456"),false)
   assert.equal(pool.sms("operator","123456"),true)
   assert.equal(pool.sms("operator","123456"),false)
   assert.equal(r.logs.length,0)
   r.log("info","[gateway] 已启动")
   await poll()
   assert.equal(pool.view("owner",ticket).id,"701")
   assert.equal(spark.accounts.get("701").gateway.slot,"701")
   await spark.syncing.get("701")
   assert.equal(adapter.uploadDir({bot:Bot["701"]}),r.work)
   const dup=await pool.begin("other","other")
   pool.job.runner.ready=true
   await poll()
   assert.match(pool.view("other",dup.ticket).error,/重复/)
   assert.equal(spark.accounts.size,2)
   spark.configure("701",{rev:0,enabled:false,time:"07:50",ids:[],text:"{一言}",mode:"text",interval:8,catchUp:false})
   const before=spark.plan("701")
   const saved=pool.slots.get("701")
   await pool.halt(saved)
   clearInterval(pool.timer)
   pool=make()
   await pool.restore()
   pool.slots.get("701").runner.ready=true
   await poll()
   await spark.syncing.get("701")
   assert.equal(spark.accounts.size,2,JSON.stringify(pool.list()))
   assert.deepEqual(spark.plan("701"),before)
   await pool.manage("pause","701")
   assert.equal(spark.accounts.has("701"),false)
   assert.equal(make().slots.get("701").enabled,false)
   next="702"
   const wrong=await pool.begin("a","b","701")
   pool.job.runner.ready=true
   await poll()
   assert.match(pool.view("a",wrong.ticket).error,/不一致/)
   assert.deepEqual(spark.plan("701"),before)
   assert.ok(fsTest.existsSync(r.work))
   await pool.manage("remove","701")
   assert.equal(fsTest.existsSync(r.work),false)
   assert.equal(make().slots.size,0)
   assert.equal(spark.accounts.get("700"),primary)
   const cancelled=await pool.begin("a","b")
   await pool.cancel("bad",cancelled.ticket)
   assert.ok(pool.job)
   await pool.cancel("a",cancelled.ticket)
   assert.equal(pool.job,null)
 }finally{
   clearInterval(pool.timer)
   if(pool.job)await pool.halt(pool.job)
   for(const s of pool.slots.values())await pool.halt(s)
   spark.chat.close();clean();Bot.em=oldEm
 }
})
test("默认同步优先网关，缺少网页授权不启动浏览器",async()=>{
 const {spark,clean}=tempSpark()
 try{
   const bot=mockAccount("705",[])
   bot.adapter.spark=spark
   spark.attach(bot)
   let launched=0
   spark.web.read=async()=>{launched++}
   spark.db.web["705"]={label:"mock"}
   bot.getMutualFriends=()=>bot.adapter.mutualFriends(bot)
   bot.gateway.action=async()=>{throw Error("网页端未登录")}
   const result=await spark.sync("705",true)
   assert.equal(result.mutual,"网页端未登录")
   assert.equal(result.peers.get(friendUID).friend,false)
   spark.browserEnabled=true
   bot.gateway.action=async()=>({friends:[{uid:friendUID}],has_more:false})
   assert.equal((await spark.sync("705",true)).source,"网关")
   assert.equal(launched,0)
 }finally{spark.chat.close();clean()}
})
const { identity, collectMutual } = await import("./Model/douyin-page.js")
test("网页版核对本人的精确 UID，错号和未授权不会关联",()=>{
 const s='{"status_code":0,"user":{"uid":90071992547409931,"sec_uid":"self","following_count":31}}'
 assert.deepEqual(identity(s,friendUID),{uid:friendUID,sec:"self",total:31})
 assert.throws(()=>identity(s,"90071992547409932"),/不一致/)
 assert.equal(identity('{"status_code":8}',friendUID),null)
})
test("超过十页的关注列表按游标读完，保留互关长 UID 并去重",async()=>{
 const calls=[]
 const result=await collectMutual({uid:"12",total:24},async offset=>{
   calls.push(offset)
   const base=offset/20
   return JSON.stringify({status_code:0,has_more:offset<220?1:0,next_offset:offset+20,followings:[
     {uid:"1000"+base,nickname:"同名",follower_status:1},
     {uid:"2000"+base,nickname:"同名",follower_status:0},
     {uid:"1000"+base,nickname:"同名",follower_status:1},
   ]})
 })
 assert.equal(calls.length,12)
 assert.equal(result.friends.size,12)
 assert.equal(result.scanned,24)
 assert.equal(result.partial,false)
})
test("分页异常、互关标记缺失、数量不足不能标记完整",async()=>{
 const self={uid:"11",total:4}
 const o={status_code:0,followings:[{uid:"22",follower_status:1}]}
 await assert.rejects(collectMutual(self,async()=>JSON.stringify({...o,has_more:1})),/分页未前进/)
 await assert.rejects(collectMutual(self,async()=>JSON.stringify({...o,has_more:0})),/可见关注数/)
 await assert.rejects(collectMutual(self,async()=>JSON.stringify({...o,has_more:false,followings:[{uid:"72"}]})),/互关标记/)
})
test("独立网页登录仅发起面板可操作，绑定后自动同步且不新增目标",async()=>{
 const {spark,clean}=tempSpark(), sends=[]
 const bot=mockAccount("19",sends)
 bot.adapter.spark=spark
 spark.attach(bot)
 spark.browserEnabled=true
 bot.getMutualFriends=()=>bot.adapter.mutualFriends(bot)
 let closed=0
 spark.web.driver={
   open:async()=>({page:{isClosed:()=>false,url:()=>"https://www.douyin.com/"},browser:{close:async()=>{closed++}}}),
   currentUser:async(page,uid)=>({uid,sec:"self",total:1}),
   pullWeb:async()=>({friends:new Map([[friendUID,{uid:friendUID,nickname:"互关改名"}]]),scanned:1,partial:false}),
   discard:async()=>{},
 }
 try{
   spark.web.start("19","one")
   await assert.rejects(spark.web.view("19","two"))
   assert.throws(()=>spark.web.start("19","two"))
   await spark.web.jobs.get("19").task
   assert.equal((await spark.web.view("19","one")).phase,"已完成")
   assert.equal(spark.summary("19").web.count,1)
   assert.equal(spark.details("19").peers[0].friend,true)
   assert.equal(spark.details("19").peers[0].name,"互关改名")
   assert.equal(spark.plan("19").targets.length,0)
   assert.equal(spark.plan("19").enabled,false)
   assert.equal(closed,1)
   const sync=await spark.sync("19",true)
   assert.equal(sync.peers.get(friendUID).friend,true)
   assert.equal(closed,2)
   await spark.web.unlink("19")
   assert.equal(spark.web.info("19").linked,false)
   assert.equal(sends.length,0)
 }finally{spark.chat.close();clean()}
})

test("群聊需手动确认本账号已同步的群，文字、表情、附件按群号归档",async()=>{
 const {spark,clean}=tempSpark()
 const sent=[],id="45",bot=mockAccount(id,[]),other=mockAccount("46",[])
 const key="g:"+friendUID
 try{
   spark.attach(bot);spark.attach(other)
   bot.gl.set(friendUID,{conv_id:friendUID,group_name:"样例"})
   bot.panelGroups=new Set([friendUID])
   bot.pickGroup=group=>({bot,group_id:group,conv_id:group,
     sendMsg:async m=>({server_msg_id:String(sent.push(m))}),
     sendEmoji:async()=>({server_msg_id:String(sent.push("emoji"))})})
   await spark.sync(id)
   await assert.rejects(spark.sendGroup(id,key,"55","text","test"))
   await assert.rejects(spark.sendGroup("46",key,friendUID,"text","test"))
   await assert.rejects(spark.sendGroup(id,friendUID,friendUID,"text","test"))
   assert.equal(sent.length,0)
   spark.sticker(id,{summary:"续火花",asface:true,url:"https://x.douyinpic.com/fire"})
   for(const mode of ["text","emoji","image","video","record"])
     await spark.sendGroup(id,key,friendUID,mode,"test",["text","emoji"].includes(mode)?null:Buffer.from("bytes"))
   assert.deepEqual(sent.map(x=>x.type||x),["text","emoji","image","video","record"])
   assert.ok(sent.slice(2).every(x=>x.privateRecord))
   assert.equal(spark.history(id,key).messages.length,5)
   assert.equal(spark.history(id,friendUID).messages.length,0)
   bot.panelGroups.clear()
   assert.equal(spark.details(id).groups[0].archive,true)
   await assert.rejects(spark.sendGroup(id,key,friendUID,"text","test"))
 }finally{spark.chat.close();clean()}
})
test("一言按日缓存并支持离线短句，计划恢复后不重发，不泄露备注",async()=>{
 const {spark,clean,file}=tempSpark()
 const id="48", bot=mockAccount(id,[]), sent=[], waits=[]
 const {getLine}=await import("./Model/spark.js")
 const {day}=clock()
 const original=globalThis.fetch
 let reads=0
 try{
   const fallback=await getLine(day,async()=>{throw Error()})
   assert.equal(fallback.local,true)
   const read=(hitokoto,rules)=>getLine(day,async()=>({ok:true,json:async()=>({hitokoto})}),rules)
   for(const text of ["Hello/world。","中文 mixed","123。","こんにちは","안녕"]) assert.equal((await read(text)).text,text)
   for(const [text,k] of [["hello","letters"],["こんにちは","kana"],["안녕","korean"],["第1天","digits"],["中文 mixed","chinese"]])
     assert.deepEqual(await read(text,[k]),fallback)
   assert.equal((await read("Carpe diem",[])).local,false)
   for(const hitokoto of ["Carpe diem","velut/luna。","晴天\n你好","[图片]","https://example.com"]) {
     assert.deepEqual(await getLine(day,async()=>({ok:true,json:async()=>({hitokoto})})),fallback)
   }
   spark.db.lines={ [id]:{day,text:"Hello/world。",local:false} }
   globalThis.fetch=async url=>{
     assert.equal(url,"https://v1.hitokoto.cn/?c=i&c=k&max_length=48")
     reads++
     return {ok:true,json:async()=>({hitokoto:"晴朗的一天"})}
   }
   spark.attach(bot)
   bot.fl.get(friendUID).remark="内部备注"
   await spark.sync(id)
   const cfg={rev:0,time:"00:00",enabled:true,mode:"text",text:"{日期} {昵称} {一言}",ids:[friendUID],interval:8,catchUp:false}
   assert.throws(()=>spark.configure(id,{...cfg,interval:1}))
   assert.throws(()=>spark.configure(id,{...cfg,catchUp:0}))
   assert.throws(()=>spark.configure(id,{...cfg,lineFilters:["constructor"]}))
   cfg.lineFilters=["latin","digits"]
   spark.configure(id,cfg)
   const chat=bot.pickFriend(friendUID)
   chat.sendMsg=async m=>{sent.push(m.text);return {server_msg_id:"93"}}
   bot.pickFriend=()=>chat
   spark.wait=ms=>waits.push(ms)
   await Promise.all([spark.dailyLine(id),spark.dailyLine(id)])
   await spark.run(id)
   assert.equal(reads,1)
   assert.deepEqual(sent,[day+" 好友 晴朗的一天"])
   assert.deepEqual(waits,[8000])
   const next=new Spark(file,async()=>{})
   try{
     next.attach(bot)
     await next.run(id)
     assert.equal(sent.length,1)
     assert.deepEqual(next.plan(id),spark.plan(id))
     assert.equal((await next.dailyLine(id)).text,"晴朗的一天")
     assert.equal(reads,1)
     next.plan(id).lineMode="each"
     const assigned=await Promise.all(["51","52","53","51"].map(peer=>next.dailyLine(id,day,peer)))
     assert.equal(new Set(assigned.map(a=>a.text)).size,3)
     assert.equal(assigned[0].text,assigned[3].text)
     next.plan(id).lineFilters=[]
     globalThis.fetch=async()=>({ok:true,json:async()=>({hitokoto:"Carpe diem"})})
     assert.equal((await next.dailyLine(id,day,"51")).text,"Carpe diem")
     next.plan(id).lineFilters=["latin"]
     assert.equal((await next.dailyLine(id,day,"51")).local,true)
     delete next.plan(id).catchUp;delete next.plan(id).interval
     assert.equal(next.details(id).plan.catchUp,true)
     assert.equal(next.details(id).plan.interval,3)
   }finally{next.chat.close()}
 }finally{globalThis.fetch=original;spark.chat.close();clean()}
})
test("关闭补发只在北京时间对应分钟启动，不影响手动执行",async()=>{
 const {spark,clean}=tempSpark()
 const now=Date.now,id="49",runs=[]
 try{
   spark.attach(mockAccount(id,[]))
   await spark.sync(id)
   spark.configure(id,{rev:0,time:"08:30",enabled:true,mode:"text",text:"测试",ids:[friendUID],catchUp:false})
   spark.run=async account=>runs.push(account)
   Date.now=()=>Date.UTC(2026,11,13,0,31)
   await spark.tick()
   assert.deepEqual(runs,[])
   Date.now=()=>Date.UTC(2026,11,13,0,30,59)
   await spark.tick()
   assert.deepEqual(runs,[id])
 }finally{Date.now=now;spark.chat.close();clean()}
})
test("扫码窗口绑定原会话、主人和票据，只允许短信阶段提交一次",async()=>{
 const {spark,clean}=tempSpark()
 const pool=new GatewayPool({spark},path.join(path.dirname(spark.file),"slots"))
 const {publicEncrypt}=await import("node:crypto")
 const args=["session","owner","ticket"]
 let calls=0
 try{
   const runner={loginStage:"qrcode",write:code=>{calls++;return code==="001234"}}
   pool.job={owner:args[0],operator:args[1],ticket:args[2],runner,expires:Date.now()+30000}
   await assert.rejects(pool.smsKey(...args))
   runner.loginStage="sms"
   const {pem}=await pool.smsKey(...args)
   const payload=publicEncrypt({key:pem,oaepHash:"sha256"},Buffer.from("001234")).toString("base64")
   for(let i=0;i<3;i++){
     const bad=[...args];bad[i]="bad"
     await assert.rejects(pool.submitSms(...bad,payload))
   }
   await assert.rejects(pool.submitSms(...args,"001234"))
   await assert.rejects(pool.submitSms(...args,"!".repeat(344)))
   assert.equal(calls,0)
   assert.deepEqual(await pool.submitSms(...args,payload),{ok:true})
   await assert.rejects(pool.submitSms(...args,payload))
   assert.equal(calls,1)
   assert.equal(pool.job.smsKeys,undefined)
   runner.loginStage="sms";pool.job.expires=0
   await assert.rejects(pool.smsKey(...args))
 }finally{spark.chat.close();clean()}
})

test("面板群聊经适配器使用群会话发送，群列表刷新后撤销旧群发送权限",async()=>{
 const {spark,clean}=tempSpark()
 const adapter=new JumpByteAdapter()
 const calls=[], id="7100000000000000046", group="76812368"
 let conversations=[{conv_id:group,conv_type:2,conv_short_id:"786",members:[]}]
 try{
   adapter.spark=spark
   const bot=adapter.makeBot(id,{ws:{readyState:1},closed:false,action:async(op,body)=>{
     if(op==="get_conversations")return {conversations}
     if(op==="send_text"){calls.push(body);return {server_msg_id:"119"}}
     return {}
   }},{state:"online"})
   bot.getMutualFriends=async()=>({friends:new Map()})
   spark.attach(bot)
   await spark.sync(id)
   await spark.sendGroup(id,"g:"+group,group,"text","样例")
   assert.equal(calls.length,1)
   assert.equal(calls[0].conv_id,group)
   assert.equal(calls[0].conv_short_id,"786")
   assert.equal(spark.history(id,"g:"+group).messages.length,1)
   conversations=[]
   await spark.sync(id,true)
   await assert.rejects(spark.sendGroup(id,"g:"+group,group,"text","样例"))
   assert.equal(calls.length,1)
 }finally{delete Bot[id];spark.chat.close();clean()}
})

const {Access}=await import("./Model/access.js")
const messageEntry=(name="AI-Chat",key="hl-ai-plugin")=>({
 name,key,priority:1,class:class {},plugin:{name,event:"message",accept(){},
 rule:[{reg:/^#助手$/,fnc:"helper"},{reg:/(?:)/,fnc:"handleMessage"}]}
})
function fixture(){
 const {spark,file,clean}=tempSpark()
 spark.attach(mockAccount("12",[]));spark.attach(mockAccount("13",[]))
 const loader={priority:[messageEntry(),messageEntry("其他","other")],candidates(){return this.priority}}
 const access=new Access(spark,loader)
 access.install()
 const row=access.view("12").catalog.find(r=>r.name==="AI-Chat")
 const msg={post_type:"message",message_type:"private",self_id:"12",user_id:friendUID,bot:{adapter:{id:"douyin"}}}
 const group={...msg,message_type:"group",group_id:friendUID}
 const deny={enabled:true,private:false,group:false,overrides:{}}
 return {spark,loader,file,access,msg,group,row,deny,close(){access.uninstall();spark.chat.close();clean()}}
}
test("限制仅指定私信可用，群聊同号、其他账号、QQ 及非消息事件隔离",async()=>{
 const {spark,loader,file,access,msg,group,row,deny,close}=fixture()
 try{
  const overrides={["p:"+friendUID]:true}
  const input={target:row.id,rev:0,policy:{...deny,overrides}}
  access.update("12",input)
  assert.equal(loader.candidates(msg).length,2)
  for(const e of [group,{...msg,user_id:"23"}])assert.deepEqual(loader.candidates(e).map(x=>x.name),["其他"])
  for(const e of [{...group,bot:{adapter:{id:"qq"}}},{...group,self_id:"13"},{...group,post_type:"notice"}])
    assert.equal(loader.candidates(e),loader.priority)
  assert.throws(()=>access.update("12",input))
  assert.throws(()=>access.update("12",{...input,rev:1,policy:{...deny,overrides:{["p:01"]:true}}}))
  assert.throws(()=>access.update("12",{...input,rev:1,target:"0".repeat(32)}))
  assert.equal(access.view("13").rev,0)
  const restored=new Spark(file)
  try{
   const copy=new Access(restored,loader)
   assert.equal(copy.filter(loader.priority,group).length,1)
  }finally{restored.chat.close()}
  access.update("12",{rev:1,target:row.id,remove:true})
  assert.equal(loader.candidates(group).length,2)
 }finally{close()}
})
test("单条正则按成员与群覆盖，不修改原数组，不按排序误绑定，整个包禁止优先",()=>{
 const {spark,loader,access,msg,group,row,deny,close}=fixture()
 try{
  const rule=row.rules.find(r=>r.method==="handleMessage")
  const overrides={["g:"+friendUID]:true,["m:"+friendUID+":"+friendUID]:false}
  access.update("12",{target:rule.id,rev:0,policy:{...deny,overrides}})
  assert.equal(loader.candidates(group)[0].plugin.rule.length,1)
  assert.equal(loader.candidates({...group,user_id:"44"})[0].plugin.rule.length,2)
  assert.equal(loader.candidates({...group,group_id:"44"})[0].plugin.rule.length,1)
  assert.equal(loader.priority[0].plugin.rule.length,2)
  loader.priority[0]=messageEntry()
  loader.priority[0].plugin.rule.reverse()
  assert.equal(loader.candidates(msg)[0].plugin.rule[0].fnc,"helper")
  access.update("12",{target:row.parent,rev:1,policy:deny})
  assert.equal(loader.candidates(group)[0].name,"其他")
  access.update("12",{target:row.parent,rev:2,policy:{...deny,enabled:false}})
  assert.equal(loader.candidates(group)[0].plugin.rule.length,1)
  spark.save=()=>{throw Error("模拟写盘失败")}
  assert.throws(()=>access.update("12",{rev:3,target:rule.id,remove:true}))
  assert.equal(loader.candidates(group)[0].plugin.rule.length,1)
 }finally{close()}
})
test("重复加载仅挂接一次，主人能私聊找回面板，普通人及群聊不能例外",()=>{
 const {spark,access,loader,msg,group,deny,close}=fixture()
 const replacement=new Access(spark,loader)
 try{
  const wrapped=loader.candidates
  loader.priority=[messageEntry("JumpByteAdapter","jumpbyte-plugin")]
  loader.priority[0].plugin.rule[0].fnc="Panel"
  const row=access.view("12").catalog.find(r=>r.name==="JumpByteAdapter")
  access.update("12",{target:row.id,rev:0,policy:deny})
  replacement.install();access.uninstall()
  assert.equal(loader.candidates,wrapped)
  assert.equal(loader.candidates({...msg,isMaster:true,msg:"#jp面板"})[0].plugin.rule.length,1)
  assert.equal(loader.candidates({...msg,isMaster:false,msg:"#jp面板"}).length,0)
  assert.equal(loader.candidates({...group,isMaster:true,msg:"#jp面板"}).length,0)
  replacement.uninstall()
  assert.notEqual(loader.candidates,wrapped)
 }finally{close()}
})
test("接入真实 JiuLi 加载器，按消息隔离候选项，正常匹配其他指令",async()=>{
 const {spark,msg,group,deny,close}=fixture()
 const {default:singleton}=await import("../../lib/plugins/loader.js")
 const loader=new singleton.constructor()
 const access=new Access(spark,loader)
 try{
  loader.priority=[messageEntry(),messageEntry("其他","other")]
  assert.ok(access.install())
  const ai=access.view("12").catalog.find(r=>r.name==="AI-Chat")
  access.update("12",{rev:0,target:ai.id,policy:{...deny,private:true}})
  assert.deepEqual(loader.candidates(group).map(x=>x.name),["其他"])
  assert.equal(loader.candidates(msg).length,2)
  assert.equal(loader.candidates({...msg,self_id:"13"}).length,2)
  const seen=[]
  for(const entry of loader.priority){
    entry.class=class {
      accept(e){seen.push(entry.name+" accept "+e.user_id)}
      helper(e){seen.push(entry.name+" helper "+e.user_id);return false}
      handleMessage(e){seen.push(entry.name+" message "+e.user_id);return false}
    }
  }
  // 在独立加载器运行真实分发流程，不访问聊天平台或框架计数服务。
  loader.pushCount=()=>{}
  loader.checkBlack=loader.checkLimit=()=>true
  loader.setLimit=()=>{}
  loader.dealEvent=e=>{e.only_reply_at=true}
  const deal=(e,user_id)=>loader.deal({...e,user_id,msg:"#助手",__replied:true})
  await Promise.all([deal(group,"66"),deal(msg,"77")])
  assert.ok(seen.includes("其他 helper 66"))
  assert.ok(!seen.some(v=>v.startsWith("AI-Chat")&&v.endsWith("66")))
  assert.ok(seen.includes("AI-Chat message 77"))
  access.update("12",{rev:1,target:ai.rules[0].id,policy:deny})
  await deal(msg,"88")
  assert.ok(!seen.includes("AI-Chat helper 88"))
  assert.ok(seen.includes("AI-Chat message 88"))
 }finally{access.uninstall();close()}
})


test("群提及生成框架 at 段和 AI 标记，保留原文，尊重真实长 UID",()=>{
 const bot=mockAccount("90071992547409988",[])
 bot.nickname="小助手"
 const old=Bot.em
 const group="70000000000000009"
 bot.gml.set(group,new Map([[friendUID,{nickname:"小助手2"}]]))
 let seen
 Bot.em=(name,data)=>{seen=data}
 const send=(text,more={})=>{
   bot.adapter.makeMessage(bot.gateway,{self_uid:bot.uin,is_group:true,conv_id:group,sender_id:"55",id:String(bot.history.next),text,...more})
   return seen
 }
 try{
   const event=send("@小助手 你好")
   assert.equal(event.atBot,true)
   assert.equal(event.atme,true)
   assert.equal(event.raw_message,"@小助手 你好")
   assert.equal(event.message[0].qq,bot.uin)
   assert.equal(event.message[1].text,"你好")
   assert.equal(send("问问@小助手 你好").atBot,true)
   assert.equal(send("@小助手2 你好").atBot,undefined)
   assert.equal(send("@小助手 你好",{mentioned_users:[friendUID]}).atBot,undefined)
   const byId=send("@别名 #摸摸",{proto:[{f:9,t:"message",v:[{f:1,v:"s:mentioned_users"},{f:2,v:bot.uin}]}]})
   assert.equal(byId.atBot,true)
   assert.equal(byId.message[1].text,"#摸摸")
   assert.equal(send("hello",{proto:[{f:8,t:"string",v:'{"at_user_list":[{"uid":'+bot.uin+'}]}'}]}).atBot,true)
   bot.gml.get(group).set("22",{nickname:"小助手"})
   assert.equal(send("@小助手 你好").atBot,undefined)
   assert.equal(send("你好",{proto:[{f:9,t:"message",v:[{f:1,v:"ref_msg"},{f:2,v:'{"mentioned_users":["'+bot.uin+'"]}'}]}]}).atBot,undefined)
 }finally{Bot.em=old}
})

test("定时和手动共用标记，智能跳过可关闭，未确认不重发，推送不走随机账号",async()=>{
 const {spark,clean}=tempSpark(),sends=[],pushes=[]
 const old=Bot.bots,id="500"
 const bot=mockAccount(id,sends)
 try{
   Bot.bots={qq01:{adapter:{id:"QQ"},pickFriend:user=>({sendMsg:async msg=>{pushes.push({user,msg});return {message_id:"1"}}})}}
   spark.attach(bot);await spark.sync(id)
   const plan={enabled:false,time:"08:30",ids:[friendUID],rev:0,mode:"text",text:"测试"}
   const push={enabled:true,onlyIssues:false,bot:"qq01",user:"1234567890987654321"}
   assert.throws(()=>spark.configure(id,{...plan,push:{...push,bot:"missing"}}))
   spark.configure(id,{...plan,push})
   await assert.rejects(spark.run(id))
   const first=await spark.run(id,true)
   assert.equal(first.sent,1);assert.equal(first.push,"已推送")
   assert.equal(pushes[0].user,push.user)
   assert.ok(!pushes[0].msg.includes(friendUID))
   assert.equal((await spark.run(id,true)).done,1)
   spark.configure(id,{...plan,enabled:true,rev:1,smartSkip:false,push:{...push,onlyIssues:true}})
   assert.equal((await spark.run(id,true)).sent,1)
   assert.equal((await spark.run(id)).done,1)
   assert.equal(pushes.length,2)
   spark.mark(id,friendUID,clock().day,"待确认")
   assert.equal((await spark.run(id,true)).pending,1)
   assert.equal(pushes.length,3)
   delete Bot.bots.qq01
   assert.equal((await spark.run(id,true)).push,"推送账号不可用")
   assert.equal(sends.length,2)
 }finally{Bot.bots=old;spark.chat.close();clean()}
})

test("智能跳过只认本人私信中有回执的原生续火花，按天和 UID 隔离",async()=>{
 const {spark,clean}=tempSpark(),sends=[],id="600"
 try{
   spark.attach(mockAccount(id,sends));await spark.sync(id)
   spark.configure(id,{enabled:false,time:"08:30",ids:[friendUID],rev:0,mode:"text",text:"测试"})
   const item={kind:"image",mine:true,text:"[表情:续火花]",mid:"27"}
   spark.capture(id,friendUID,{...item,mine:false,mid:"25"})
   spark.capture(id,friendUID,{...item,text:"[图片]",mid:"26"})
   spark.capture(id,"g:"+friendUID,item)
   assert.equal(spark.sentFlame(id,friendUID,clock().day),false)
   spark.capture(id,friendUID,item)
   assert.equal(spark.sentFlame(id,friendUID,"2000-01-01"),false)
   assert.equal((await spark.run(id,true)).done,1)
   assert.equal(spark.summary(id).sent,1)
   assert.equal(sends.length,0)
 }finally{spark.chat.close();clean()}
})

const flameSample=(name,ttl=3600)=>({asface:true,summary:"续火花",
 url:`https://a.douyinpic.com/${name}?x-expires=${Math.floor(Date.now()/1000)+ttl}`})
test("旧表情自动共享，专属优先，定时、手动和会话发送保留发送账号",async()=>{
 const {spark,file,clean}=tempSpark(),sent=[]
 const a=flameSample("a"),b=flameSample("b",7200)
 try{
   for(const id of ["71","72","73","74"]){
     const bot=mockAccount(id,[]),chat=bot.pickFriend(friendUID)
     chat.sendEmoji=async(url,name)=>({server_msg_id:String(sent.push([id,url,name]))})
     bot.pickFriend=()=>chat
     spark.attach(bot);await spark.sync(id)
   }
   spark.sticker("71",a);spark.sticker("72",b)
   assert.equal(spark.summary("73").emojiSource,"shared")
   assert.equal(spark.summary("73").expiry,spark.db.emoji["72"].expiry)
   assert.equal(spark.summary("71").emojiSource,"own")
   assert.equal(spark.db.emoji["73"],undefined)
   for(const id of ["71","73","74"]){
     spark.configure(id,{enabled:true,time:"00:00",ids:[friendUID],rev:0,mode:"emoji",text:""})
     assert.equal((await spark.run(id,id==="74")).sent,1)
   }
   await spark.send("73",friendUID,"emoji")
   assert.deepEqual(sent,[["71",a.url,"续火花"],["73",b.url,"续火花"],["74",b.url,"续火花"],["73",b.url,"续火花"]])
   const next=new Spark(file)
   try{
     next.attach(mockAccount("75",[]))
     assert.equal(next.validateMedia("75",{mode:"emoji"}),b.url)
     assert.equal(next.plan("75").targets.length,0)
   }finally{next.chat.close()}
 }finally{spark.chat.close();clean()}
})
test("指定共享账号跟随更新，过期切换，关闭持久化，写入失败回滚",()=>{
 const {spark,file,clean}=tempSpark(),mode={mode:"emoji"}
 try{
   for(const id of ["71","72","73"])spark.attach(mockAccount(id,[]))
   const a=flameSample("a"),b=flameSample("b",7200),c=flameSample("new")
   spark.sticker("71",a);spark.sticker("72",b)
   spark.setEmojiShare({source:"71",rev:0})
   assert.equal(spark.validateMedia("73",mode),a.url)
   assert.equal(spark.validateMedia("72",mode),b.url)
   spark.sticker("71",c)
   assert.equal(spark.validateMedia("73",mode),c.url)
   assert.throws(()=>spark.sticker("71",flameSample("expired",-60)))
   spark.db.emoji["71"].expiry=1
   assert.equal(spark.validateMedia("71",mode),b.url)
   assert.equal(spark.validateMedia("73",mode),b.url)
   assert.equal(spark.summary("71").ownExpired,true)
   spark.setEmojiShare({source:"off",rev:1})
   const next=new Spark(file)
   try{
     assert.throws(()=>next.validateMedia("73",mode))
     assert.equal(next.validateMedia("72",mode),b.url)
     next.save=()=>{throw Error("full")}
     assert.throws(()=>next.setEmojiShare({source:"auto",rev:2}),/full/)
     assert.equal(next.sharedEmoji().source,"off")
   }finally{next.chat.close()}
   spark.setEmojiShare({source:"auto",rev:2})
   spark.db.emoji["72"].expiry=1
   assert.equal(spark.summary("73").emojiSource,"expired")
   assert.equal(spark.summary("73").hasEmoji,false)
   assert.throws(()=>spark.validateMedia("73",mode))
 }finally{spark.chat.close();clean()}
})
test("共享恢复仅解除缺少表情的定时暂停，保留其他异常",async()=>{
 const {spark,clean}=tempSpark(),runs=[]
 try{
   for(const id of ["71","72","73"])spark.attach(mockAccount(id,[]))
   spark.sticker("71",flameSample("a"))
   for(const id of ["72","73"]){
     await spark.sync(id)
     spark.configure(id,{enabled:true,time:"00:00",ids:[friendUID],rev:0,mode:"emoji",text:""})
   }
   spark.setEmojiShare({source:"off",rev:0})
   assert.ok((await spark.run("72")).error)
   spark.db.halted["73"]={day:clock().day,rev:1,missingEmoji:false}
   spark.run=async id=>runs.push(id)
   await spark.tick();assert.equal(runs.length,0)
   spark.setEmojiShare({source:"auto",rev:1})
   await spark.tick();assert.deepEqual(runs,["72"])
 }finally{spark.chat.close();clean()}
})
test("仅全账号面板可管理共享来源，单账号不返回来源身份或素材地址",async()=>{
 const {spark,clean}=tempSpark(),app=express(),panel=installPanel(app,spark)
 const server=app.listen(0,"127.0.0.1")
 try{
   await new Promise(r=>server.once("listening",r))
   const post=(op,body,token)=>fetch(`http://127.0.0.1:${server.address().port}/jumpbyte/api/${op}`,{
     method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify(body)})
   const login=async scope=>(await (await post("login",{ticket:panel.issue(scope).split("#")[1]})).json()).token
   const scoped=await login("72"),admin=await login("")
   spark.attach(mockAccount("71",[]));spark.attach(mockAccount("72",[]))
   spark.sticker("71",flameSample("private-url"))
   const view=await (await post("accounts",{},scoped)).json()
   assert.equal(view.emojiShare,null);assert.equal(view.accounts[0].emojiSource,"shared")
   assert.doesNotMatch(JSON.stringify(view),/private-url|测试账号71/)
   const update=(source,token=admin)=>post("emoji-share",{source,rev:0},token)
   assert.equal((await update("off",scoped)).status,400)
   for(const bad of ["72","__proto__","99",{},null])assert.equal((await update(bad)).status,400)
   assert.equal((await update("71")).status,200)
   assert.equal((await update("off")).status,400)
   const result=await (await post("accounts",{},admin)).json()
   assert.deepEqual(result.emojiShare,{source:"71",active:"71",rev:1})
   assert.doesNotMatch(JSON.stringify(result),/private-url/)
 }finally{server.close();panel.close();clean()}
})

test("定时素材过期会报告一次，更新素材后可恢复",async()=>{
 const {spark,clean}=tempSpark(),id="611"
 try{
   spark.attach(mockAccount(id,[]));await spark.sync(id)
   const emoji={asface:true,summary:"续火花",url:"https://a.douyinpic.com/fire"}
   spark.sticker(id,emoji)
   spark.configure(id,{enabled:true,time:"00:00",ids:[friendUID],rev:0,mode:"emoji",text:""})
   spark.db.emoji[id].expiry=1
   const r=await spark.run(id)
   assert.ok(r.error);assert.equal(r.left,1)
   let runs=0
   spark.run=async()=>runs++
   await spark.tick();assert.equal(runs,0)
   spark.sticker(id,emoji)
   await spark.tick();assert.equal(runs,1)
 }finally{spark.chat.close();clean()}
})

test("主人图片帮助和多账号状态，一键续火只操作明确目标",async()=>{
 const {spark,clean}=tempSpark(),sends=[]
 const old=Bot.adapter, prev=Bot.express,live=new JumpByteAdapter()
 live.spark=spark;Bot.adapter=[live];Bot.express=express()
 try{
   for(const id of ["621","622"])spark.attach(mockAccount(id,sends))
   await spark.sync("621")
   spark.configure("621",{enabled:false,time:"08:30",ids:[friendUID],rev:0,mode:"text",text:"测试"})
   const {JumpByteAdapterPlugin}=await import("./index.js?hot_test=cards")
   const plugin=new JumpByteAdapterPlugin()
   let reply
   const e={isMaster:true,msg:"#jp续火状态",reply:m=>{reply=m;return true}}
   for(const cmd of ["Help","SparkCommand"]){
     await plugin[cmd](e)
     assert.ok(reply.privateRecord)
     assert.equal(reply.file.subarray(1,4).toString(),"PNG")
   }
   e.msg="#jp一键续火"
   await plugin.SparkCommand(e);assert.match(reply,/多个账号/)
   e.bot=spark.account("622");e.self_id="622";e.msg="#jp一键续火 621"
   await plugin.SparkCommand(e);assert.match(reply,/没有匹配/)
   assert.equal(sends.length,0)
   e.bot=spark.account("621");e.self_id="621"
   await plugin.SparkCommand(e)
   assert.match(reply,/已提交/)
   for(let i=0;i<10&&spark.busy.size;i++)await new Promise(resolve=>setImmediate(resolve))
   assert.deepEqual(sends,[["621",friendUID]])
 }finally{live.panel?.retire();spark.chat.close();clean();Bot.adapter=old;Bot.express=prev}
})


const {Stickers,cloudPages}=await import("./Model/stickers.js")
test("只认抖音自定义表情页，分页与长 ID 去重，拒绝空响应、推荐和残缺页",async()=>{
 const item={display_name:"笑",id_str:friendUID,animate_url:{url_list:["https://a.douyinpic.com/hello.gif"]}}
 const page={status_code:0,custom_sticker_page_list:{resources:[item],is_completed:false,next_cursor:30}}
 const end={status_code:0,custom_sticker_page_list:{resources:[item],is_completed:true}}
 const calls=[]
 const entries=await cloudPages(async c=>{calls.push(c);return c==="0"?page:end})
 assert.deepEqual(calls,["0","30"])
 assert.equal(entries.length,1)
 assert.equal(entries[0].url,item.animate_url.url_list[0])
 for(const v of [null,{status_code:0,stickers:{resources:[item]}},page,
   {status_code:0,custom_sticker_page_list:{resources:[],is_completed:true,total_counts:5}}]){
    await assert.rejects(cloudPages(async()=>v))
 }
})
test("表情库按账号和消息归属隔离，原图去重、重载、删除和过期回退",async()=>{
 const {file,spark,clean}=tempSpark()
 const sharp=(await import("sharp")).default
 const png=await sharp({create:{width:100,height:55,channels:3,background:"red"}}).png().toBuffer()
 const backup=globalThis.fetch
 const id="882",two="883",peer=friendUID
 try{
   spark.attach(mockAccount(id,[]));spark.attach(mockAccount(two,[]))
   const s=new Stickers(spark)
   const row={kind:"image",mine:false,text:"[图片]",mid:"1"}
   spark.capture(id,peer,row)
   const n=spark.chat.list(id,peer).messages[0].seq
   let calls=0
   spark.media=async()=>{calls++;return {body:png}}
   await assert.rejects(s.save(two,{peer,seq:n}))
   await assert.rejects(s.save(id,{peer:"g:123",seq:n}))
   assert.equal(calls,0)
   const result=await s.save(id,{peer,seq:n})
   const key=result.saved[0].key
   assert.equal((await s.save(id,{},png)).saved.length,1)
   assert.deepEqual(s.payload(id,key).file,png)
   assert.equal((await sharp(s.thumb(id,key)).metadata()).format,"webp")
   assert.throws(()=>s.thumb(two,key))
   assert.throws(()=>s.payload(two,key))
   assert.equal(s.remove(two,key).saved.length,0)
   await assert.rejects(s.save(id,{},Buffer.from("<svg/>")))
   await assert.rejects(s.save(id,{},Buffer.alloc(5*1024*1024+1)))
   const url="https://p1.douyinpic.com/s.png"
   spark.capture(id,peer,{...row,mid:"2",media:url,text:"[表情:微笑]"})
   const recent=s.list(id).recent[0]
   assert.equal(recent.name,"微笑")
   assert.throws(()=>s.get(two,recent.key))
   globalThis.fetch=async link=>{assert.equal(link,url);return new Response(png)}
   await s.save(id,{key:recent.key})
   const native=s.payload(id,key)
   assert.equal(native.mode,"sticker")
   assert.equal(native.file.options.height,55)
   spark.chat.db.prepare("UPDATE panel_stickers SET url=? WHERE account=?").run(url+"?x-expires=1",id)
   assert.equal(s.payload(id,key).mode,"image")
   const next=new Spark(file)
   try{
     const restored=new Stickers(next)
     assert.deepEqual(restored.payload(id,key).file,png)
     assert.equal(restored.remove(id,key).saved.length,0)
   }finally{next.chat.close()}
 }finally{globalThis.fetch=backup;spark.chat.close();clean()}
})
test("同步失败保留上次抖音收藏，原生表情走 sendEmoji 且群号须确认",async()=>{
 const {spark,clean}=tempSpark()
 const id="884",peer=friendUID,sends=[]
 try{
   const bot=mockAccount(id,sends)
   spark.attach(bot);await spark.sync(id)
   const key="c"+"9".repeat(64)
   const row={key,name:"表情",url:"https://a.douyinpic.com/1.png",type:"png"}
   const s=new Stickers(spark,async()=>[row])
   await s.sync(id)
   s.cloud=async()=>{throw Error("blocked")}
   await assert.rejects(s.sync(id))
   assert.equal(s.list(id).cloud[0].key,key)
   assert.throws(()=>s.remove(id,key))
   const {mode,file}=s.payload(id,key)
   await spark.send(id,peer,mode,"",file)
   assert.deepEqual(sends,[[id,peer]])
   assert.equal(spark.chat.list(id,peer).messages[0].media,row.url)
   bot.gl.set("123",{conv_id:"123"});bot.panelGroups=new Set(["123"])
   bot.pickGroup=()=>({bot,group_id:"123",conv_id:"123",sendEmoji:async u=>{assert.equal(u,row.url);return {server_msg_id:"99"}}})
   await assert.rejects(spark.sendGroup(id,"g:123","124",mode,"",file))
   await spark.sendGroup(id,"g:123","123",mode,"",file)
   assert.equal(spark.chat.list(id,"g:123").messages[0].media,row.url)
 }finally{spark.chat.close();clean()}
})


const {panelAddresses,deliverPanel,lanOrigin}=await import("./Model/panel-delivery.js")
const fakeInterfaces=()=>({
  WLAN:[{address:"192.168.3.4"},{address:"fd00::1"},{address:"10.0.0.9",internal:true}],
  eth0:[{address:"192.168.3.4"},{address:"172.17.5.5"},{address:"172.32.0.1"},{address:"203.0.113.1"}],
  "vEthernet (WSL)":[{address:"172.21.0.1"}],docker0:[{address:"172.30.0.1"}],
})
const addresses=()=>panelAddresses("",{address:"::",port:1721},fakeInterfaces)
test("面板按实际监听地址生成去重的本机和内网链接，显式外部配置优先",()=>{
  assert.deepEqual(addresses().map(x=>x.origin),["http://127.0.0.1:1721","http://192.168.3.4:1721","http://172.17.5.5:1721"])
  assert.equal(panelAddresses("",{address:"127.0.0.1",port:80},fakeInterfaces).length,1)
  assert.equal(panelAddresses("",{address:"192.168.3.4",port:80},fakeInterfaces)[0].origin,"http://192.168.3.4")
  assert.deepEqual(panelAddresses("https://panel.example.com",null,fakeInterfaces).map(x=>x.origin),["https://panel.example.com"])
  const socket={localAddress:"::ffff:192.168.3.4",localPort:1721,remoteAddress:"::ffff:192.168.3.8"}
  assert.equal(lanOrigin(socket,"192.168.3.4:1721"),"http://192.168.3.4:1721")
  assert.equal(lanOrigin(socket,"192.168.3.9:1721"),undefined)
  assert.equal(lanOrigin({...socket,remoteAddress:"203.0.113.9"},"192.168.3.4:1721"),undefined)
})
test("群聊和私聊面板只私发给触发主人，错号拒发，失败只撤销本次入口",async()=>{
  const {spark,clean}=tempSpark()
  const app=express(),panel=installPanel(app,spark)
  const server=app.listen(0,"127.0.0.1")
  await new Promise(r=>server.once("listening",r))
  const post=ticket=>fetch("http://127.0.0.1:"+server.address().port+"/jumpbyte/api/login",
    {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ticket})})
  const sends=[],targets=[],group=[]
  const e={msg:"#jp面板",self_id:"163",user_id:"765",isGroup:true,isMaster:true,group_id:"90",
    reply:m=>group.push(m),group:{sendMsg:m=>group.push(m)},bot:{adapter:{id:"QQ"},uin:163,
      pickFriend:id=>{targets.push(id);return {user_id:id,sendMsg:m=>{sends.push(m);return {message_id:1}}}}}}
  try{
    const run=()=>deliverPanel(e,panel,"owner","",addresses)
    e.isMaster=false;await run()
    assert.equal(targets.length,0)
    e.isMaster=true;await run()
    assert.deepEqual(targets,["765"])
    assert.equal(sends.length,1)
    const card=sends[0]
    assert.equal(card.type,"node")
    assert.equal(card.data.length,4)
    const keys=card.data.slice(1).map(n=>n.message.split("#")[1])
    assert.equal(new Set(keys).size,1)
    assert.equal((await post(keys[0])).status,200)
    assert.equal((await post(keys[1])).status,401)
    e.isGroup=false;delete e.group_id
    await run()
    assert.equal(sends[1].type,"node")
    e.bot.pickFriend=()=>({user_id:"other",sendMsg:m=>sends.push(m)})
    await run()
    assert.equal(sends.length,2)
    let failed
    e.bot.pickFriend=()=>({sendMsg:m=>{failed=m.data[1].message.split("#")[1];throw Error("拒收")}})
    await run()
    assert.equal((await post(failed)).status,401)
    assert.equal(group.length,0)
  }finally{server.close();panel.close();clean()}
})
test("抖音群聊主人私信不使用机器人自聊中转，面板账号范围和注销一致",async()=>{
  const {spark,clean}=tempSpark()
  const live=new JumpByteAdapter(),old=Bot.adapter,prev=Bot.express,backup=Bot.server
  const bot=mockAccount("76",[]),sent=[]
  spark.attach(bot)
  live.spark=spark;Bot.adapter=[live];Bot.express=express()
  Bot.server={address:()=>({address:"127.0.0.1",port:1721})}
  const event={bot,isMaster:true,isGroup:true,msg:"#jp面板",self_id:"76",user_id:friendUID,group_id:"891",reply:()=>assert.fail("不应调用群回复")}
  try{
    const {JumpByteAdapterPlugin}=await import("./index.js?hot_test=panel_delivery")
    const plugin=new JumpByteAdapterPlugin()
    const before=live.panel.issue
    let scope,owner,revoked
    live.panel.issue=(s,o,l)=>{scope=s;owner=o;return before(s,o,l)}
    live.panel.revoke=o=>revoked=o
    bot.pickFriend=uid=>({user_id:uid,conv_id:"0:1:76:"+uid,sendMsg:async m=>{sent.push(m);return {server_msg_id:"67"}}})
    await plugin.Panel({...event,isMaster:false})
    assert.equal(sent.length,0)
    await plugin.Panel(event)
    assert.equal(scope,"76")
    assert.equal(typeof sent[0],"string")
    assert.match(sent[0],/127\.0\.0\.1:1721\/jumpbyte\/#/)
    await plugin.Panel({...event,msg:"#jp面板下线",isGroup:false,group_id:undefined})
    assert.equal(revoked,owner)
    assert.equal(sent.length,2)
  }finally{Bot.adapter=old;Bot.express=prev;Bot.server=backup;live.panel?.retire();spark.chat.close();clean()}
})
test("内网入口仅限签发地址和同源，登录后绑定终端，注销立即关闭",async()=>{
  const {spark,clean}=tempSpark(),app=express()
  const host="192.168.3.4:1721",origin="http://"+host
  // 用本机测试服务器模拟 LAN 的 TCP 对端，不向真实网卡发请求。
  let client="192.168.3.7"
  app.use((req,res,next)=>{
    Object.defineProperties(req.socket,{
      localAddress:{configurable:true,value:"192.168.3.4"},
      localPort:{configurable:true,value:1721},
      remoteAddress:{configurable:true,value:client},
    })
    req.headers.host=host
    next()
  })
  const panel=installPanel(app,spark),server=app.listen(0,"127.0.0.1")
  await new Promise(r=>server.once("listening",r))
  const base="http://127.0.0.1:"+server.address().port+"/jumpbyte/"
  const post=(op,ticket,token,source=origin)=>fetch(base+"api/"+op,{method:"POST",
    headers:{"Content-Type":"application/json",Origin:source,Authorization:"Bearer "+token},
    body:JSON.stringify({ticket})})
  try{
    assert.equal((await fetch(base)).status,404)
    const other=panel.issue(undefined,"other").split("#")[1]
    const ticket=panel.issue(undefined,"me",[origin]).split("#")[1]
    assert.equal((await fetch(base)).status,200)
    assert.equal((await post("login",other)).status,401)
    assert.equal((await post("login",ticket,null,"https://other.example")).status,403)
    const {token}=await (await post("login",ticket)).json()
    assert.ok(token)
    assert.equal((await post("session",null,token)).status,200)
    client="192.168.3.8"
    assert.equal((await post("session",null,token)).status,401)
    client="192.168.3.7"
    panel.revoke("me")
    assert.equal((await fetch(base)).status,404)
  }finally{server.close();panel.close();clean()}
})

test("私信关系只依据互关列表，火花过期和查询失败时不沿用旧结果",async()=>{
 const {spark,clean}=tempSpark(),id="84",bot=mockAccount(id,[])
 try{
   spark.attach(bot)
   const item=bot.fl.get(friendUID)
   item.flame={days:326,state:1,until:Math.floor(Date.now()/1000)+300}
   const read=async()=>{await spark.sync(id,true);return spark.details(id).peers[0]}
   assert.equal((await read()).relation,"未在互关名单")
   assert.equal((await read()).flame.days,326)
   bot.getMutualFriends=async()=>({friends:bot.fl,partial:true})
   assert.equal((await read()).relation,"已互关")
   item.flame.until=1
   assert.equal((await read()).flame,undefined)
   bot.getMutualFriends=async()=>({friends:new Map(),partial:true})
   assert.equal((await read()).relation,"互关未确认")
   bot.getMutualFriends=async()=>{throw Error("offline")}
   assert.equal((await read()).relation,"互关未确认")
 }finally{spark.chat.close();clean()}
})

test("七种火花标识只读查询",async()=>{
 const {flameInfo}=await import("./Model/flame-info.js")
 const {spark,clean,file}=tempSpark(),id="85",peer=friendUID,bot=mockAccount(id,[])
 const orig=globalThis.fetch
 try{
  spark.attach(bot);bot.fl.get(peer).conv_short_id="90071992547409988"
  bot.adapter.uploadDir=()=>path.dirname(file)
  fsTest.writeFileSync(path.join(path.dirname(file),"cookie.json"),JSON.stringify({uid:id,cookie:"mock"}))
  let key
  globalThis.fetch=async(url,opt)=>{
    assert.equal(url.origin,"https://api.amemv.com")
    assert.equal(url.searchParams.get("aid"),"1128")
    assert.equal(url.searchParams.get("version_code"),"410401")
    assert.equal(opt.method,"GET")
    assert.equal(url.pathname,"/aweme/v1/im_communication/flame_achieve/get/")
    assert.equal(url.searchParams.get("conversation_short_id"),"90071992547409988")
    return Response.json({status_code:0,relation_cfg:{relation_flame_info:{relation_key:key}}})
  }
  for(const [k,badge] of Object.entries({normal:"默认",couple:"伴侣",bosom:"姐妹",mate:"兄弟",family:"家人",soulmate:"死党",hihi_exclusive:"多闪专属",other:""})){
    key=k
    assert.deepEqual(await flameInfo(spark,{id,peer}),{badge})
  }
 }finally{globalThis.fetch=orig;spark.chat.close();clean()}
})

// ---------------- 跑 ----------------
test("QQBot 主人私聊使用原消息回复，失败撤销，群聊不回传",async()=>{
  const sent=[],cancel=[]
  const panel={issue:()=>"/jumpbyte/#mock",cancelIssue:p=>cancel.push(p),revoke:()=>sent.push("revoke")}
  const e={msg:"#jp面板",self_id:"163",user_id:"163:abc",isMaster:true,platform:"QQ-private",
    message_type:"private",bot:{adapter:{id:"QQBot"},uin:"163",pickFriend:()=>({user_id:"abc",sendMsg:()=>assert.fail()})},
    reply:m=>{sent.push(m);return {message_id:"ok"}}}
  const run=()=>deliverPanel(e,panel,"owner","https://example.org",()=>[{origin:"https://example.org",label:"入口"}])
  await run()
  assert.equal(sent.length,1)
  assert.ok(sent[0].includes("https://example.org/jumpbyte/#mock"))
  e.group_id="123";await run();delete e.group_id
  e.message_type="group";await run();e.message_type="private"
  e.isMaster=false;await run();e.isMaster=true
  assert.equal(sent.length,1)
  e.msg="#jp面板下线";await run()
  assert.equal(sent[1],"revoke")
  e.msg="#jp面板";e.reply=()=>false;await run()
  assert.deepEqual(cancel,["/jumpbyte/#mock"])
})

const qqReports=await import("./Model/spark-report.js?qq=1")
test("QQBot 私聊绑定仅主人可用，多账号指定 UID，保留暂停标记与仅异常选项",()=>{
 const old=Bot.bots,{spark,clean,file}=tempSpark()
 try{
   const bot={uin:"71",adapter:{id:"QQBot",sep:":"},pickFriend:()=>{}}
   Bot.bots={"71":bot}
   const e={self_id:"71",bot,message_type:"private",sender:{raw_user_id:"AB123"},user_id:"71:AB123",isMaster:true}
   spark.attach(mockAccount("601",[]));spark.attach(mockAccount("602",[]))
   const bind=(data,id)=>qqReports.bindQQ(spark,data,id)
   assert.equal(bind({...e,isMaster:false},"601"),false)
   assert.equal(bind({...e,group_id:"90"},"601"),false)
   assert.match(bind(e),/指定/)
   assert.equal(spark.plan("601").push,undefined)
   spark.db.halted={"601":{rev:0}}
   spark.db.plans["601"]={...spark.plan("601"),push:{onlyIssues:true}}
   assert.match(bind(e,"601"),/已绑定/)
   assert.equal(spark.db.halted["601"].rev,1)
   assert.deepEqual(JSON.parse(fsTest.readFileSync(file)).plans["601"].push,{bot:"71",user:"AB123",enabled:true,onlyIssues:true})
   assert.equal(spark.plan("602").push,undefined)
   spark.save=()=>{throw Error()}
   assert.match(bind(e,"601"),/保存失败/)
   assert.equal(spark.plan("601").rev,1)
   assert.equal(spark.db.halted["601"].rev,1)
 }finally{Bot.bots=old;spark.chat.close();clean()}
})
test("QQBot 推送校验应用前缀、私聊目标和回执，测试不受仅异常开关影响",async()=>{
 const old=Bot.bots,sends=[]
 try{
   let reply={message_id:["ok"],error:[]}
   const bot={uin:"71",adapter:{id:"QQBot",sep:"|"},pickFriend:user=>({user_id:user,sendMsg:msg=>{sends.push([user,msg]);return reply}})}
   Bot.bots={"71":bot}
   const opt=user=>qqReports.pushOptions({bot:"71",user,enabled:true,onlyIssues:true},null,assert.ok)
   for(const sep of [":","\uf03a","|"])assert.equal(opt("71"+sep+"AB123").user,"AB123")
   assert.throws(()=>opt("72:AB123"))
   assert.throws(()=>opt("qg_123"))
   const push=opt("71:AB123")
   const send=test=>qqReports.notifyResult("601",{},push,test)
   assert.equal(await send(false),"无异常")
   assert.equal(await send(true),"已推送")
   assert.match(sends[0][1],/测试/)
   assert.equal(sends[0][0],"AB123")
   push.onlyIssues=false
   assert.equal(await send(false),"已推送")
   assert.match(sends[1][1],/抖音续火/)
   bot.adapter.sendFriendMsg=(data,text)=>{
     assert.equal(data.user_id,"AB123")
     assert.equal(data.toQQBotMD,false)
     assert.match(data.logFnc,/SparkReport/)
     sends.push([data.user_id,text])
     return reply
   }
   reply={message_id:[],error:[]}
   assert.match(await send(false),/未返回消息 ID/)
   reply={message_id:[],error:[{code:40001,message:"secret"}]}
   assert.equal(await send(false),"推送失败 · 平台错误码 40001")
   bot.pickFriend=()=>({user_id:"other",sendMsg:()=>sends.push("wrong")})
   assert.match(await send(true),/不匹配/)
   assert.equal(sends.length,4)
 }finally{Bot.bots=old}
})

let failed = 0
for (const [name, fn] of tests) {
  try {
    await fn()
    console.log(`  ✓ ${name}`)
  } catch (err) {
    failed++
    console.log(`  ✗ ${name}\n    ${err.message}`)
  }
}
console.log(`\n${tests.length - failed}/${tests.length} 通过`)
process.exit(failed ? 1 : 0)
