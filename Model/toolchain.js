/**
 * Go 工具链：检测系统 go，缺失或版本不够就装一份便携版到插件数据目录
 *
 * 网关是 Go 写的，编译它需要 Go 工具链。但让用户「先去装个 Go」等于把一半的部署工作
 * 推回去了，所以这里自己解决：
 *
 *   1. 先找系统 go。找到且版本 >= go.mod 要求就直接用，不重复下载 60 多 MB。
 *   2. 没有就下载官方 archive 解压到 `<数据目录>/go`。**不写系统环境变量、不改注册表、
 *      不动 PATH** —— 只在 spawn 子进程时把 GOROOT/PATH 塞进那次调用的 env。
 *      这样卸载就是删目录，也不会和用户自己以后装的 Go 打架。
 *
 * ## 下载源与校验和的分工
 *
 * 校验和只认官方 `https://golang.google.cn/dl/?mode=json`（该域名是 Go 官方给中国大陆的
 * 镜像站，内容与 go.dev 同源），下载体则优先走速度快的国内镜像。镜像快但不该被信任，
 * 官方 JSON 给出权威 sha256 —— 两者组合起来既快又不牺牲完整性校验。
 * 校验不过一律删文件报错，绝不拿一个来源不明的压缩包去解压执行。
 */
import fs from "node:fs/promises"
import { createWriteStream } from "node:fs"
import { createHash } from "node:crypto"
import { pipeline } from "node:stream/promises"
import { Readable } from "node:stream"
import path from "node:path"

/** 官方版本清单，带每个 archive 的权威 sha256 */
const VERSION_API = "https://golang.google.cn/dl/?mode=json"

/**
 * 下载源。`{file}` 占位替换成 `go1.25.9.windows-amd64.zip` 这样的文件名。
 * 顺序即优先级：先国内镜像，失败回落官方（官方会 302 到 dl.google.com）。
 */
const MIRRORS = [
  "https://mirrors.aliyun.com/golang/{file}",
  "https://golang.google.cn/dl/{file}",
]

/**
 * 拉不到版本清单时的兜底版本。写死版本号也必须写死校验和 ——
 * 没有权威校验和的下载不如不做。
 */
const FALLBACK = {
  version: "go1.25.9",
  sha256: {
    "windows-amd64": "a7a710e225467b34e9e09fb432b829c86c9b2da5821ee5418f7eb2e8ae1a22cc",
    "windows-arm64": "33cd73cf1b3ceee655ef71bc96e94006c02ae3c617fdd67ac9be3dfae3957449",
    "linux-amd64": "00859d7bd6defe8bf84d9db9e57b9a4467b2887c18cd93ae7460e713db774bc1",
    "linux-arm64": "ec342e7389b7f489564ed5463c63b16cf8040023dabc7861256677165a8c0e2b",
    "darwin-amd64": "92cb78fba4796e218c1accb0ea0a214ef2094c382049a244ad6505505d015fbe",
    "darwin-arm64": "9528be7329b9770631a6bd09ca2f3a73ed7332bec01d87435e75e92d8f130363",
  },
}

/** 插件的数据目录。放在 `data/` 下是因为该目录已被 `data/.gitignore` 整个忽略，
 *  几十 MB 的工具链与二进制不会污染 git status，也符合框架「data 存运行时产物」的惯例。 */
export const DATA_DIR = path.join("data", "jumpbyte")
/** 便携 Go 的解压位置。archive 内自带顶层 `go/`，所以解压到 DATA_DIR 即得此路径 */
export const GO_DIR = path.join(DATA_DIR, "go")

/** go 可执行文件名（Windows 带 .exe） */
const GO_EXE = process.platform === "win32" ? "go.exe" : "go"

/**
 * 当前平台在 Go 发布命名里的 `os-arch`，如 `windows-amd64`。
 * 只覆盖 Go 官方发布的组合；32 位与其他架构会在 install 时报「无官方构建」。
 */
export function platformKey() {
  const os = { win32: "windows", linux: "linux", darwin: "darwin" }[process.platform]
  const arch = { x64: "amd64", arm64: "arm64" }[process.arch]
  return os && arch ? `${os}-${arch}` : undefined
}

/** archive 后缀：Windows 是 zip，其余是 tar.gz */
const archiveExt = () => (process.platform === "win32" ? "zip" : "tar.gz")

/** `go1.25.9` / `go1.25` / `1.25.0` → `[1, 25, 9]`，无法识别返回 undefined */
export function parseVersion(str) {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(str || ""))
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] || 0)] : undefined
}

/** a >= b（三段版本号逐位比较） */
export function versionGte(a, b) {
  const [x, y] = [parseVersion(a), parseVersion(b)]
  if (!x || !y) return false
  for (let i = 0; i < 3; i++) {
    if (x[i] > y[i]) return true
    if (x[i] < y[i]) return false
  }
  return true
}

/**
 * 读源码 `go.mod` 里的 `go 1.25.0` 声明，作为最低版本要求。
 *
 * 不写死「需要 1.25」：网关升级 go.mod 后这里自动跟着变，免得版本判断和源码脱节。
 * 读不到就返回 undefined —— 让调用方决定是「不校验」还是「报错」，
 * 而不是在这里编一个可能过时的默认值。
 */
export async function readGoRequirement(srcDir) {
  try {
    const raw = await fs.readFile(path.join(srcDir, "go.mod"), "utf8")
    return /^go\s+(\S+)/m.exec(raw)?.[1]
  } catch {
    return undefined
  }
}

/**
 * 探测一个 go 可执行文件，返回版本号；跑不起来返回 undefined。
 *
 * 用 `Bot.exec` 而不是自己 spawn：它已经处理好超时前的日志、错误归集与 buffer 编码，
 * 且日志会打到 Command 频道，排查时能直接看到实际执行的命令。
 */
export async function probeGo(exe) {
  const ret = await Bot.exec([exe, "version"], { quiet: true, timeout: 30000 })
  if (ret.error) return undefined
  return parseVersion(ret.stdout) ? /go(\d+\.\d+(?:\.\d+)?)/.exec(ret.stdout)?.[0] : undefined
}

/**
 * 找一个可用的 Go，优先级：便携版 → 系统 PATH。
 *
 * 便携版优先是有意的：它是本插件装的，版本一定满足要求；而系统 go 可能是用户为别的项目
 * 装的老版本，编译网关会直接失败。系统 go 只在「版本够」时才被采纳。
 *
 * @param {string} [minVersion] 最低版本（如 `1.25.0`），省略则不校验
 * @returns {Promise<{exe: string, version: string, portable: boolean}|undefined>}
 */
export async function findGo(minVersion) {
  const portable = path.join(GO_DIR, "bin", GO_EXE)
  if (await Bot.fsStat(portable)) {
    const version = await probeGo(portable)
    if (version && (!minVersion || versionGte(version, minVersion)))
      return { exe: path.resolve(portable), version, portable: true }
  }

  const version = await probeGo("go")
  if (version && (!minVersion || versionGte(version, minVersion)))
    return { exe: "go", version, portable: false }
  return undefined
}

/**
 * 从官方清单挑一个满足最低版本要求的发布版，并带回它的权威 sha256。
 *
 * 挑「最老的够用版」而不是最新版：新大版本刚发时生态常有兼容问题，而我们只是要编译一个
 * 现成项目，够用即可。清单拉不到就用 FALLBACK（版本与校验和成对写死）。
 *
 * @param {string} minVersion go.mod 要求的版本，如 `1.25.0`
 * @param {string} key 平台标识，如 `windows-amd64`
 */
export async function pickRelease(minVersion, key) {
  try {
    const list = await (await fetch(VERSION_API, { signal: AbortSignal.timeout(20000) })).json()
    const usable = list
      .filter(i => i.stable && (!minVersion || versionGte(i.version, minVersion)))
      .sort((a, b) => {
        const [x, y] = [parseVersion(a.version), parseVersion(b.version)]
        for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]
        return 0
      })
    const [os, arch] = key.split("-")
    for (const rel of usable) {
      const file = rel.files.find(f => f.os === os && f.arch === arch && f.kind === "archive")
      if (file?.sha256) return { version: rel.version, file: file.filename, sha256: file.sha256 }
    }
    throw Bot.makeError(`官方清单里没有 ${key} 的构建`)
  } catch (err) {
    const sha256 = FALLBACK.sha256[key]
    if (!sha256) throw Bot.makeError(`无法获取 Go 版本清单，且没有 ${key} 的兜底校验和`, { cause: err })
    Bot.makeLog("warn", ["版本清单不可用，改用内置版本", FALLBACK.version, err.message], "JumpByte")
    return { version: FALLBACK.version, file: `${FALLBACK.version}.${key}.${archiveExt()}`, sha256 }
  }
}

/**
 * 流式下载并同时算 sha256。
 *
 * 边下边算、边下边写盘：Go 的 archive 有 60 多 MB，整包读进内存再校验会白占一份堆内存
 * （框架的 `Bot.download` 走 Buffer，所以这里没有复用它）。
 *
 * @returns {Promise<string>} 下载内容的 sha256（hex）
 */
async function downloadTo(url, file, onProgress) {
  const res = await fetch(url, { signal: AbortSignal.timeout(600000) })
  if (!res.ok) throw Bot.makeError(`下载失败 HTTP ${res.status}：${url}`)
  const total = Number(res.headers.get("content-length")) || 0

  const hash = createHash("sha256")
  let done = 0
  let lastTick = 0
  const body = Readable.fromWeb(res.body)
  body.on("data", chunk => {
    hash.update(chunk)
    done += chunk.length
    // 限流到 5 秒一次：下载要一两分钟，每个 chunk 都打日志会把日志刷爆
    if (onProgress && Date.now() - lastTick > 5000) {
      lastTick = Date.now()
      onProgress(done, total)
    }
  })
  await pipeline(body, createWriteStream(file))
  return hash.digest("hex")
}

/**
 * 解压 Go 的 archive 到目标目录（archive 内自带顶层 `go/`）。
 *
 * 用系统 tar 而不是加一个 zip 解压依赖：
 *   - Linux / macOS 的 `tar -xzf` 天然解 tar.gz；
 *   - Windows 10 1803 起自带 bsdtar（`%SystemRoot%\system32\tar.exe`），它**能解 zip**
 *     （`tar -xf x.zip` 实测可用，GNU tar 不行）。本机是 Windows 11，必然有。
 *
 * Windows 上显式走 system32 的绝对路径：Git Bash / MSYS2 环境的 PATH 里 `tar` 是 GNU tar，
 * 解 zip 会报 "This does not look like a tar archive"。
 */
async function extract(archive, destDir) {
  const tar =
    process.platform === "win32"
      ? path.join(process.env.SystemRoot || "C:\\Windows", "system32", "tar.exe")
      : "tar"
  if (process.platform === "win32" && !(await Bot.fsStat(tar)))
    throw Bot.makeError(`找不到 ${tar}，无法解压（Windows 10 1803+ 才自带 tar）`)

  const args = process.platform === "win32" ? ["-x", "-f"] : ["-xz", "-f"]
  const ret = await Bot.exec([tar, ...args, path.resolve(archive), "-C", path.resolve(destDir)], {
    timeout: 600000,
  })
  if (ret.error) throw Bot.makeError(`解压失败：${ret.stderr || ret.error.message}`, { cause: ret.error })
}

/**
 * 装一份便携 Go 到 `<数据目录>/go`。
 *
 * 全程只碰这一个目录：不写系统环境变量、不改 PATH、不进注册表。用完想删就删目录。
 *
 * @param {object} [opts]
 * @param {string} [opts.minVersion] 最低版本要求（通常来自 go.mod）
 * @param {(msg: string) => void} [opts.onLog] 过程反馈，配置指令用它回给用户
 * @returns {Promise<{exe: string, version: string, portable: true}>}
 */
export async function installGo({ minVersion, onLog = () => {} } = {}) {
  const key = platformKey()
  if (!key)
    throw Bot.makeError(
      `当前平台 ${process.platform}/${process.arch} 没有 Go 官方构建，请自行安装 Go 后重试`,
    )

  const rel = await pickRelease(minVersion, key)
  const tmp = path.join(DATA_DIR, "tmp")
  await Bot.mkdir(tmp)
  const archive = path.join(tmp, rel.file)

  onLog(`正在下载 ${rel.version}（${key}，约 60MB，请耐心等待）`)
  Bot.makeLog("mark", `开始下载 Go ${rel.version} (${key})`, "JumpByte")

  let lastErr
  let got
  for (const tpl of MIRRORS) {
    const url = tpl.replace("{file}", rel.file)
    try {
      got = await downloadTo(url, archive, (done, total) =>
        Bot.makeLog(
          "info",
          `下载 Go ${((done / 1048576) | 0)}MB${total ? ` / ${(total / 1048576) | 0}MB` : ""}`,
          "JumpByte",
        ),
      )
      // 校验和只认官方清单：镜像用来提速，但不被信任。不一致就换下一个源重下，
      // 而不是接受一个内容对不上的包 —— 那可能是被改过的，也可能只是镜像同步坏了。
      if (got !== rel.sha256) {
        lastErr = Bot.makeError(`校验和不符（期望 ${rel.sha256.slice(0, 12)}… 实得 ${got.slice(0, 12)}…）`)
        Bot.makeLog("warn", [`${url} 校验失败，换源重试`, lastErr.message], "JumpByte")
        await Bot.rm(archive)
        continue
      }
      lastErr = undefined
      break
    } catch (err) {
      lastErr = err
      Bot.makeLog("warn", [`${url} 下载失败，换源重试`, err.message], "JumpByte")
      await Bot.rm(archive)
    }
  }
  if (lastErr) throw Bot.makeError(`Go 下载失败：${lastErr.message}`, { cause: lastErr })

  onLog("下载完成，校验通过，正在解压…")
  // 装新的前先清掉旧的：半个残留的 GOROOT 比没有更难查
  await Bot.rm(GO_DIR)
  await Bot.mkdir(DATA_DIR)
  await extract(archive, DATA_DIR)
  await Bot.rm(archive)

  const exe = path.resolve(GO_DIR, "bin", GO_EXE)
  const version = await probeGo(exe)
  if (!version) throw Bot.makeError(`Go 已解压到 ${GO_DIR}，但 ${exe} 跑不起来`)
  onLog(`Go ${version} 已就绪（便携安装，未改系统环境）`)
  Bot.makeLog("mark", `Go ${version} 安装完成：${GO_DIR}`, "JumpByte")
  return { exe, version, portable: true }
}

/**
 * 拿一个可用的 Go：有就用，没有就装。
 *
 * @param {object} [opts]
 * @param {string} [opts.srcDir] 网关源码目录，用于读 go.mod 的版本要求
 * @param {boolean} [opts.install] 允许自动下载安装；false 时找不到就报错
 * @param {(msg: string) => void} [opts.onLog]
 */
export async function ensureGo({ srcDir, install = true, onLog = () => {} } = {}) {
  const minVersion = srcDir ? await readGoRequirement(srcDir) : undefined
  const found = await findGo(minVersion)
  if (found) {
    onLog(`已找到 Go ${found.version}（${found.portable ? "便携版" : "系统安装"}）`)
    return found
  }
  if (!install)
    throw Bot.makeError(
      `未找到可用的 Go${minVersion ? `（需要 ${minVersion} 以上）` : ""}，` +
        "请自行安装，或把配置 auto.install_go 置 true 让插件自动装一份便携版",
    )
  return installGo({ minVersion, onLog })
}

/**
 * 构造跑 go 命令用的环境变量。
 *
 * 便携版必须显式给 GOROOT 与 PATH：go 二进制虽能从自身路径推出 GOROOT，但 cgo 关闭下的
 * 构建仍会调用同目录的工具，把 bin 放进 PATH 最稳妥。
 *
 * GOMODCACHE / GOCACHE 一并指到数据目录：默认在用户 home 下攒缓存，插件删了也留一堆垃圾；
 * 指到自己的目录后「删 data/jumpbyte」就是彻底卸载。
 *
 * GOPROXY 用 goproxy.cn：直连 proxy.golang.org 在国内基本拉不动，而构建必须拉 8 个模块依赖。
 *
 * @param {{exe: string, portable: boolean}} go findGo/ensureGo 的返回
 * @param {string} [proxy] 模块代理，留空用默认
 */
export function goEnv(go, proxy = "https://goproxy.cn,direct") {
  const env = {
    ...process.env,
    GOMODCACHE: path.resolve(DATA_DIR, "gomod"),
    GOCACHE: path.resolve(DATA_DIR, "gocache"),
    GOPROXY: proxy,
    // 私有模块校验数据库在国内也常连不上，而校验和已由 go.sum 逐个固定，
    // 这里关掉 sumdb 只是免去一次连不通的网络请求，不降低 go.sum 的约束力。
    GOFLAGS: "-mod=mod",
    GONOSUMDB: "*",
    GOSUMDB: "off",
    CGO_ENABLED: "0",
  }
  if (go.portable) {
    const root = path.resolve(GO_DIR)
    env.GOROOT = root
    env.PATH = `${path.join(root, "bin")}${path.delimiter}${process.env.PATH || ""}`
  }
  return env
}

