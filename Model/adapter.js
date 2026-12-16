/**
 * 抖音适配器主体
 *
 * 职责边界：
 *   - `Model/api.js`   —— 只管跟 jumpbyte-bot 网关通信（HTTP 动作 + WS 事件流 + 重连）
 *   - `Model/media.js` —— 只管会话标识与媒体字节的转换
 *   - 本文件           —— 把网关协议映射成 Yunzai 的事件与 Bot 对象契约
 *
 * Yunzai 侧要满足的契约（见 lib/bot.js、lib/plugins/loader.js）：
 *   - `Bot[self_id]` 需提供 adapter / uin / version / stat / fl / gl / gml
 *     以及 pickFriend / pickUser / pickGroup / pickMember
 *   - pick 出来的对象需提供 sendMsg，撤回要 recallMsg（否则 `e.recall` 与
 *     `reply(msg, quote, { recallMsg })` 全部失效）
 *   - 必须 `Bot.em("connect.<self_id>", { self_id })`，这是 self_id 进入 `Bot.uin` 的唯一入口
 *
 * 协议侧的三个硬约束（都写在对应代码处）：
 *   1. 抖音一条消息只能是一种内容，混合消息必须拆成多次发送
 *   2. `send_video` 的封面是必填项
 *   3. 撤回要 `server_msg_id`，这里只处理自己发送时返回的 ID
 */
import { videoParams, voiceParams, imageBuffer } from "./transcode.js"
import { makeForward, summary, itemLabel } from "./forward.js"
import { MessageHistory, Profiles } from "./messages.js"
import { config } from "./config.js"
import GatewayClient from "./api.js"
import {
  notifyQRCode,
  pushSmsPrompt,
  readGatewayConf,
  recordQRCode,
  unwatchQRCode,
  watchQRCode,
} from "./gateway.js"
import GatewayRunner from "./runner.js"
import { cdn } from "./spark.js"
import { parseMentions } from "./mentions.js"
import { uploadImage } from "./upload.js"
import {
  buildConvID,
  isGroupConv,
  isPublicHost,
  pickImageURL,
  rewriteHost,
  sizeOf,
  uploadToHost,
} from "./media.js"

/** 引用回复上下文的缓存条数上限，超出按插入顺序淘汰最旧的 */
const MSG_CACHE_LIMIT = 1000

/**
 * 「图发不出来」时该改哪里 —— 按当前用的是图床还是 Yunzai 文件服务给不同的话。
 *
 * 两条路要改的地方完全不同：图床是它自己的对外地址配错了（`app.js` 里的 `HOST` 之类），
 * 文件服务则是 Yunzai 的 `server.yaml`。给错方向的提示比不给更耽误人。
 */
function hostHint(viaHost) {
  return viaHost
    ? "图床返回的地址不是公网的，检查图床自己的对外地址配置（见插件目录的 自建图床.md）"
    : "推荐配 image_host.url 接一个图床（教程见插件目录的 自建图床.md）；" +
        "或把 config/config/server.yaml 的 url 改成公网地址（如 http://<公网IP>:2536）并放通端口"
}

export default class JumpByteAdapter {
  /** 适配器标识：id 会写进事件的 adapter_id，path 用于 Bot.adapter.push 去重 */
  id = "douyin"
  name = "JumpByte"
  path = this.name
  version = "v1.0.0"

  /** 网关地址 -> GatewayClient */
  clients = new Map()
  /** message_id -> 引用回复上下文，见 cacheMsg */
  msgCache = new Map()
  /** self_id -> 正在进行的会话同步，避免并发重复拉取 */
  syncing = new Map()
  messageQueues = new Map()

  /** 自动模式下托管网关子进程的 runner，手动模式为 undefined */
  runner = undefined

  // -- 收消息 ---------------------------------------------------------------

  /**
   * 缓存引用回复所需的上下文。
   *
   * `send_reply` 要求 `refmsg_uid`（被回复者 uid），可选 `refmsg_sec_uid` / `nickname` /
   * `refmsg_text`；而 Yunzai 的 `segment.reply(id)` 只给一个 message_id。所以每条消息都得把
   * 「谁发的、发了什么、在哪个会话」记下来等它反查。
   *
   * Map 按插入顺序迭代，超限时删最早的键即可，不必额外维护 LRU。
   */
  cacheMsg(message_id, ctx) {
    if (!message_id) return
    this.msgCache.set(JSON.stringify([ctx.self_id, ctx.conv_id, message_id]), ctx)
    if (this.msgCache.size > MSG_CACHE_LIMIT) this.msgCache.delete(this.msgCache.keys().next().value)
  }

  /**
   * 把网关事件里的内容子对象摊成 Yunzai 的 message 数组。
   *
   * 抖音一条消息只承载一种内容（纯文本 / 图 / 视频 / 语音 / 表情），所以这里最多产出一个媒体元素。
   * 图片与视频用的都是网关的**本地解密代理**链接，可以直接交给下游插件下载或转发。
   */
  makeContent(event, base) {
    const message = []
    const raw = []

    if (event.voice) {
      const voice = event.voice
      const url = voice.resource_url?.url_list?.find(value => /^https:\/\//i.test(value))
      message.push({ type: "record", file: url, url, duration: voice.duration,
        urls: voice.resource_url?.url_list,
        md5: voice.md5, waveform: voice.voice_wave, uri: voice.resource_url?.uri })
      return { message, raw_message: "[语音]" }
    }

    if (event.emoji) {
      // 表情消息的 text 是表情名（如「续火花」）。若按文本投递，表情名会被当成指令前缀去匹配，
      // 所以只投图片元素，表情名保留在 summary 与 raw_message 里。emoji.url 是明文 CDN 图，
      // 不经过 /img 代理，无需重写 host。
      const { url, display_name, width, height } = event.emoji
      message.push({ type: "image", file: url, url, asface: true, summary: display_name,
        width, height, image_type: event.emoji.image_type, sticker_id: event.emoji.sticker_id })
      raw.push(`[表情:${display_name || "未知"}]`)
      return { message, raw_message: raw.join("") }
    }

    if (event.text) {
      message.push({ type: "text", text: event.text })
      raw.push(event.text)
    }

    if (event.image) {
      const url = pickImageURL(event.image, base)
      message.push({
        type: "image",
        file: url,
        url,
        md5: event.image.md5,
        size: event.image.data_size,
        width: event.image.cover_width,
        height: event.image.cover_height,
      })
      raw.push("[图片]")
    }

    if (event.video) {
      const url = rewriteHost(event.video.play_url, base)
      message.push({
        type: "video",
        file: url,
        url,
        md5: event.video.md5,
        width: event.video.width,
        height: event.video.height,
        // tkey/skey 留给插件用 get_video_url 换 CDN 直链
        tkey: event.video.tkey,
        skey: event.video.skey,
        poster: pickImageURL(event.video.poster, base),
      })
      raw.push("[视频]")
    }

    return { message, raw_message: raw.join("") }
  }

  /**
   * 把网关的 `message` / `message_self` 事件投递成 Yunzai 事件。
   *
   * 会话映射：`is_group` 为真 → `message.group`（group_id 取 conv_id，即纯数字群号）；
   * 否则 → `message.private`（user_id 取 sender_id）。回消息时把事件里的 conv_id 原样传回，
   * 群/私信网关都能自己判定，所以两条路径共用同一套发送逻辑。
   *
   * 兼容旧网关缺少 sender_id 的自身消息。
   */
  makeMessage(client, event) {
    const self_id = event.self_uid
    const bot = Bot[self_id]
    if (!bot) return // 账号还没走完 connect 流程，丢弃早到的事件

    const isSelf = event.type === "message_self"
    const isGroup = event.is_group === true || isGroupConv(event.conv_id)
    const user_id = isSelf ? self_id : event.sender_id
    const { message, raw_message } = this.makeContent(event, client.base)
    const atBot = isGroup && parseMentions(bot,event,message)
    if (!isGroup && event.reference && message[0]?.type==="text") {
      const name=bot.profiles.users.get(self_id)?.nickname || bot.nickname
      const rest=event.text.slice((name?.length||0)+1)
      if(name && event.text.startsWith("@"+name) && /^\s+#jp/i.test(rest))message[0].text=rest.trimStart()
    }
    const profile = bot.profiles.remember(user_id, event.sender_sec_uid, event.sender_avatar, event.sender_nickname, event.sender_remark)
    const ref = event.reference
    let source
    if (ref) {
      bot.profiles.remember(ref.user_id, ref.sec_uid, undefined, ref.nickname)
      source = bot.history.quote(event, {
        ...this.makeContent(ref, client.base), forward_json: ref.forward_json, awe_type: ref.awe_type,
        snapshot_proto: ref.snapshot_proto, snapshot_pb_base64: ref.snapshot_pb_base64,
      })
      message.unshift({ type: "reply", id: source.message_id })
    }

    const data = {
      bot,
      self_id,
      post_type: "message",
      message_type: isGroup ? "group" : "private",
      ...(atBot && {atBot:true,atme:true}),
      sub_type: isSelf ? "self" : "friend",
      // 网关事件的 id 只是一个随机串（randID），不是 server_msg_id；
      // 但 Yunzai 的引用回复、去重都要一个稳定 id，所以直接用它。
      // 注意：**它不能用于撤回**——撤回要 server_msg_id，此处另存为 server_msg_id，详见 recallMsg。
      message_id: event.id,
      time: event.time,
      seq: bot.history.next,
      message_seq: bot.history.next,
      server_msg_id: event.server_msg_id,
      proto: event.proto,
      forward_json: event.forward_json,
      awe_type: event.awe_type,
      pb_base64: event.pb_base64,
      ...(source && { source, reply_id: source.message_id, getReply: async () => structuredClone(source) }),
      message,
      raw_message,
      user_id,
      sender: {
        user_id,
        nickname: profile?.nickname || (isSelf ? bot.nickname : ""),
        remark: profile?.remark || "",
        avatar: profile?.avatar,
        // 抖音的 sec_uid 是对外主键，很多下游接口要它，随事件带出去
        sec_uid: profile?.sec_uid,
      },
      /** 抖音会话 id，主动发消息时可直接复用 */
      conv_id: event.conv_id,
      account: event.account,
    }
    if (isGroup) data.group_id = event.conv_id

    // 保留角色、会话等信息，按消息补齐资料。
    if (isGroup) {
      let gml = bot.gml.get(data.group_id)
      if (!gml) {
        gml = new Map()
        bot.gml.set(data.group_id, gml)
      }
      gml.set(user_id, { ...gml.get(user_id), group_id: data.group_id, ...data.sender })
      if (!bot.gl.has(data.group_id))
        bot.gl.set(data.group_id, { group_id: data.group_id, group_name: "", conv_id: event.conv_id })
    } else if (!isSelf) {
      bot.fl.set(user_id, { ...bot.fl.get(user_id), ...data.sender, conv_id: event.conv_id })
    }

    if (profile) bot.profiles.apply(bot, user_id, {})
    const { bot: account, getReply, ...snapshot } = data
    this.spark?.incoming(bot, data)
    bot.history.record({ ...snapshot, nickname: data.sender.nickname })
    // 缓存引用回复上下文：send_reply 需要被回复者的 uid / sec_uid / 原文
    this.cacheMsg(data.message_id, {
      self_id, nickname: data.sender.nickname,
      conv_id: event.conv_id,
      user_id,
      sec_uid: event.sender_sec_uid,
      text: event.text || raw_message,
    })

    Bot.makeLog(
      "info",
      `${isGroup ? "群" : "好友"}消息${isSelf ? "(自己)" : ""}：${raw_message || "[空]"}`,
      `${self_id} <= ${isGroup ? `${data.group_id}, ${user_id}` : user_id}`,
      true,
    )
    Bot.em(`message.${data.message_type}`, data)
  }

  // -- 发消息 ---------------------------------------------------------------

  /**
   * 把 Yunzai 的 message 数组编译成一串网关动作。
   *
   * 抖音协议里一条消息只能是一种内容——没有 CQ 码那样的混排。所以「文字 + 图」必然是两条
   * 消息，这里的工作就是把 segment 数组切成若干个 `{ action, params }`：
   *
   *   - 连续的 text / at 会先攒进 `text` 缓冲，遇到媒体元素或数组结束时才 flush 成一条，
   *     避免把一句话拆成好几条发出去
   *   - `reply` 只影响**紧随其后**的那条文本（走 send_reply），媒体元素无法带引用，忽略
   *   - `record` 单发复用抖音语音资源，合并或本地音频转为带波形的短视频，`file` 使用临时直链
   *   - `node`（合并转发）整体编译为一张卡片，包括前后的说明文字
   *
   * @returns {Promise<Array<{action: string, params: object, log: string}>>}
   */
  async makeMsg(data, msg) {
    if (!Array.isArray(msg)) msg = [msg]
    if (msg.some(i => i?.type === "node"))
      return makeForward(msg, async seg => {
        if (seg.type === "video" || seg.type === "record") {
          const prepare = seg.type === "video" ? videoParams : voiceParams
          const asset = await data.bot.gateway.action("upload_video", await prepare(seg.file || seg.url))
          return { action: "send_video", params: { video: asset } }
        }
        return this.makeImage(data, seg)
      }, config.native_forward === true, config.forward_via_self === true,
      data.bot?.gateway?.features?.includes("forward_media"))
    const actions = []

    /** 待 flush 的文本缓冲 */
    let text = ""
    /** 下一条文本要引用的消息上下文（来自 segment.reply） */
    let reply

    const flush = () => {
      if (!text) return
      // 引用回复默认降级成纯文本，见 config.js 的 reply_quote：网关的 send_reply 虽然
      // 返回成功，抖音客户端却把这条消息渲染成空白。而 Yunzai 里 `reply(msg, true)`
      // 到处都是（本插件自己的每条指令回复都带 quote），照着发等于句句发不出来。
      if (reply && config.reply_quote) {
        // send_reply 的 refmsg_uid 是必填项；缓存里没有（比如引用的是重启前的消息）就退回纯文本。
        // nickname 兜个 uid：抖音昵称拿不到（网关未暴露用户解析），而空 nickname 是这条消息
        // 渲染成空白的一个疑点 —— 网页版真机抓包里它是有值的。
        actions.push({
          action: "send_reply",
          params: {
            text,
            refmsg_uid: reply.user_id,
            refmsg_sec_uid: reply.sec_uid,
            refmsg_text: reply.text,
            nickname: reply.nickname || String(reply.user_id || ""),
          },
          log: `[回复:${reply.user_id}]${text}`,
        })
      } else {
        actions.push({ action: "send_text", params: { text }, log: text })
      }
      text = ""
      reply = undefined
    }

    for (let i of msg) {
      if (typeof i !== "object") i = { type: "text", text: String(i) }

      switch (i.type) {
        case "text":
          text += i.text
          break

        case "at": {
          // 抖音私信/群聊没有 at 结构，只能退化成文本提示。at 全体同理。
          if (!config.at_to_text) break
          const name = i.name || (i.qq === "all" ? "全体成员" : i.qq)
          text += `@${name} `
          break
        }

        case "reply": {
          const ctx = this.msgCache.get(JSON.stringify([data.self_id, data.conv_id, i.id]))
          if (ctx) reply = ctx
          else if (i.qq) reply = { user_id: i.qq, text: i.text }
          else Bot.makeLog("debug", ["引用的消息不在缓存中，降级为普通文本", i.id], data.self_id)
          break
        }

        case "image": {
          // 先编译再决定要不要断句：上传成功是一条独立的 send_image，得先把攒着的文字发出去；
          // 降级成链接时反而应该并进文本缓冲，与前后的文字合成一条 —— 抖音一条消息只能一种
          // 内容，少发一条就少一次风控（见 makeImage）。
          const ret = await this.makeImage(data, i)
          if (ret.text) {
            text += ret.text
          } else {
            flush()
            actions.push(ret)
          }
          break
        }

        case "video":
          flush()
          actions.push({ action: "send_video", params: await videoParams(i.file || i.url), log: "[视频]" })
          break

        case "record":
          flush()
          if (data.bot?.gateway?.features?.includes("send_voice") &&
              /^douyin-user-audio-file\//.test(i.uri) && i.url && i.md5 && i.duration) {
            const voice = { resource_url:{uri:i.uri,url_list:i.urls?.length ? i.urls : [i.url]}, duration:i.duration, md5:i.md5, voice_wave:i.waveform || [] }
            actions.push({ action:"send_voice", params:{voice}, log:"[原生语音]" })
          } else actions.push({ action:"send_video", params:await voiceParams(i.file || i.url), log:"[语音转视频]" })
          break

        case "file": {
          const url = await Bot.fileToUrl(i.file, { name: i.name })
          text += `[文件:${i.name || ""}]${url}`
          break
        }

        case "raw":
          // 直通网关动作：segment.raw({ action: "send_emoji", params: {...} })
          flush()
          if (i.data?.action) actions.push({ action: i.data.action, params: i.data.params || {}, log: `[${i.data.action}]` })
          else text += Bot.String(i.data)
          break

        case "button":
        case "markdown":
          // 抖音没有按钮/富文本卡片（网关的 send_card 也未实现），直接忽略
          Bot.makeLog("debug", [`忽略不支持的消息段 ${i.type}`], data.self_id)
          break

        default:
          text += Bot.String(i)
      }
    }

    flush()
    return actions
  }

  /**
   * 把一个 image 段变成一条动作。
   *
   * 三条路，按「用户收到的是不是一张真图」排：
   *
   *   1. **直传**（默认，`image_direct`）由适配器加密上传。
   *   2. **网关 upload_image** 适合跨机部署，也用于直传失败时重试上传。
   *   3. **降级** —— 上面都不成时按 `image_fallback` 发链接或表情。
   *
   * @param {object} data 目标上下文
   * @param {object} seg image 段
   * @returns {Promise<{action: string, params: object, log: string}|{text: string}>}
   *   成功返回动作；降级成链接时返回 `{ text }`，由调用方并进文本缓冲
   */
  async makeImage(data, seg) {
    const buffer = await imageBuffer(seg.file || seg.url)

    // 优先使用已配置的本地上传路径
    const dir = config.image_direct === false ? "" : this.uploadDir(data)
    if (dir)
      try {
        // 尺寸在这里量：upload.js 不引 image-size，免得它为了一个尺寸而依赖上整条媒体链
        const image = await uploadImage(dir, buffer, sizeOf(buffer))
        return { action: "send_image", params: { image }, log: "[图片]" }
      } catch (err) {
        Bot.makeLog("warn", ["图片直传失败，改用网关 upload_image", err], data.self_id)
      }

    try {
      const image = await data.bot.gateway.action("upload_image", { data: buffer.toString("base64") })
      return { action: "send_image", params: { image }, log: "[图片]" }
    } catch (err) {
      if (seg.privateRecord || seg.staged) throw err
      return this.fallbackImage(data, seg, buffer, err)
    }
  }

  /**
   * 直传要用的网关工作目录（cookie.json 所在），没有就返回空串。
   *
   * 自动托管时是 runner 的工作目录；手动同机部署时是 `#jp目录` 记下的那个 client.dir，
   * 或配置里的 `gateway_dir`。跨机部署读不到对端文件，直传自然不可用。
   */
  uploadDir(data) {
    const client = data.bot?.gateway
    if (client?.slot) return client.dir || ""
    if (client && !client.managed && this.clients.get(client.base) === client) return client.dir || ""
    if (this.runner?.work) return this.runner.work
    if (client?.dir) return client.dir
    return config.gateway_dir || ""
  }

  /**
   * 发图彻底失败后的退路：换一个公网 URL，按 `image_fallback` 决定发图还是发链接。
   *
   * @param {Error} err 原始的上传错误，退路也失败时把它抛出去 —— 那才是问题的根
   */
  async fallbackImage(data, seg, buffer, err) {
    const mode = config.image_fallback || "auto"
    if (mode === "off") throw err
    Bot.makeLog("warn", ["图片上传失败，改用降级方式发送", err], data.self_id)

    // 换一个公网 URL。图床优先：它的地址本就是公网的、图也长期有效，而 fileToUrl 要把
    // Yunzai 的文件服务暴露到公网、链接还会过期（cfg.bot.file_to_url_time）。
    // 图床失败要接着往下走 fileToUrl —— 图床挂了不该让消息也跟着丢。
    let url
    let viaHost = false
    if (config.image_host?.url)
      try {
        url = await uploadToHost(buffer, seg.name)
        viaHost = true
      } catch (e) {
        Bot.makeLog("warn", ["图床上传失败，改用 Bot.fileToUrl", e], data.self_id)
      }

    if (!url)
      try {
        // 交 buffer 而不是 seg.file：字节已经在手上，让 fileToUrl 再按 http url 下一遍是
        // 白费一次往返，而它对 Buffer 会用 file-type 认出真实扩展名。
        url = await Bot.fileToUrl(buffer, { name: seg.name })
      } catch (e) {
        Bot.makeLog("error", ["图片转链接也失败", e], data.self_id)
        throw err
      }

    // send_emoji 让抖音客户端自己按 URL 取图。表情图不加密，但客户端对外部 URL 的支持
    // 并不可靠（实测发出去可能什么都不显示），所以这只是退路的退路。
    const reachable = isPublicHost(url.hostname)
    if (mode === "emoji" || (mode === "auto" && reachable)) {
      if (!reachable)
        Bot.makeLog(
          "warn",
          `图片链接的 host 是 ${url.hostname}，抖音客户端多半取不到图。${hostHint(viaHost)}`,
          data.self_id,
        )
      // 宽高交真实尺寸：网关对 send_emoji 缺省填 100×100，图会被压成方块
      const size = sizeOf(buffer)
      return {
        action: "send_emoji",
        params: {
          url: String(url),
          display_name: seg.summary || "[图片]",
          width: seg.width || size.width || 0,
          height: seg.height || size.height || 0,
        },
        log: viaHost ? "[图片→图床]" : "[图片→表情]",
      }
    }

    if (mode === "auto")
      Bot.makeLog(
        "warn",
        `图片改发链接了：${url.hostname} 不是公网地址，抖音客户端取不到图。${hostHint(viaHost)}`,
        data.self_id,
      )
    return { text: `[图片]${url}\n` }
  }

  /**
   * 发送一组消息。
   *
   * 返回值照 ICQQ 适配器的约定：单条动作直接返回该条结果，多条则聚合成
   * `{ message_id, data, error }`。`message_id` 取网关返回的 `server_msg_id`——这是撤回
   * 唯一认的标识（见 recallMsg），所以不能图省事用本地随机 id。
   *
   * @param {object} data 目标上下文：{ self_id, bot, conv_id, user_id?, group_id? }
   * @param {any} msg Yunzai 消息
   */
  async sendMsg(data, msg) {
    const target = data.group_id
      ? `${data.self_id} => ${data.group_id}`
      : `${data.self_id} => ${data.user_id}`

    let actions
    try {
      actions = await this.makeMsg(data, msg)
    } catch (err) {
      Bot.makeLog("error", ["消息编译失败", err], data.self_id)
      throw err
    }
    if (!actions.length) return { message_id: undefined, data: [], error: [] }

    Bot.makeLog("info", `发送消息：${actions.map(i => i.log?.includes("/jumpbyte/#") ? "[面板链接]" : i.log).join(" ")}`, target, true)

    const rets = { message_id: [], data: [], error: [] }
    for (const { action, params } of actions) {
      try {
        const payload = {
          conv_id: data.conv_id,
          // conv_short_id 是可选项，带上能让撤回/回复更稳（网关会回填自己学到的值）
          ...(data.conv_short_id ? { conv_short_id: data.conv_short_id } : {}),
          ...params,
        }
        let ret
        const forward = action === "send_forward" || action === "send_forward_staged"
        let text = params.text
        try {
          ret = await data.bot.gateway.action(action, payload)
        } catch (err) {
          // 只有明确未提交到抖音的请求可降级。超时或回执丢失时禁止补发。
          const safeFallback = action === "send_forward_staged" ? [404, 413, 422, 501] : [404, 413]
          if (!forward || !safeFallback.includes(err.code)) throw err
          text = summary(params.items)
          ret = await data.bot.gateway.action("send_text", {
            conv_id: data.conv_id, conv_short_id: data.conv_short_id, text,
          })
        }
        rets.data.push(ret)
        if (ret?.server_msg_id) {
          rets.message_id.push(ret.server_msg_id)
          this.spark?.capture(data.self_id,data.group_id ? "g:"+data.group_id : data.user_id,{
            mine:true, mid:ret.server_msg_id,
            kind:({send_video:"video",send_image:"image",send_voice:"record"}[action] || "text"), text:text || (forward ? "[聊天记录]" :
              ({send_video:"[视频]",send_image:"[图片]",send_voice:"[语音]",send_emoji:"[表情]"}[action] || "[消息]")),
          })
          // 自己发的消息也进缓存，方便随后引用自己的消息
          this.cacheMsg(ret.server_msg_id, {
            self_id: data.self_id,
            conv_id: ret.conv_id || data.conv_id,
            user_id: data.self_id,
            text: text || (forward ? "[聊天记录]" : undefined),
          })
          // emit_self 默认关闭，引用机器人发的卡片时仍能按服务端 ID 取到正文。
          if (forward && !text && data.bot.history) {
            const lines = params.items.map(item =>
              (item.nickname ? item.nickname + "：" : "") + itemLabel(item))
            data.bot.history.record({
              conv_id: data.conv_id, user_id: data.self_id, nickname: data.bot.nickname,
              message_id: String(ret.server_msg_id), server_msg_id: String(ret.server_msg_id),
              message: [{ type: "text", text: "[聊天记录]" }], raw_message: "[聊天记录]",
              forward_lines: lines, awe_type: 13600,
            })
          }
          // 记住 short_id，后续撤回带上更稳
          if (ret.conversation_short_id) data.conv_short_id = ret.conversation_short_id
        }
      } catch (err) {
        Bot.makeLog("error", ["发送消息错误", err], data.self_id)
        rets.error.push(err)
      }
    }

    // 全部失败时把错误抛出去，让上层（如 plugin.reply）能感知失败
    if (!rets.data.length && rets.error.length) throw rets.error[0]

    if (rets.data.length === 1)
      return { ...rets.data[0], message_id: rets.message_id[0], error: rets.error }
    return { ...rets, message_id: rets.message_id }
  }

  /**
   * 撤回消息。
   *
   * 网关的 `recall` 只认 `server_msg_id`，`event.id` 只是网关
   * 随机生成的事件 id。所以只有「自己发出去的消息」才撤得回（发送返回里有 server_msg_id）；
   * 撤别人的消息会被网关以 400 拒绝，这里提前判掉并给出明确日志。
   */
  async recallMsg(data, message_id) {
    if (!Array.isArray(message_id)) message_id = [message_id]
    const rets = []
    for (const id of message_id) {
      // server_msg_id 是纯数字串；事件 id 是 16 位十六进制，据此区分
      if (!/^\d+$/.test(String(id))) {
        Bot.makeLog(
          "warn",
          `撤回失败：${id} 不是 server_msg_id，抖音网关只能撤回本机发出的消息`,
          data.self_id,
        )
        rets.push(false)
        continue
      }
      Bot.makeLog("info", `撤回消息：${id}`, data.self_id)
      try {
        rets.push(
          await data.bot.gateway.action("recall", {
            conv_id: data.conv_id,
            ...(data.conv_short_id ? { conv_short_id: data.conv_short_id } : {}),
            server_msg_id: id,
          }),
        )
      } catch (err) {
        Bot.makeLog("error", ["撤回消息错误", err], data.self_id)
        rets.push(false)
      }
    }
    return rets.length === 1 ? rets[0] : rets
  }

  /**
   * 发表情（网关的 send_emoji）。
   *
   * 抖音表情本质是「一张 CDN 图 + 展示名」，Yunzai 没有对应的 segment，所以作为 bot 对象上的
   * 扩展方法暴露，插件按需调用：`bot.pickFriend(uid).sendEmoji(url, "[微笑]")`。
   */
  async sendEmoji(data, url, display_name = "", opts = {}) {
    Bot.makeLog("info", `发送表情：${display_name || url}`, data.self_id, true)
    const result = await data.bot.gateway.action("send_emoji", {
      conv_id: data.conv_id,
      url,
      display_name,
      ...opts,
    })
    if (result?.server_msg_id) this.spark?.capture(data.self_id,data.group_id ? "g:"+data.group_id : data.user_id,{
      mine:true, mid:result.server_msg_id, text:display_name || "[表情]", kind:"image",
      media:cdn(url),
    })
    return result
  }

  // -- 好友 / 群列表 --------------------------------------------------------

  /**
   * 用 `get_conversations` 一次性刷新 fl / gl / gml。
   *
   * 网关只有这一个列表接口，群和私信混在一起返回，所以三张表一起建：
   *   - `conv_type: 1`（私信）→ fl，user_id 取「成员里不是自己的那个 uid」
   *   - `conv_type: 2`（群聊）→ gl + gml
   *
   * 会话缺少昵称时复用之前的资料，再用 get_user_info 限量补齐。
   *
   * @param {string} self_id
   * @param {number} [count] 拉取条数，默认 50
   */
  async syncConversations(self_id, count = 200) {
    // 同一账号并发调用时复用同一个 Promise，避免重启瞬间打多次
    if (this.syncing.has(self_id)) return this.syncing.get(self_id)

    const bot = Bot[self_id]
    const task = (async () => {
      const data = await bot.gateway.action("get_conversations", { count })
      // 必须用 Array.isArray 判而不是解构默认值：网关的 convs 是 Go 的 nil slice 时
      // `json.Marshal` 出来是 `null`（见 internal/engine/convlist.go#parseConvListResp 的
      // `var out []Conversation`），而 `const { conversations = [] }` 的默认值只在属性为
      // undefined 时生效 —— null 会原样穿过去，随后 for...of 抛 not iterable。
      // 一个会话都没有（新号）或协议解析没命中，走的都是这条路。
      const conversations = Array.isArray(data?.conversations) ? data.conversations : []
      const panelGroups = new Set()
      for(const item of bot.fl.values())delete item.flame
      for (const conv of conversations) {
        // conv_id 是三张表的主键，解析没拿到（protobuf 字段缺失）就跳过这一条 ——
        // 空串当键会在 fl / gl 里留一条永远命中不了的脏记录
        if (!conv?.conv_id) continue
        for (const m of conv.members || []) bot.profiles.remember(m.uid, m.sec_uid, m.avatar, m.nickname, m.remark)
        if (conv.is_group || conv.conv_type === 2 || isGroupConv(conv.conv_id)) {
          panelGroups.add(conv.conv_id)
          bot.gl.set(conv.conv_id, {
            group_id: conv.conv_id,
            group_name: conv.group_name || conv.name || bot.gl.get(conv.conv_id)?.group_name || "",
            conv_id: conv.conv_id,
            conv_short_id: conv.conv_short_id,
            avatar: conv.avatar,
            owner_uid: conv.owner_uid,
            member_count: conv.members?.length || 0,
            last_msg_time: conv.last_msg_time,
          })
          const gml = new Map()
          for (const m of conv.members || [])
            if (m.uid) gml.set(m.uid, {
              group_id: conv.conv_id,
              user_id: m.uid,
              nickname: "",
              ...bot.profiles.users.get(m.uid),
              // role: 1 是群主，网关未细分管理员
              is_owner: m.role === 1,
              is_admin: m.role === 1,
            })
          bot.gml.set(conv.conv_id, gml)
        } else {
          // 私信会话：成员里剔掉自己就是对方
          const peer = (conv.members || []).find(m => m?.uid && m.uid !== self_id) || {}
          const parts = conv.conv_id.split(":")
          const pair = parts.slice(2)
          const user_id = peer.uid || (parts.length === 4 && pair.includes(self_id) &&
            pair.find(uid => /^\d+$/.test(uid) && uid !== self_id))
          if (!user_id || user_id === self_id) continue
          bot.fl.set(user_id, {
            ...bot.fl.get(user_id),
            user_id,
            nickname: "",
            ...bot.profiles.users.get(user_id),
            conv_id: conv.conv_id,
            conv_short_id: conv.conv_short_id,
            flame: conv.flame,
            avatar: bot.profiles.users.get(user_id)?.avatar || conv.avatar,
            last_msg_time: conv.last_msg_time,
          })
        }
      }
      // 保留旧群名供历史记录展示，只有这次同步到的群允许从面板发送。
      bot.panelGroups = panelGroups
      await bot.profiles.warm(bot, [self_id, ...bot.fl.keys(), ...bot.profiles.users.keys()])
      Bot.makeLog(
        "info",
        `同步会话：联系人 ${bot.fl.size} 个，群 ${bot.gl.size} 个`,
        self_id,
      )
      return conversations.length
    })().finally(() => this.syncing.delete(self_id))

    this.syncing.set(self_id, task)
    return task
  }

  // 单独保留互关关系，避免把群成员、单向关注和私信混作好友。
  async mutualFriends(bot) {
    // 先用网关当前登录进行普通授权查询。未开启浏览器时，连后台任务也不启动 Chromium。
    try {
      return await this.gatewayFriends(bot)
    } catch(err) {
      if (!this.spark?.browserEnabled || !this.spark.web.binding(bot.uin)) throw err
    }
    const web = await this.spark.web.read(bot)
    if (web) {
      for (const [id,row] of web.friends) {
        const user = bot.profiles.apply(bot,id,row)
        web.friends.set(id,{user_id:id,...user})
      }
      return {...web,source:"网页"}
    }
    throw Error("网页端未登录")
  }

  async gatewayFriends(bot) {
    const friends = new Map()
    let offset = 0
    for (let i = 0; i < 500; i++) {
      const page = await bot.gateway.action("get_friends", { offset })
      if (!Array.isArray(page?.friends) || typeof page.has_more !== "boolean")
        throw Error("网关未提供有效好友分页")
      for (const row of page.friends) {
        if (typeof row?.uid!=="string" || !/^[1-9]\d{0,19}$/.test(row.uid)) throw Error("好友 UID 无效")
        if (row.uid === bot.uin) continue
        const id = String(row.uid)
        const user = bot.profiles.apply(bot, id, row)
        friends.set(id, { user_id: id, ...user })
      }
      if (!page.has_more) return { friends, partial: false, source:"网关" }
      if (!Number.isSafeInteger(page.next_offset) || page.next_offset <= offset) break
      offset = page.next_offset
    }
    return { friends, partial: true }
  }

  /** `#jp会话` 与 bot.getFriendMap 共用 */
  async getFriendMap(self_id) {
    await this.syncConversations(self_id).catch(err =>
      Bot.makeLog("error", ["同步会话失败", err], self_id),
    )
    return Bot[self_id].fl
  }

  async getGroupMap(self_id) {
    await this.syncConversations(self_id).catch(err =>
      Bot.makeLog("error", ["同步会话失败", err], self_id),
    )
    return Bot[self_id].gl
  }

  async getMemberMap(self_id, group_id) {
    if (!Bot[self_id].gml.has(group_id)) await this.getGroupMap(self_id)
    return Bot[self_id].gml.get(group_id) || new Map()
  }

  // -- pick 三件套 ----------------------------------------------------------

  /**
   * pickFriend —— 私信会话句柄。
   *
   * conv_id 的来源有三处，优先级从高到低：
   *   1. 事件透传的 conv_id（最可靠，直接来自协议）
   *   2. fl 缓存里的 conv_id（来自 get_conversations）
   *   3. 用 self_id + user_id 自己拼（buildConvID，复刻网关的排序规则）
   * 前两者拿不到时才走第 3 步，这样即便没同步过会话，主动私信也能发得出去。
   */
  pickFriend(self_id, user_id, ctx = {}) {
    user_id = String(user_id)
    const info = Bot[self_id].fl.get(user_id) || Bot[self_id].profiles.users.get(user_id) || {}
    const i = {
      ...info,
      ...ctx,
      self_id,
      bot: Bot[self_id],
      user_id,
      conv_id: ctx.conv_id || info.conv_id || buildConvID(self_id, user_id),
      conv_short_id: ctx.conv_short_id || info.conv_short_id,
    }
    return {
      ...i,
      sendMsg: msg => this.sendMsg(i, msg),
      recallMsg: message_id => this.recallMsg(i, message_id),
      sendFile: (file, name) => this.sendMsg(i, segment.file(file, name)),
      sendEmoji: (url, name, opts) => this.sendEmoji(i, url, name, opts),
      makeForwardMsg: Bot.makeForwardMsg,
      sendForwardMsg: msg => this.sendMsg(i, msg?.type === "node" ? msg : { type: "node", data: msg }),
      getInfo: () => Bot[self_id].fl.get(user_id) || i,
      getUserInfo: () => i.bot.getUserInfo(user_id),
      getAvatarUrl: () => i.bot.getAvatarUrl(user_id),
      ...i.bot.history.handles(i.conv_id),
    }
  }

  /**
   * pickGroup —— 群会话句柄。群的 conv_id 就是群号本身，所以不需要拼装。
   */
  pickGroup(self_id, group_id, ctx = {}) {
    const info = Bot[self_id].gl.get(group_id) || {}
    const i = {
      ...info,
      ...ctx,
      self_id,
      bot: Bot[self_id],
      group_id,
      conv_id: String(group_id),
      conv_short_id: ctx.conv_short_id || info.conv_short_id,
    }
    return {
      ...i,
      sendMsg: msg => this.sendMsg(i, msg),
      recallMsg: message_id => this.recallMsg(i, message_id),
      sendFile: (file, name) => this.sendMsg(i, segment.file(file, name)),
      sendEmoji: (url, name, opts) => this.sendEmoji(i, url, name, opts),
      makeForwardMsg: Bot.makeForwardMsg,
      sendForwardMsg: msg => this.sendMsg(i, msg?.type === "node" ? msg : { type: "node", data: msg }),
      getInfo: () => Bot[self_id].gl.get(group_id) || i,
      getAvatarUrl: () => info.avatar,
      ...i.bot.history.handles(i.conv_id),
      getMemberMap: () => this.getMemberMap(self_id, group_id),
      getMemberArray: async () => Array.from((await this.getMemberMap(self_id, group_id)).values()),
      getMemberList: async () => Array.from((await this.getMemberMap(self_id, group_id)).keys()),
      pickMember: user_id => this.pickMember(self_id, group_id, user_id),
    }
  }

  /**
   * pickMember —— 群成员句柄。
   *
   * 抖音群里没有「私聊群成员」以外的成员操作（禁言/踢人协议未实现），所以成员的 sendMsg
   * 直接复用 pickFriend——语义上就是给这个人发私信，与 ICQQ 的 asMember 相反但符合抖音实际。
   */
  pickMember(self_id, group_id, user_id) {
    user_id = String(user_id)
    const info = Bot[self_id].gml.get(group_id)?.get(user_id) || {}
    Bot[self_id].profiles.remember(user_id, info.sec_uid, info.avatar, info.nickname, info.platform_remark)
    return {
      ...this.pickFriend(self_id, user_id),
      ...info,
      self_id,
      group_id,
      user_id,
      getInfo: () => Bot[self_id].gml.get(group_id)?.get(user_id) || info,
    }
  }

  // -- 连接 -----------------------------------------------------------------

  /**
   * 注册一个账号到 `Bot[self_id]`。
   *
   * 这里的字段不是随便挑的，都是框架会读的：
   *   - `adapter` / `version` → `prepareEvent` 用来填 `adapter_id` / `adapter_name`
   *   - `uin` → 日志与 `#状态` 用；注意 Bot 本体是 Proxy，缺失的属性会向各 bot 回落
   *   - `stat.start_time` → `#状态` 里的在线时长（秒级时间戳）
   *   - `fl` / `gl` / `gml` → 好友表 / 群表 / 群成员表，很多插件直接读
   *   - `pickFriend` / `pickUser` / `pickGroup` / `pickMember` → 事件与插件的统一入口
   */
  makeBot(self_id, client, account = {}) {
    const bot = {
      adapter: this,
      /** 网关客户端，插件可用 bot.gateway.action(名, 参数) 直调任意网关动作 */
      gateway: client,
      /** ws 引用：Bot.cleanupBotConnection 按它清理断开的连接 */
      get ws() {
        return client.ws
      },
      uin: self_id,
      self_id,
      sec_uid: account.sec_uid,
      nickname: account.name || "",
      avatar: account.avatar,
      profiles: new Profiles(config.local_remarks?.[self_id]),
      history: new MessageHistory(),
      getUserInfo: async (uid = self_id) => {
        const user = await bot.profiles.get(bot, uid)
        return { user_id: String(uid), ...user }
      },
      getAccounts: () => client.action("get_accounts"),
      async resolveQuote(source, conv_id) {
        if (!source?.server_msg_id || source.conv_id !== conv_id || source.pb_base64 || !source.embedded)
          return source
        try {
          const row = await client.action("get_message", {
            conv_id, server_msg_id: source.server_msg_id, conv_short_id: bot.gl.get(conv_id)?.conv_short_id,
          })
          if (!row?.pb_base64 || !row.proto?.length || row.conv_id !== conv_id ||
              row.server_msg_id !== source.server_msg_id || !row.sender_id ||
              (source.user_id && row.sender_id !== source.user_id)) return source
          const content = bot.adapter.makeContent(row, client.base)
          return {
            ...source, ...(content.message.length ? content : {}), embedded: false,
            user_id: row.sender_id, awe_type: row.awe_type || source.awe_type,
            forward_json: row.forward_json || source.forward_json,
            pb_base64: row.pb_base64, proto: row.proto, pb_origin: "server",
          }
        } catch {
          return source
        }
      },
      getVideoUrl: async (tkey, skey) => {
        const video = await client.action("get_video_url", { tkey, skey })
        return { ...video, play_url: rewriteHost(video.play_url, client.base) }
      },
      getAvatarUrl: (uid = self_id) => bot.profiles.avatar(bot, uid),
      version: {
        id: this.id,
        name: this.name,
        version: this.version,
      },
      stat: {
        start_time: account.online_since || Math.floor(Date.now() / 1000),
        recv_msg_cnt: 0,
        sent_msg_cnt: 0,
      },
      /** 网关侧账号状态：offline / connecting / online / invalid / disabled */
      state: account.state,

      fl: new Map(),
      gl: new Map(),
      gml: new Map(),

      pickFriend: user_id => this.pickFriend(self_id, user_id),
      get pickUser() {
        return this.pickFriend
      },
      pickGroup: group_id => this.pickGroup(self_id, group_id),
      pickMember: (group_id, user_id) => this.pickMember(self_id, group_id, user_id),

      getFriendMap: () => this.getFriendMap(self_id),
      getFriendList: async () => [...(await bot.getFriendMap()).keys()],
      getFriendArray: async () => [...(await bot.getFriendMap()).values()],
      getMutualFriends: () => this.mutualFriends(bot),
      getGroupMap: () => this.getGroupMap(self_id),
      getMemberMap: group_id => this.getMemberMap(self_id, group_id),
      /** 与 ComWeChat 保持一致的别名，部分插件按这个名字调用 */
      getGroupMemberMap: group_id => group_id == null ? this.getGroupMap(self_id) : this.getMemberMap(self_id, String(group_id)),

      /** 直调网关动作，如 sendApi("get_video_url", { tkey, skey }) */
      sendApi: (action, params) => client.action(action, params),
    }
    bot.profiles.remember(self_id, account.sec_uid, account.avatar, account.name)
    Bot[self_id] = bot
    return bot
  }

  // 首次遇见的发言人最多等 800ms。按会话排队，防止引用先于原文入库。
  deliverMessage(client, event) {
    const bot = Bot[event.self_uid]
    if (!bot || bot.gateway !== client) return
    const key = event.self_uid + "/" + event.conv_id
    const previous = this.messageQueues.get(key)
    const task = (async () => {
      if (previous) await previous
      const uid = event.sender_id
      if (uid && event.sender_sec_uid && !event.sender_nickname && !bot.profiles.users.get(uid)?.nickname) {
        bot.profiles.remember(uid, event.sender_sec_uid)
        let timer
        try {
          await Promise.race([bot.getUserInfo(uid), new Promise(resolve => { timer = setTimeout(resolve, 800) })])
        } finally {
          clearTimeout(timer)
        }
      }
      if (Bot[event.self_uid] === bot) this.makeMessage(client, event)
    })().catch(err => Bot.makeLog("error", ["接收消息失败", err.message], event.self_uid))
      .finally(() => {
        if (this.messageQueues.get(key) === task) this.messageQueues.delete(key)
      })
    this.messageQueues.set(key, task)
    return task
  }

  /**
   * 处理一条网关事件。
   *
   * `connect` / `disconnect` 是**账号**（抖音号本身）的上下线，与 WS 连接的通断是两回事：
   * WS 断了走 GatewayClient 的自动重连；账号掉线只需更新状态，Bot 对象保留，
   * 否则每次抖音端网络抖动都要重建一次 Bot，插件持有的引用会失效。
   */
  onEvent(client, event) {
    switch (event.type) {
      case "message":
        if (Bot[event.self_uid]) Bot[event.self_uid].stat.recv_msg_cnt++
        this.deliverMessage(client, event)
        break

      case "message_self":
        // 默认不投递：容易与自身回复形成回环
        if (config.emit_self) this.makeMessage(client, event)
        else if (this.spark && Bot[event.self_uid]?.gateway === client)
          this.spark.incoming(Bot[event.self_uid],{...this.makeContent(event,client.base),
            message_type:event.is_group || isGroupConv(event.conv_id) ? "group" : "private",
            proto:event.proto, awe_type:event.awe_type, sub_type:"self", conv_id:event.conv_id, server_msg_id:event.server_msg_id})
        break

      case "connect": {
        const bot = Bot[event.self_uid]
        if (bot) {
          bot.state = "online"
          Bot.makeLog("mark", `抖音账号已上线(${event.reason})`, event.self_uid)
        }
        break
      }

      case "disconnect": {
        const bot = Bot[event.self_uid]
        if (bot) {
          bot.state = "offline"
          Bot.makeLog("warn", `抖音账号已离线(${event.reason})`, event.self_uid)
        }
        break
      }

      default:
        Bot.makeLog("debug", ["未知事件", event], client.logId)
    }
  }

  /**
   * 补全网关配置。
   *
   * 同机部署时地址与 token 都能从网关的 `bot.json` 读出来（见 Model/gateway.js 说明），
   * 手填的那份优先——用户显式写了就尊重，只用文件补空缺的字段。
   *
   * @param {object} conf { url?, token?, name?, dir? }
   * @returns {Promise<object>} 补全后的配置，附带 dir 供二维码监视用
   */
  async resolveConf(conf) {
    const dir = conf.dir || (!conf.extra && config.gateway_dir)
    if (!dir) return conf
    try {
      const info = await readGatewayConf(dir)
      return {
        ...conf,
        dir,
        url: conf.url || info.url,
        token: conf.token || info.token,
      }
    } catch (err) {
      // 目录读不到不是致命错误：手填了地址与 token 照样能连，只是没有二维码推送
      Bot.makeLog("warn", ["网关目录不可用，仅影响二维码推送", err.message], this.name)
      return conf
    }
  }

  /**
   * 连接一个网关。
   *
   * 流程：补全配置 → `/health` 探活拿 self_id → 建 Bot 对象 → 连 WS 事件流 → `Bot.em("connect.*")`。
   *
   * 先 health 再连 WS 是有意的：health 免鉴权，能把「网关没起来」和「token 不对」区分开；
   * 而且账号 uid 只能从 health / hello 里拿，Bot 对象必须先有 self_id 才能建。
   *
   * @param {object} rawConf 配置项 { url, token, name, dir }
   * @param {function} [send] 反馈函数，配置指令用它把过程回给用户
   * @returns {Promise<string|false>} 成功返回 self_id，失败返回 false
   */
  async connect(rawConf, send = () => {}) {
    const conf = await this.resolveConf(rawConf)
    if (!conf.url) {
      const msg = "网关地址为空：请用 #jp设置 <地址> [token]，或用 #jp目录 <网关目录> 自动读取"
      Bot.makeLog("error", msg, this.name)
      send(msg)
      return false
    }
    const client = new GatewayClient(conf)
    client.slot = rawConf.slot
    client.managed = Boolean(client.slot || (this.runner && rawConf.dir === this.runner.work))

    // 同一网关重复连接（如改配置后重设）先断掉旧的，避免两条 WS 收到重复事件
    const old = this.clients.get(client.base)
    if (old && (client.slot || old.slot)) return false
    if (old) old.close()
    this.clients.set(client.base, client)

    let info
    try {
      info = await client.health()
    } catch (err) {
      const msg = `网关 ${client.base} 无法访问：${err.message}`
      Bot.makeLog("error", msg, this.name)
      send(msg)
      this.clients.delete(client.base)
      return false
    }

    client.features = info.features || []
    if (info.protocol !== 1)
      Bot.makeLog(
        "warn",
        `网关协议版本 ${info.protocol} 与适配器预期(1)不一致，可能存在不兼容`,
        client.logId,
      )

    const account = info.accounts?.[0]
    if (!account?.uid) {
      const msg = `网关 ${client.base} 未登录抖音账号，请先在 jumpbyte-bot 侧完成登录`
      Bot.makeLog("error", msg, this.name)
      send(msg)
      this.clients.delete(client.base)
      return false
    }

    const self_id = account.uid
    if ((client.slot && (client.slot !== self_id || Bot[self_id])) ||
        (this.spark?.accounts.get(self_id)?.gateway && !this.spark.accounts.get(self_id).gateway.closed)) {
      this.clients.delete(client.base)
      client.close()
      Bot.makeLog("warn","该抖音 UID 已接入，跳过重复网关", self_id)
      return false
    }
    const bot = this.makeBot(self_id, client, account)
    client.onEvent = event => {
      if (!client.closed && (!client.slot || event.self_uid===client.slot)) this.onEvent(client, event)
    }
    client.onAccounts = accounts => {
      const current = accounts.find(i => i.uid === self_id)
      if (current?.state) bot.state = current.state
    }

    // 等首帧 hello 才算连上：token 错误时网关是「先升级再发 error 帧后断开」，
    // 只有等到 hello 或 error 才能真正判定成败。
    if (!(await client.connect(true))) {
      const msg = client.tokenError
        ? `网关 ${client.base} 鉴权失败：${client.tokenError}`
        : `网关 ${client.base} 事件流连接失败`
      Bot.makeLog("error", msg, this.name)
      send(msg)
      client.close()
      this.clients.delete(client.base)
      delete Bot[self_id]
      return false
    }

    this.spark?.attach(bot)
    // 会话列表不阻塞上线：网关要现拉抖音接口，慢或失败都不该拖住启动
    this.syncConversations(self_id).catch(err =>
      Bot.makeLog("error", ["同步会话失败", err], self_id),
    ).finally(() => bot.getAvatarUrl())

    // 同机部署时盯住 qrcode.png：cookie 失效后网关会重新出码。这里只**记下**那张码并提醒
    // 主人来取（见 gateway.js 的「二维码为什么不主动推」），码本身由 #jp登录 回给下指令的人。
    if (!client.slot && conf.dir && config.qr_push)
      watchQRCode(conf.dir, file => {
        recordQRCode(conf.dir, file)
        notifyQRCode(conf.name || client.base)
      })

    Bot.makeLog(
      "mark",
      `${this.name}(${this.id}) ${this.version} 已连接${conf.name ? ` [${conf.name}]` : ""}`,
      self_id,
    )
    // Bot.uin 的唯一入口是 connect 事件，见 lib/events/connect.js
    Bot.em(`connect.${self_id}`, { self_id, bot })
    send(`抖音账号 ${self_id} 已连接`)
    return self_id
  }

  /**
   * 断开并注销一个网关（删配置时用）。
   *
   * 除了断连接，还要撤掉二维码监视 —— 否则删掉的网关重新出码时仍会推送。
   * @param {string} base 归一化后的网关地址
   */
  disconnect(base) {
    const client = this.clients.get(base)
    if (!client) return false
    if (client.dir) unwatchQRCode(client.dir)
    client.close()
    this.clients.delete(base)
    return true
  }

  /**
   * 自动模式：把网关跑起来，返回它的接入配置。
   *
   * 这是「不用手动跑网关」的落点 —— 检测 Go（缺了装便携版）、取源码、编译、起进程、
   * 等端口就绪，然后从它自己生成的 `bot.json` 读出地址与 token 接进来。
   *
   * 二维码监视在 `up()` **之前**就挂上：首次登录的码是在网关启动那一刻写出来的（网关
   * `runCli()` 一开头就 LoadAccount，读不到 cookie.json 立刻进扫码），等连接成功再挂
   * （`connect()` 里那次）就永远等不到那个码 —— 连不上正是因为它在等扫码。
   * `watchQRCode` 按文件路径去重，所以后面 `connect()` 里再调一次不会重复注册。
   *
   * 全程失败都只 warn 不抛：自动化是便利而非必需，装不上 Go 或编译失败时，用户仍应能用
   * `#jp设置` 接一个手动跑的网关。把 Yunzai 启动流程搞崩才是真的帮倒忙。
   *
   * @param {(msg: string) => void} [send] 反馈函数，`#jp安装` 用它把进度回给用户
   * @param {object} [opts] 透传给 `runner.up()`，`#jp安装` 用来强制更新/重编
   * @returns {Promise<object|undefined>} 网关接入配置 { url, token, dir, name }，失败返回 undefined
   */
  async startGateway(send = () => {}, opts = {}) {
    const auto = config.auto || {}
    this.runner ??= new GatewayRunner(auto)
    const onLog = msg => {
      Bot.makeLog("mark", msg, this.name)
      send(msg)
    }

    // 网关在等短信验证码时私信提醒主人。二维码那半由 watchQRCode 负责，这半只能靠日志 ——
    // 短信提示网关只打在 stdout 上，没有对应的文件可监视。不提醒的话手机号登录的账号
    // cookie 半夜失效就会一直卡着，直到用户想起来看 #jp状态。
    this.runner.onSignal ??= (kind, m) => {
      if (kind === "sms") pushSmsPrompt(m[1], auto.name || "自动托管")
    }

    // 先建目录再监视：chokidar 监视单个文件时盯的是它的父目录，父目录不存在就什么都收不到，
    // 而首次部署时工作目录要等 prepareWork() 才建出来。
    //
    // 这个监视与 `qr_push` 无关，所以不受它开关：`recordQRCode` 只是往内存里记一条
    // 「最新的码在哪」，`#jp登录` 靠它才拿得到码。`qr_push` 管的只是要不要**主动提醒**。
    await Bot.mkdir(this.runner.work)
    const watcher = watchQRCode(this.runner.work, file => {
      recordQRCode(this.runner.work, file)
      notifyQRCode(auto.name || "自动托管", "需要登录")
    })
    // 等首次扫描完成再往下走。chokidar 的初始扫描是异步的，扫描期间出现的文件会被
    // `ignoreInitial` 当成「原本就有」而不触发事件 —— 而热启动（源码在、跳过编译）时
    // 从这里到 spawn 只有一两百毫秒，正好可能撞上，结果就是首次的码悄悄丢了。
    if (watcher) await new Promise(r => watcher.once("ready", r))

    try {
      await this.runner.up({
        onLog,
        update: auto.update,
        wait: Number(auto.wait) || 90,
        ...opts,
      })
    } catch (err) {
      // 进程活着只是还没就绪（多半在等扫码）时不算失败：二维码监视已经在跑，
      // 用户扫完码网关自己会连上，这里返回配置让 load() 挂上后台重试。
      const msg = `网关自动启动失败：${err.message}`
      Bot.makeLog("error", msg, this.name)
      send(`${msg}\n可用 #jp日志 看网关输出，或关掉 auto.enable 改手动模式`)
      if (!this.runner.proc) return undefined
    }
    return { dir: this.runner.work, name: auto.name || "自动托管" }
  }

  /**
   * 网关还在等人扫码时，后台盯着它，一就绪就接进来。
   *
   * 首次登录是分钟级的人工操作（收码 → 打开 App → 扫 → 确认），不能让 Yunzai 的启动流程
   * 一直堵在这儿，也不能就此放弃 —— 否则用户扫完码却发现要再 `#重启` 一次才生效。
   *
   * 轮询 `/health` 而不是认网关日志里的「已启动」那行：`/health` 是适配器本来就依赖的契约，
   * 而日志文案会随网关迭代变。
   *
   * @param {object} conf 网关接入配置
   * @param {number} [minutes] 最长等待分钟数
   */
  async awaitGateway(conf, minutes = 30) {
    for (let i = 0; i < minutes * 12; i++) {
      await Bot.sleep(5000)
      // 进程没了（且不是我们主动停的）就别再等：重启逻辑会自己拉起来并再走一遍 load 之外的路径
      if (!this.runner?.proc && !this.runner?.adopted) {
        if (this.runner?.stopping) return false
        continue
      }
      if (!(await this.runner.probeHealth())) continue
      Bot.makeLog("mark", "网关已就绪，正在接入", this.name)
      if (await this.connect(conf)) return true
    }
    Bot.makeLog(
      "warn",
      `等了${minutes}分钟网关仍未登录成功，放弃自动接入；登录完成后用 #jp启动 或 #重启 接入`,
      this.name,
    )
    return false
  }

  /**
   * 适配器加载入口，由 ListenerLoader 在插件加载完成后调用。
   *
   * 三条路径，按「用户要操心的事」从少到多排：
   *
   *   1. **自动模式**（`auto.enable`，默认）—— 什么都没配时自己把网关跑起来再接入。
   *      装完插件重启就能用，用户只需扫一次码。
   *   2. **手动同机** —— 用户自己跑了网关并配了 `gateway_dir`（或用过 `#jp目录`）。
   *   3. **手动跨机** —— 配置里有 `bot` 条目，逐个连。
   *
   * 逐个串行连接：网关的 health/hello 都很快，串行能让日志顺序可读，
   * 失败也只影响单个账号（connect 内部已吞掉异常）。
   */
  async load() {
    this.warnConfig()

    const list = config.bot.filter(i => i?.url || i?.dir)
    if (!list.length && config.gateway_dir) list.push({ dir: config.gateway_dir })

    // 没有任何手工配置时才自动托管：用户已经手填过网关就说明他自己管着，别再多起一个进程
    let auto
    if (!list.length && config.auto?.enable) {
      auto = await this.startGateway()
      if (auto) list.push(auto)
    }

    for (const item of config.extra_bot || []) if (item?.url || item?.dir) list.push({ ...item, extra:true })
    for (const conf of list) {
      const ok = await this.connect(conf)
      // 自动托管的网关连不上，通常只是还在等首次扫码 —— 后台接着等，别让用户再重启一次
      if (!ok && conf === auto && this.runner?.proc)
        this.awaitGateway(conf).catch(err => Bot.makeLog("error", ["等待网关就绪出错", err], this.name))
    }
    await this.pool?.restore()
  }

  /**
   * 启动时挑出几种「配置写着，但注定不生效」的组合，在日志里说清楚。
   *
   * 为什么值得专门写：框架的 `makeConfig` 是 `_.merge(默认值, YAML)` —— **文件里的值覆盖
   * 默认值**。于是插件升级时改的默认值对已有用户完全无效，他们的 `config/jumpbyte.yaml`
   * 里还是旧版本那个值。`image_fallback` 从 `link` 改成 `auto` 就踩了这个：老用户配了图床、
   * 图也传上去了，却因为 `link` 档的语义是「总是发链接」而永远收到一行 URL，日志里一切正常。
   *
   * 这类问题没有任何报错，只能主动检查并说出来。
   */
  warnConfig() {
    const host = String(config.image_host?.url || "").trim()

    if (host && config.image_fallback === "link")
      Bot.makeLog(
        "warn",
        [
          "配置了图床（image_host.url），但 image_fallback 是 link —— 走到退路时图会以「一行链接」发出去，不显示为图片。",
          "把 config/jumpbyte.yaml 的 image_fallback 改成 auto 再 #重启 即可。",
          "（旧版本的默认值是 link，升级不会自动改已有配置文件）",
        ].join("\n"),
        this.name,
      )

    if (host && !/^https?:\/\//.test(host))
      Bot.makeLog(
        "warn",
        `image_host.url 不是 http(s) 地址（${host}），发图会跳过图床。正确形如 http://1.2.3.4:5733/api/upload`,
        this.name,
      )

    if (config.image_fallback === "off")
      Bot.makeLog(
        "warn",
        "image_fallback 是 off：直传失败时整条消息会连文字一起发不出去（渲染图类插件会完全哑掉）",
        this.name,
      )
  }
}


