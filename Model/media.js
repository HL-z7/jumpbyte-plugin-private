/**
 * 会话标识与媒体处理的公共工具
 *
 * 集中放三类容易踩坑的逻辑：
 *   1. conv_id 的形态判定与私信 conv_id 自拼（必须与网关的排序规则一致）
 *   2. 网关下发的媒体链接的 host 重写（网关 bind 0.0.0.0 时链接会写死 127.0.0.1）
 *   3. 上传前把 Yunzai 的各种文件表示（Buffer / 路径 / http / base64://）统一成裸 base64
 */
import { imageSize } from "image-size"
import { config } from "./config.js"

/**
 * 群聊 conv_id 是纯数字群号，私信是 `0:1:{小uid}:{大uid}`。
 * 判定只看是不是纯数字，与网关 `engine` 侧一致。
 */
export function isGroupConv(convID) {
  return /^\d+$/.test(String(convID || ""))
}

/**
 * 复刻网关 `engine.convLess`：**先比长度、再比字典序**。
 *
 * 这不是数值比较也不是纯字典序——抖音 uid 长度不一定相同，网关就是这么排的，
 * 排错了拼出来的 conv_id 落不到同一个会话上，消息会静默发到别处。
 */
function convLess(p, q) {
  if (p.length !== q.length) return p.length < q.length
  return p < q
}

/**
 * 拼私信 conv_id：`0:1:{较小}:{较大}`（排序规则见 convLess）。
 *
 * 大多数场景不需要它——回消息直接把事件里的 conv_id 传回即可，主动私信也可以只传
 * `to_uid` 让网关自己拼。保留它是为了让 `pickFriend(uid)` 在没有事件上下文时也能算出会话。
 */
export function buildConvID(selfUID, peerUID) {
  let x = String(selfUID)
  let y = String(peerUID)
  if (convLess(y, x)) [x, y] = [y, x]
  return `0:1:${x}:${y}`
}

/**
 * 重写媒体链接的 host。
 *
 * 网关用 `media.SetProxyBase("http://" + linkAddr())` 拼 `/img`、`/video` 代理链接，而
 * `linkAddr()` 会把 `0.0.0.0`/`::`/空 host 回落成 `127.0.0.1`。网关 bind 在 0.0.0.0 时，
 * 事件里的 `links.*` / `play_url` 就写死了 `http://127.0.0.1:9503/...`；跨机部署时这个地址
 * 在 Yunzai 这侧根本不通，所以统一按配置里的真实网关地址重写 host。
 *
 * @param {string} url  网关下发的链接
 * @param {string} base 网关 base，如 http://192.168.1.10:9503
 */
export function rewriteHost(url, base) {
  if (!url || !base) return url
  try {
    const u = new URL(url)
    const b = new URL(base)
    // 只重写指向网关自身代理接口的链接，CDN 直链（douyinpic / douyinvod）保持原样
    if (!["/img", "/video"].includes(u.pathname)) return url
    u.protocol = b.protocol
    u.hostname = b.hostname
    u.port = b.port
    return u.href
  } catch {
    return url
  }
}

/**
 * 从事件里的 image 对象挑一档解密链接。
 *
 * `links.*` 是网关的本地解密代理（打开即明文图片），优先按配置取；缺档时按
 * origin→large→medium→thumb 兜底，最后退到 `link`（主链接）与 `url`（**加密原图**，
 * 一般显示不出来，仅作最后的救命值）。
 */
export function pickImageURL(image, base) {
  if (!image) return undefined
  const links = image.links || {}
  const order = [config.image_quality, "origin", "large", "medium", "thumb"]
  for (const i of order) if (links[i]) return rewriteHost(links[i], base)
  return rewriteHost(image.link || image.url, base)
}

/**
 * 从对象里按点路径取值，如 `data.url`。取不到返回 undefined。
 */
function dig(obj, path) {
  let cur = obj
  for (const key of String(path).split(".")) {
    if (cur == null || typeof cur !== "object") return undefined
    cur = cur[key]
  }
  return cur
}

/** `image_host.url_path` 留空时依次试探的位置，覆盖常见图床的响应形状 */
const URL_PATHS = ["url", "data.url", "data.link", "data.links.url", "result.url", "data"]

/**
 * 把图片传到用户自建的图床，返回公网可访问的图片 URL。
 *
 * 存在的理由：抖音那侧 `upload_image` 拿不到加密信息（见 config.js 的 `image_fallback`），
 * 退路是用 `send_emoji` 让抖音客户端按 URL 取图 —— 那要求 URL 对**用户手机**可达。
 * 不配图床就得靠 `Bot.fileToUrl`，意味着把 Yunzai 的文件服务暴露到公网，而且那种链接有
 * 有效期，过期后聊天记录里的图会变死链。图床两个问题一起解决。
 *
 * 用 Node 内置的 `fetch` / `FormData` / `Blob`，**不引入 axios 与 form-data** —— 那两个包
 * 在 pnpm 的严格布局下从插件目录解析不到（顶层没有链接），而 Node 18+ 这三样都是内置的。
 * `Content-Type` 交给 fetch 自己生成：multipart 的 boundary 必须与请求体一致，手写必错。
 *
 * @param {Buffer} buffer 图片字节
 * @param {string} [name] 文件名，只用于 multipart 的 filename
 * @returns {Promise<URL>} 图床返回的图片地址
 * @throws {Error} 未配置、HTTP 失败、响应不是 JSON、取不到 URL 字段
 */
export async function uploadToHost(buffer, name = "") {
  const host = config.image_host || {}
  const api = String(host.url || "").trim()
  if (!api) throw Bot.makeError("未配置图床（image_host.url 为空）")

  const form = new FormData()
  // filename 带正确扩展名：多数图床按它决定存成什么格式，也有靠它做类型白名单的
  const filename = name || `${Date.now()}.${extOf(buffer)}`
  form.append(
    String(host.field || "file"),
    new Blob([buffer], { type: mimeOf(buffer) }),
    filename,
  )

  let res
  try {
    res = await fetch(api, {
      method: "POST",
      headers: { ...(host.headers || {}) },
      body: form,
      signal: AbortSignal.timeout((Number(host.timeout) || 30) * 1000),
    })
  } catch (err) {
    throw Bot.makeError(`图床请求失败：${err.message}`, { cause: err })
  }

  const text = await res.text()
  if (!res.ok) throw Bot.makeError(`图床返回 HTTP ${res.status}：${text.slice(0, 200)}`)

  let body
  try {
    body = JSON.parse(text)
  } catch {
    // 也有图床直接回一行 URL 的，顺手认下
    const bare = text.trim()
    if (/^https?:\/\/\S+$/.test(bare)) return new URL(bare)
    throw Bot.makeError(`图床响应不是 JSON：${text.slice(0, 200)}`)
  }

  // 指定了路径就只认那一处：试探命中错误的字段（比如把 message 当 url）更难排查
  const paths = String(host.url_path || "").trim() ? [String(host.url_path).trim()] : URL_PATHS
  for (const path of paths) {
    const value = dig(body, path)
    if (typeof value !== "string" || !value) continue
    try {
      return new URL(value)
    } catch {
      // 有的图床只回相对路径，按接口地址补全
      try {
        return new URL(value, api)
      } catch {}
    }
  }
  throw Bot.makeError(
    `图床响应里取不到图片地址（试了 ${paths.join(" / ")}）：${text.slice(0, 200)}`,
  )
}

/**
 * 从字节嗅探图片扩展名，只认发图会遇到的那几种，认不出当 png。
 * 不用 `file-type`：那是 `Bot.fileToUrl` 内部的依赖，这里只为拼个 filename，判错也无妨。
 */
function extOf(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8) return "jpg"
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer.toString("latin1", 1, 4) === "PNG")
    return "png"
  if (buffer.length >= 12 && buffer.toString("latin1", 8, 12) === "WEBP") return "webp"
  if (buffer.length >= 3 && buffer.toString("latin1", 0, 3) === "GIF") return "gif"
  return "png"
}

/** 扩展名对应的 MIME，交给 Blob 用（图床可能按 Content-Type 做白名单） */
function mimeOf(buffer) {
  const ext = extOf(buffer)
  return ext === "jpg" ? "image/jpeg" : `image/${ext}`
}

/**
 * 这个 host 在公网上够得着吗 —— 也就是**用户手机上的抖音**能不能按它取图。
 *
 * 图片降级成 `send_emoji` 时，链接是交给抖音客户端去下载的（表情就是「一张 CDN 图 + 展示名」）。
 * 而 `Bot.fileToUrl` 拼出来的链接用的是 `config/config/server.yaml` 里的 `url`，默认
 * `http://localhost:2536` —— 那在手机上永远打不开。所以要先判一判，判不通就退回发链接文本，
 * 至少用户能自己复制到浏览器里打开，而不是收到一张永远转圈的图。
 *
 * 判据只排除确定不通的（回环、私网、链路本地、`.local`），其余一律当公网 —— 域名解析成什么
 * 这里无从得知，与其猜错不如让用户看日志里的提示自己定。
 *
 * @param {string} hostname `new URL(...).hostname`，不含端口
 */
export function isPublicHost(hostname) {
  const h = String(hostname || "")
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
  if (!h) return false
  // 回环与本机别名
  if (h === "localhost" || h.endsWith(".localhost") || h === "::1" || h === "0.0.0.0") return false
  if (/^127\./.test(h)) return false
  // mDNS：只在局域网内解析
  if (h.endsWith(".local")) return false
  // RFC1918 私网 + 链路本地 169.254 + 运营商级 NAT 100.64/10
  if (/^10\./.test(h)) return false
  if (/^192\.168\./.test(h)) return false
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return false
  if (/^169\.254\./.test(h)) return false
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return false
  // IPv6 唯一本地地址 fc00::/7 与链路本地 fe80::/10
  if (/^f[cd]/.test(h) && h.includes(":")) return false
  if (/^fe[89ab]/.test(h) && h.includes(":")) return false
  return true
}

/**
 * 把 Yunzai 的文件表示统一成**裸 base64**（不带 data: 前缀）。
 *
 * 复用 `Bot.Buffer`：它已经处理了 `base64://`、`file://`、本地路径、http(s) 下载四种来源；
 * 这里只需在超限时报错（网关 maxBody 12MB，base64 膨胀 4/3）。
 *
 * @param {any} file segment 里的 file 字段
 * @param {string} [label] 报错用的名字
 * @returns {Promise<{base64: string, buffer: Buffer}>}
 */
export async function toBase64(file, label = "文件") {
  const buffer = await Bot.Buffer(file)
  if (!Buffer.isBuffer(buffer))
    throw Bot.makeError(`${label}读取失败：${Bot.String(buffer).slice(0, 200)}`)
  if (buffer.length > config.upload_limit)
    throw Bot.makeError(
      `${label}过大（${(buffer.length / 1048576).toFixed(2)}MB > ${(config.upload_limit / 1048576).toFixed(2)}MB），网关请求体上限 12MB`,
    )
  return { base64: buffer.toString("base64"), buffer }
}

/**
 * 显式设置了自定义封面但无法加载时使用的占位图。未配置的情况由 transcode.js 提取首帧。
 */
const FALLBACK_COVER =
  "iVBORw0KGgoAAAANSUhEUgAAAFoAAACgCAAAAACpyiShAAAATUlEQVR42u3MMQEAAAwCIOPYP6EF9u6DAKRvolar1Wq1Wq1Wq9VqtVqtVqvVarVarVar1Wq1Wq1Wq9VqtVqtVqvVarVarVar1Wq1Wn0ZPtHKeSG86VgAAAAASUVORK5CYII="

/**
 * 取发视频用的封面：配置优先，失败或未配则用内置占位图。
 * @returns {Promise<{base64: string, buffer: Buffer}>}
 */
export async function getVideoCover() {
  if (config.video_cover)
    try {
      return await toBase64(config.video_cover, "视频封面")
    } catch (err) {
      Bot.makeLog("warn", ["配置的视频封面不可用，改用内置占位图", err], "JumpByte")
    }
  return { base64: FALLBACK_COVER, buffer: Buffer.from(FALLBACK_COVER, "base64") }
}

/**
 * 从封面推视频宽高。
 *
 * 网关不传 width/height 时会用封面尺寸兜底，但那是 Go 端 `image.DecodeConfig` 的结果——
 * 它只注册了 gif/jpeg/png，webp 之类会得到 0。这里用 `image-size`（根目录已有依赖）先算一遍，
 * 算不出就交回网关兜底。
 */
export function sizeOf(buffer) {
  try {
    const { width, height } = imageSize(buffer)
    return { width: width || 0, height: height || 0 }
  } catch {
    return { width: 0, height: 0 }
  }
}
