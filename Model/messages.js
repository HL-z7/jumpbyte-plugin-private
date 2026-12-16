// 每个账号独立缓存。seq 仅在本次连接内有效，服务端 ID 始终保留为字符串。
export class MessageHistory {
  rows = new Map()
  next = 1
  bytes = 0

  record(row) {
    const seq = this.next++
    const copy = structuredClone({ ...row, seq, message_seq: seq })
    const size = Buffer.byteLength(JSON.stringify(copy))
    this.rows.set(seq, { copy, size })
    this.bytes += size
    while (this.rows.size > 500 || this.bytes > 8 * 1024 * 1024) {
      const first = this.rows.keys().next().value
      this.bytes -= this.rows.get(first).size
      this.rows.delete(first)
    }
    return copy
  }

  list(conv) {
    return Array.from(this.rows.values(), item => item.copy).filter(m => m.conv_id === conv)
  }

  find(conv, id) {
    const list = this.list(conv)
    return list.findLast(m => m.message_id === String(id) || m.server_msg_id === String(id))
      || list.findLast(m => m.source?.message_id === String(id) || m.source?.server_msg_id === String(id))?.source
  }

  handles(conv) {
    return {
      getMsg: async id => structuredClone(this.find(conv, id)),
      getChatHistory: async (seq, count = 20) => {
        const rows = this.list(conv)
        const end = seq == null || seq === 0 ? rows.length - 1 : rows.findIndex(m => m.seq === Number(seq))
        if (end < 0) {
          const source = rows.findLast(m => m.source?.seq === seq)?.source
          return source ? [structuredClone(source)] : []
        }
        return structuredClone(rows.slice(Math.max(0, end + 1 - Math.max(1, count)), end + 1))
      },
    }
  }

  quote(event, content) {
    const ref = event.reference
    const conv = event.conv_id
    // 抖音部分版本只嵌入原文。只有同一会话、同一作者、内容唯一时才关联 PB。
    let hit
    if (ref.message_id) hit = this.find(conv, ref.message_id)
    else if (ref.user_id && content.raw_message) {
      const matches = this.list(conv).filter(m => m.user_id === ref.user_id &&
        m.raw_message === content.raw_message &&
        JSON.stringify(m.message.filter(i => i.type !== "reply")) === JSON.stringify(content.message))
      if (matches.length === 1) hit = matches[0]
    }
    if (hit && (!ref.user_id || ref.user_id === hit.user_id)) {
      const { source, ...original } = hit
      return structuredClone(original)
    }
    return {
      ...content, conv_id: conv, user_id: ref.user_id, nickname: ref.nickname,
      sender: { user_id: ref.user_id, nickname: ref.nickname, sec_uid: ref.sec_uid },
      message_id: "ref:" + event.id, server_msg_id: ref.message_id || undefined, seq: -this.next,
      embedded: true,
    }
  }
}

// 从已同步会话、实时事件和引用中积累 uid → sec_uid 映射。
export class Profiles {
  constructor(local = {}) {
    this.local = local
  }

  users = new Map()
  pending = new Map()

  remember(uid, sec_uid, avatar, nickname, remark) {
    if (!uid) return
    uid = String(uid)
    const user = this.users.get(uid) || {}
    if (sec_uid) user.sec_uid = sec_uid
    if (avatar) user.avatar = avatar
    if (nickname) user.nickname = nickname
    if (remark) user.platform_remark = remark
    user.remark = this.local[uid] || user.platform_remark || ""
    this.users.set(uid, user)
    return user
  }

  retryAt = new Map()

  apply(bot, uid, info) {
    const user = this.remember(uid, info.sec_uid, info.avatar, info.nickname, info.remark)
    if (!user) return
    if (uid === bot.uin) Object.assign(bot, user)
    if (bot.fl.has(uid)) Object.assign(bot.fl.get(uid), user)
    for (const group of bot.gml.values()) {
      if (group.has(uid)) Object.assign(group.get(uid), user)
    }
    return user
  }

  async get(bot, uid, field = "nickname") {
    if (!uid) return
    uid = String(uid)
    const friend = bot.fl.get(uid)
    const user = this.remember(uid, friend?.sec_uid, undefined, friend?.nickname, friend?.platform_remark)
    if (this.pending.has(uid)) return this.pending.get(uid)
    if (user[field] || Date.now() < this.retryAt.get(uid)) return user
    const sec_uid = user.sec_uid || (uid.startsWith("MS4") ? uid : undefined)
    if (!sec_uid && uid !== bot.uin) return user
    const task = (async () => {
      try {
        const info = await bot.gateway.action("get_user_info", { uid, sec_uid })
        if (!info || (info.uid && String(info.uid) !== uid && uid !== sec_uid) ||
            (sec_uid && info.sec_uid && info.sec_uid !== sec_uid)) return user
        const avatar = /^https?:\/\//i.test(info.avatar) ? info.avatar : undefined
        const details = { ...info, avatar, sec_uid: info.sec_uid || sec_uid }
        this.apply(bot, uid, details)
        if (info.uid && uid === sec_uid) this.apply(bot, String(info.uid), details)
        return user
      } catch {
        return user
      }
    })().finally(() => {
      if (!user[field]) this.retryAt.set(uid, Date.now() + 60000)
      this.pending.delete(uid)
    })
    this.pending.set(uid, task)
    return task
  }

  async avatar(bot, uid) {
    const user = await this.get(bot, uid, "avatar")
    return user?.avatar || bot.fl.get(String(uid))?.avatar
  }

  // 同步只预热一小批，避免大群启动时向网关发出数百个请求。
  async warm(bot, ids, limit = 30) {
    const queue = [...new Set(ids)].filter(id => !this.users.get(id)?.nickname &&
      this.users.get(id)?.sec_uid && !(Date.now() < this.retryAt.get(id))).slice(0, limit)
    await Promise.all(Array.from({ length: 3 }, async () => {
      while (queue.length) await this.get(bot, queue.shift())
    }))
  }
}
