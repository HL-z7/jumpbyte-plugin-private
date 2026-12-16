/**
 * 图片直传。新网关也能自行加密，保留本地直传以兼容旧网关。
 *
 * ## 加密是发送方做的
 *
 * 判据来自收图那侧：网关 `internal/media/image.go` 用消息里的 `skey` 解密图片
 * （容器 = `iv(12) ‖ 密文 ‖ GCM_tag(16)`，key = skey 的 64 位 hex → 32 字节，AES-256-GCM）。
 * 密钥**随消息传输** —— 若是服务端加密，密钥该由服务端保管。所以正确做法是：
 * 自己 random 一个 AES-256 密钥、加密图、上传**密文**，把密钥当 skey 写进消息。
 *
 * 这条路已在真机验证：发出的图在抖音客户端正常显示为图片消息。
 *
 * ## 关于 cookie
 *
 * 启用本地直传时会读 `<网关工作目录>/cookie.json` 换取上传凭证。
 *
 *   - cookie 只在内存里流转，**绝不写日志、不进错误消息、不落任何文件**
 *   - 只发往抖音官方域（`www.douyin.com` / `vod.bytedanceapi.com`），不经任何第三方
 *   - 读不到 cookie.json（跨机部署）时本模块整体失效，由调用方回落
 */
import fs from "node:fs/promises"
import path from "node:path"
import crypto from "node:crypto"

/** 与网关 `internal/engine` 对齐的常量 */
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
const CONFIG_URL = "https://www.douyin.com/aweme/v1/web/im/upload/config/v2"
const VOD_BASE = "https://vod.bytedanceapi.com/"
const VOD_REGION = "cn-north-1"
const VOD_SERVICE = "vod"

/** 单次 HTTP 超时（毫秒）。上传走公网且图可能几百 KB */
const TIMEOUT = 30000

// ── AWS SigV4（复刻网关 upload.go 的 vodSign，逐字节对齐才签得过）──

const sha256hex = b => crypto.createHash("sha256").update(b).digest("hex")
const hmac = (key, data) => crypto.createHmac("sha256", key).update(data).digest()

/** RFC3986 编码，与 Go 侧 `rawURLEncode` 一致（`-_.~` 不转义） */
function rawURLEncode(s) {
  return String(s).replace(
    /[^A-Za-z0-9\-_.~]/g,
    c => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  )
}

/** 键排序后拼 canonical query（AWS 规则） */
function canonicalQuery(q) {
  return Object.keys(q)
    .sort()
    .map(k => `${rawURLEncode(k)}=${rawURLEncode(q[k])}`)
    .join("&")
}

/**
 * 造 SigV4 签名头。
 *
 * 签名头只含 `x-amz-date` 与 `x-amz-security-token`（POST 时多一个
 * `x-amz-content-sha256`）—— 多签或少签一个都会 `CheckAuthenticationError`。
 */
function sigv4(method, canonical, body, cr) {
  const amzDate = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")
  const dateStamp = amzDate.slice(0, 8)
  const payloadHash = sha256hex(body || Buffer.alloc(0))

  const signed = { "x-amz-date": amzDate, "x-amz-security-token": cr.token }
  if (method === "POST") signed["x-amz-content-sha256"] = payloadHash

  const keys = Object.keys(signed).sort()
  const canonicalHeaders = keys.map(k => `${k}:${signed[k]}\n`).join("")
  const signedHeaders = keys.join(";")

  const canonicalReq = `${method}\n/\n${canonical}\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`
  const scope = `${dateStamp}/${VOD_REGION}/${VOD_SERVICE}/aws4_request`
  const toSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${sha256hex(canonicalReq)}`

  let key = hmac(`AWS4${cr.secret}`, dateStamp)
  for (const part of [VOD_REGION, VOD_SERVICE, "aws4_request"]) key = hmac(key, part)

  return {
    ...signed,
    Authorization:
      `AWS4-HMAC-SHA256 Credential=${cr.id}/${scope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${hmac(key, toSign).toString("hex")}`,
    "User-Agent": UA,
  }
}

/** CRC32（TOS 要 `Content-CRC32` 头校验完整性） */
const crc32 = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[i] = c >>> 0
  }
  return buf => {
    let c = 0xffffffff
    for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8)
    return ((c ^ 0xffffffff) >>> 0).toString(16).padStart(8, "0")
  }
})()

// ── 图片加密 ──

/**
 * 按抖音 IM 的容器格式加密图片：`iv(12) ‖ 密文 ‖ GCM_tag(16)`，AES-256-GCM。
 *
 * 格式判据来自网关的解密实现（`internal/media/image.go#DecryptImage`）：它取前 12 字节作
 * iv、末 16 字节作 tag、key 为 skey 的 hex 解码（必须 32 字节）。收发两侧同一套格式。
 *
 * @param {Buffer} plain 原图字节
 * @returns {{blob: Buffer, skey: string}} 密文容器与 64 位 hex 密钥
 */
export function encryptImage(plain) {
  const key = crypto.randomBytes(32)
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv)
  const body = Buffer.concat([cipher.update(plain), cipher.final()])
  return {
    blob: Buffer.concat([iv, body, cipher.getAuthTag()]),
    skey: key.toString("hex"),
  }
}

// ── 账号凭据 ──

/**
 * 从网关工作目录读 cookie 与 uid。
 *
 * 与 `gateway.js#readAccountConf` 分开写，正是因为这里**必须**返回 cookie 本体 —— 那个函数
 * 刻意只回 `has_cookie` 布尔值，两者的契约相反，合并会让「不返回 cookie」这条约束失效。
 *
 * @param {string} dir 网关工作目录
 * @returns {Promise<{cookie: string, uid: string}>}
 */
async function readCredential(dir) {
  const raw = JSON.parse(await fs.readFile(path.join(dir, "cookie.json"), "utf8"))
  // 网关支持单层对象 / 单元素数组 / 纯字符串三种形态（其 config.go#LoadAccount）
  const acc = Array.isArray(raw) ? raw[0] : typeof raw === "string" ? { cookie: raw } : raw
  const cookie = String(acc?.cookie || "")
  if (!cookie) throw Bot.makeError("cookie.json 里没有 cookie，无法直传图片")
  return { cookie, uid: String(acc?.uid || "") }
}

/** 电脑版网页的设备指纹 query，与网关 `pcFingerprintQuery` 对齐 */
function fingerprint(uid) {
  return new URLSearchParams({
    aid: "339757",
    version_name: "1.1.33",
    version_code: "1.1.33",
    device_platform: "win32",
    os_version: "10.0.26200",
    screen_width: "1707",
    screen_height: "1067",
    browser_language: "zh-CN",
    browser_platform: "Win32",
    browser_name: "Mozilla",
    browser_version: UA.replace("Mozilla/", ""),
    browser_online: "true",
    cookie_enabled: "true",
    device_id: uid,
    did: uid,
    iid: "0",
    awemeim_guid: crypto.randomUUID().replaceAll("-", ""),
    channel: "0",
  }).toString()
}

/**
 * STS 凭证缓存：网关目录 → `{ cr, space, at }`。
 *
 * 抖音返回的凭证带 `expire_at`，但这里只按固定 10 分钟过期 —— 一次发图链要三个请求，
 * 每张图都重新换凭证等于多一次往返，而缓存太久又会在凭证失效后连续失败。
 */
const stsCache = new Map()
const STS_TTL = 600000

/**
 * 换 STS 凭证与 space_name。
 *
 * 响应里有四组 config，用 `public_image_config`（space `zhenzhen`）—— 与网关一致，
 * 也是实测唯一能跑通完整上传链的那组：`inner_image_config` 是审核图空间（maya_review），
 * `public_file_config` 的 Apply 直接报 30512，`public_image_config_v2` 的凭证签名过不了。
 */
async function getCredential(dir, force = false) {
  const key = path.resolve(dir)
  const hit = stsCache.get(key)
  if (!force && hit && Date.now() - hit.at < STS_TTL) return hit

  const { cookie, uid } = await readCredential(dir)
  let res
  try {
    res = await fetch(`${CONFIG_URL}?${fingerprint(uid)}`, {
      headers: { "User-Agent": UA, Cookie: cookie, Referer: "https://www.douyin.com/" },
      signal: AbortSignal.timeout(TIMEOUT),
    })
  } catch (err) {
    // 不带 cause：那个错误对象可能挂着 request 信息，而请求头里有 cookie
    throw Bot.makeError(`取上传凭证失败：${err.message}`)
  }

  const text = await res.text()
  let json
  try {
    json = JSON.parse(text)
  } catch {
    throw Bot.makeError(`上传凭证响应不是 JSON（HTTP ${res.status}）`)
  }

  const pic = json?.public_image_config
  if (!pic?.access_key_id || !pic?.secret_access_key)
    throw Bot.makeError("拿不到上传凭证（cookie 可能已失效，用 #jp状态 看账号状态）")

  const ret = {
    cr: { id: pic.access_key_id, secret: pic.secret_access_key, token: pic.session_token },
    space: pic.space_name,
    uid,
    at: Date.now(),
  }
  stsCache.set(key, ret)
  return ret
}

// ── 上传三步 ──

/** 调一个 vod Action（SigV4 签名） */
async function vodAction(method, query, body, cr) {
  const canonical = canonicalQuery(query)
  const headers = sigv4(method, canonical, body, cr)
  if (method === "POST") headers["Content-Type"] = "text/plain;charset=UTF-8"

  let res
  try {
    res = await fetch(`${VOD_BASE}?${canonical}`, {
      method,
      headers,
      body: body || undefined,
      signal: AbortSignal.timeout(TIMEOUT),
    })
  } catch (err) {
    throw Bot.makeError(`${query.Action} 请求失败：${err.message}`)
  }

  const text = await res.text()
  try {
    return JSON.parse(text)
  } catch {
    throw Bot.makeError(`${query.Action} 响应不是 JSON（HTTP ${res.status}）：${text.slice(0, 200)}`)
  }
}

/**
 * 图片直传：加密 → Apply → TOS PUT → Commit，返回可直接交给 `send_image` 的资源对象。
 *
 * 字段语义（实测确认，发出的图在抖音客户端正常显示）：
 *   - `oid`  = Commit 回的 `Uri`（也等于 Apply 的 `StoreUri`，两者一致）
 *   - `skey` = 我们自己生成的 AES-256 密钥（64 位 hex）
 *   - `md5`  = **明文**的 md5。给密文的 md5 客户端认不出
 *   - `data_size` / `cover_width` / `cover_height` 取**原图**的字节数与尺寸
 *
 * 凭证失效（`CheckAuthenticationError`）会强制刷一次凭证重试一遍：STS 凭证有有效期，
 * 缓存里那份可能刚好过期，而重试的代价只是三个请求。
 *
 * @param {string} dir 网关工作目录（cookie.json 所在）
 * @param {Buffer} plain 原图字节
 * @param {{width?: number, height?: number}} [size] 图片尺寸，由调用方用 image-size 量好传进来
 * @param {number} [retry] 内部用，剩余重试次数
 * @returns {Promise<{oid: string, skey: string, md5: string, data_size: number, cover_width: number, cover_height: number}>}
 */
export async function uploadImage(dir, plain, size = {}, retry = 1) {
  if (!Buffer.isBuffer(plain) || !plain.length) throw Bot.makeError("图片字节为空")

  const { cr, space, uid } = await getCredential(dir, retry === 0)
  const { blob, skey } = encryptImage(plain)

  // 1. Apply：拿 StoreUri / 上传凭据 / 上传域名 / SessionKey。FileSize 报的是**密文**长度
  const apply = await vodAction(
    "GET",
    {
      Action: "ApplyUploadInner",
      Version: "2020-11-19",
      SpaceName: space,
      FileType: "image",
      IsInner: "1",
      NeedFallback: "true",
      FileSize: String(blob.length),
      s: crypto.randomBytes(6).toString("hex").slice(0, 11),
    },
    null,
    cr,
  )

  const addr = apply?.Result?.UploadAddress
  const node = apply?.Result?.InnerUploadAddress?.UploadNodes?.[0]
  const store = addr?.StoreInfos?.[0] || node?.StoreInfos?.[0]
  const host = addr?.UploadHosts?.[0] || node?.UploadHost
  const sessionKey = addr?.SessionKey || node?.SessionKey

  if (!store?.StoreUri || !host) {
    const err = apply?.ResponseMetadata?.Error
    // 凭证过期：刷一次再来。判据用 Code 而不是文本，抖音的 Message 会变
    if (retry > 0 && /Auth/i.test(String(err?.Code || err?.CodeN || "")))
      return uploadImage(dir, plain, size, retry - 1)
    throw Bot.makeError(`ApplyUpload 无上传地址：${err?.Message || JSON.stringify(apply).slice(0, 200)}`)
  }

  // 2. TOS PUT：把密文传上去。X-Storage-U 是账号 uid，缺了会被拒
  let put
  try {
    put = await fetch(`https://${host}/upload/v1/${store.StoreUri}`, {
      method: "POST",
      headers: {
        Authorization: store.Auth,
        "Content-CRC32": crc32(blob),
        "Content-Type": "application/octet-stream",
        "X-Storage-U": uid,
        "User-Agent": UA,
      },
      body: blob,
      signal: AbortSignal.timeout(TIMEOUT * 2),
    })
  } catch (err) {
    throw Bot.makeError(`TOS 上传失败：${err.message}`)
  }
  const putBody = await put.json().catch(() => undefined)
  // TOS 自己的成功码是 2000，不是 HTTP 200
  if (putBody?.code !== 2000)
    throw Bot.makeError(`TOS 上传被拒：${JSON.stringify(putBody).slice(0, 200)}`)

  // 3. Commit：抖音这边把这次上传登记下来。它**不返回** Encryption，那正是网关卡住的地方
  const commit = await vodAction(
    "POST",
    { Action: "CommitUploadInner", Version: "2020-11-19", SpaceName: space },
    Buffer.from(JSON.stringify({ SessionKey: sessionKey })),
    cr,
  )
  const result = commit?.Result?.Results?.[0]
  if (!result?.Uri)
    throw Bot.makeError(`CommitUpload 无 Uri：${JSON.stringify(commit).slice(0, 200)}`)

  // 尺寸由调用方量（它已经用 image-size 算过），这里只做兜底 0 —— 网关允许 0
  return {
    oid: result.Uri,
    skey,
    // md5 要**明文**的：给密文的 md5 客户端认不出（字段名在抖音那侧叫 SourceMd5）
    md5: crypto.createHash("md5").update(plain).digest("hex"),
    data_size: plain.length,
    cover_width: Number(size.width) || 0,
    cover_height: Number(size.height) || 0,
  }
}

/** 丢掉某个网关目录的凭证缓存（`#jp重启` / 重新登录后调用） */
export function forgetCredential(dir) {
  stsCache.delete(path.resolve(dir))
}

export { crc32, canonicalQuery, rawURLEncode, sigv4 }


