/**
 * jumpbyte-bot 网关客户端（协议版本 1）
 *
 * 网关是**被动监听**的 HTTP/WS 服务端，所以适配器这侧必须做客户端：
 *   - 动作（发消息 / 撤回 / 查会话）：`POST {base}/api/{动作}`，`Authorization: Bearer <token>`
 *   - 事件（收消息 / 账号上下线）：`ws {base}/ws?access_token=<token>` 单向下推
 *
 * 两处协议细节值得留意，都是照网关源码对齐的：
 *   1. WS 鉴权发生在 Upgrade **之后**——token 错时网关先升级连接、再发一帧
 *      `{"type":"error","msg":"token 无效"}` 然后关闭，表现为「连上立刻断」而非 HTTP 401。
 *      因此必须识别这帧 error 并给出可读提示，否则只会看到无休止的重连。
 *   2. 上行帧只做「包含 ping 子串」的宽松判定并回 `{"type":"pong"}`；网关自身另外每 30s
 *      发一次 WS 控制帧 ping（ws 库会自动回 pong）。我们仍主动上行 ping，用于探活半开连接。
 */
import WebSocket from "ws"
import { config } from "./config.js"

/** 网关未实现 / 只在白名单里占位的动作，提前拦掉，省一次往返 */
const UNIMPLEMENTED = new Set(["send_card", "send_action_card"])

export default class GatewayClient {
  /**
   * @param {object} opts
   * @param {string} opts.url   网关地址，如 http://127.0.0.1:9503
   * @param {string} [opts.token] 网关 bot.json 里的 token，网关未设则留空
   * @param {string} [opts.name]  备注名，仅用于日志
   * @param {string} [opts.dir]   网关工作目录（同机部署），用于二维码监视
   */
  constructor({ url, token = "", name = "", dir = "" }) {
    /** 归一化后的 base（去掉末尾斜杠），既作 HTTP 前缀也作媒体链接的 host 基准 */
    this.base = String(url).trim().replace(/\/+$/, "")
    this.token = String(token || "").trim()
    this.name = name
    this.dir = dir

    /** WS 事件流地址：http→ws / https→wss */
    const ws = new URL("ws", `${this.base}/`)
    ws.protocol = ws.protocol === "https:" ? "wss:" : "ws:"
    if (this.token) ws.searchParams.set("access_token", this.token)
    this.wsURL = ws.href

    /** 当前连接。断线重连会整个替换，回调里需按引用比对以忽略旧连接的迟到事件 */
    this.ws = undefined
    /** 事件回调，由适配器注入：(event) => void */
    this.onEvent = () => {}
    /** 主动 close() 标记，置位后不再自动重连 */
    this.closed = false
    this.heartbeatTimer = undefined
    this.reconnectTimer = undefined
    /** hello 帧里带的账号列表，用于 #jp状态 */
    this.accounts = []

    /**
     * 连续重连失败次数，用于退避与日志降噪。
     *
     * 网关进程整个没了时（被 OOM killer 收走、孤儿网关自己崩了），重连会**一直**失败。
     * 固定 5 秒一次意味着每分钟往日志里刷 12 组 ECONNREFUSED —— 真正有用的那行
     * 「网关进程已退出」会被埋掉。所以失败次数攒起来做两件事：拉长间隔、把重复的
     * 同类错误降级成 debug。连上一次就归零。
     */
    this.fails = 0
    /** 上一次报过的连接错误码，同一个码不重复刷 error */
    this.lastError = undefined
  }

  /** 重连间隔：`config.reconnect` 起步，每次失败翻倍，最长 60 秒 */
  get backoff() {
    // 本机托管进程由 runner 自动拉起，避免网关已恢复仍等待一分钟。
    if (this.managed) return Math.min(3000, 1000 * Math.max(1, this.fails))
    const base = Math.max(1, Number(config.reconnect) || 5) * 1000
    return Math.min(base * 2 ** Math.max(0, this.fails - 1), 60000)
  }

  /** 日志前缀：有备注名就用备注名，否则用地址 */
  get logId() {
    return this.name || this.base
  }

  // -- HTTP 动作 ------------------------------------------------------------

  /**
   * 调用一个网关动作。
   *
   * 网关的成败判定看响应体里的 `code`（0 成功），**鉴权失败例外**：那是 HTTP 401。
   * 这里把两者统一成抛错，错误对象上挂 `action`/`code`/`params` 便于上层日志定位。
   * @param {string} name 动作名，如 send_text
   * @param {object} [params] 动作参数
   * @returns {Promise<any>} 响应里的 data
   */
  async action(name, params = {}) {
    if (UNIMPLEMENTED.has(name))
      throw Bot.makeError(`网关暂未实现动作 ${name}`, { action: name })

    const headers = { "Content-Type": "application/json" }
    if (this.token) headers.Authorization = `Bearer ${this.token}`

    let res
    try {
      res = await fetch(`${this.base}/api/${name}`, {
        method: "POST",
        headers,
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(config.timeout * 1000),
      })
    } catch (err) {
      throw Bot.makeError(`网关请求失败：${err.message}`, { action: name, cause: err })
    }

    if (res.status === 401)
      throw Bot.makeError("网关鉴权失败（token 不正确）", { action: name, code: 401 })

    let body
    try {
      body = await res.json()
    } catch (err) {
      throw Bot.makeError(`网关响应不是 JSON（HTTP ${res.status}）`, { action: name, cause: err })
    }

    if (body?.code !== 0)
      throw Bot.makeError(`${name}: ${body?.msg || `未知错误(code=${body?.code})`}`, {
        action: name,
        code: body?.code,
        params: this.maskParams(params),
      })

    return body.data
  }

  /** 存活探测（免鉴权），顺带确认协议版本 */
  async health() {
    const res = await fetch(`${this.base}/health`, {
      signal: AbortSignal.timeout(10000),
    })
    const body = await res.json()
    if (body?.code !== 0) throw Bot.makeError(`健康检查失败：${Bot.String(body)}`)
    return body.data
  }

  /** 把参数里的 base64 大字段折叠掉，避免错误日志刷屏 */
  maskParams(params) {
    const ret = {}
    for (const k in params) {
      if (k === "voice") { ret[k] = "[语音]"; continue }
      if (k === "items" && Array.isArray(params[k])) {
        ret[k] = "[合并转发 " + params[k].length + " 条]"
        continue
      }
      const v = params[k]
      ret[k] = typeof v === "string" && v.length > 128 ? `<${v.length} chars>` : v
    }
    return ret
  }

  // -- WS 事件流 ------------------------------------------------------------

  /**
   * 建立事件流连接。
   *
   * @param {boolean} [wait] 是否等待首帧 hello（首次连接时用于判定「配置是否可用」）
   * @returns {Promise<boolean>} wait 为真时返回是否成功收到 hello
   */
  connect(wait = false) {
    const ws = new WebSocket(this.wsURL)
    this.ws = ws
    this.closed = false

    return new Promise(resolve => {
      /** 只 resolve 一次；wait=false 时立即放行，连接结果交给日志与重连逻辑 */
      const done = ok => {
        if (!wait) return
        wait = false
        resolve(ok)
      }
      if (!wait) resolve(true)

      ws.on("open", () => {
        // 连上了就把退避与降噪状态归零，下一次断线重新从最短间隔开始
        this.fails = 0
        this.lastError = undefined
        Bot.makeLog("mark", `网关已连接 ${this.base}`, this.logId)
        this.startHeartbeat(ws)
      })

      ws.on("message", data => {
        let event
        try {
          event = JSON.parse(data)
        } catch (err) {
          Bot.makeLog("error", ["事件解析失败", Bot.String(data), err], this.logId)
          return
        }

        // token 无效时网关先升级连接再发这一帧然后主动断开，必须单独提示，
        // 否则表象只是「连上就断」，排查方向容易跑偏。
        if (event.type === "error") {
          Bot.makeLog("error", `网关拒绝连接：${event.msg}`, this.logId)
          this.tokenError = event.msg
          done(false)
          return
        }

        // hello 与 pong 都属于传输层握手/保活，处理完就地返回，不投递给协议层——
        // 否则适配器的 onEvent 会把它们当成未知事件记日志。账号列表已存在 client.accounts 上。
        if (event.type === "hello") {
          if (this.slot && (event.accounts?.length!==1 || event.accounts[0].uid!==this.slot)) {
            done(false)
            this.close()
            return
          }
          this.accounts = event.accounts || []
          this.onAccounts?.(this.accounts)
          Bot.makeLog(
            "info",
            `网关协议 v${event.protocol}，账号 ${this.accounts.map(i => `${i.uid}(${i.state})`).join(" ") || "无"}`,
            this.logId,
          )
          done(true)
          return
        }

        if (event.type === "pong") return

        try {
          this.onEvent(event)
        } catch (err) {
          Bot.makeLog("error", ["事件处理错误", event, err], this.logId)
        }
      })

      // 同一个错误码只在第一次报 error，之后降级成 debug。网关整个没了的时候这个回调
      // 每次重连都触发一遍，不降噪的话日志里除了 ECONNREFUSED 什么都看不见。
      ws.on("error", err => {
        const repeat = err.code && err.code === this.lastError
        this.lastError = err.code
        Bot.makeLog(repeat ? "debug" : "error", ["网关连接错误", err], this.logId)
      })

      ws.on("close", (code, reason) => {
        this.stopHeartbeat()
        done(false)
        if (this.ws !== ws) return // 已被新连接取代，忽略旧连接的收尾
        this.fails++
        const wait = this.backoff
        Bot.makeLog(
          // 前三次照常 warn，之后降级：真正该看的是 runner 那边「网关进程已退出」
          this.fails > 3 ? "debug" : "warn",
          `网关连接关闭(${code}${reason?.length ? ` ${reason}` : ""})${
            this.closed ? "" : `，${wait / 1000}秒后重连（第${this.fails}次）`
          }`,
          this.logId,
        )
        if (this.closed) return
        this.reconnectTimer = setTimeout(() => this.connect(), wait)
      })
    })
  }

  /**
   * 上行心跳。网关只认「帧内容含 ping」，这里发标准的 `{"type":"ping"}`。
   * 心跳的意义是探活半开连接：TCP 层可能不报错，但对端已经不在了。
   */
  startHeartbeat(ws) {
    this.stopHeartbeat()
    this.heartbeatTimer = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return
      try {
        ws.send('{"type":"ping"}')
      } catch (err) {
        Bot.makeLog("debug", ["心跳发送失败", err], this.logId)
      }
    }, config.heartbeat * 1000)
  }

  stopHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = undefined
  }

  /** 主动断开，不再重连（配置里删账号时用） */
  close() {
    this.closed = true
    this.stopHeartbeat()
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
    try {
      this.ws?.close()
    } catch {}
  }
}
