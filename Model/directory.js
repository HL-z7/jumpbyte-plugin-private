import { config, configSave } from "./config.js"

// UID 全程作为字符串，尤其不要把抖音长 ID 转成 Number。
export const directoryRule = /^#?jp(?:(?:我的|自身|机器人)?(?:id|资料)(?:\s*.*)?|好友列表|私信列表|联系人列表|群成员列表|查找用户.*|(?:清除)?本地备注.*)$/i

function label(id, user, notes) {
  const name = user?.nickname || "昵称未知"
  const note = notes && user?.remark ? "（备注 " + user.remark + "）" : ""
  return name + note + "\nUID " + id
}

function replyList(e, title, rows) {
  if (!rows.length) return e.reply(title + "\n暂无记录")
  // 每个节点容纳若干人，避免列表过长退化为连续发送。
  const data = []
  let message = title + " · " + rows.length + " 人"
  data.push({ nickname: e.bot.nickname || "联系人", message })
  message = ""
  for (const row of rows) {
    if (message.length + row.length > 950) {
      data.push({ nickname: e.bot.nickname || "联系人", message })
      message = ""
    }
    message += (message ? "\n\n" : "") + row
    if (data.length === 199) {
      message += "\n列表过长，请使用 #jp查找用户 缩小范围"
      break
    }
  }
  data.push({ nickname: e.bot.nickname || "联系人", message })
  return e.reply({ type: "node", data })
}

function target(e, arg) {
  const { bot } = e
  const mentions=e.message?.filter(m=>m.type==="at") || []
  const at=mentions.find(m=>String(m.qq)!==String(e.self_id))?.qq ?? e.at ?? (!arg && mentions[0]?.qq)
  if (at && /^\d+$/.test(String(at)) && !(e.source && !arg && String(at) === e.self_id)) return String(at)
  if (!arg) return e.source ? e.source.user_id : e.user_id
  if (/^\d+$/.test(arg)) return arg
  const name = arg.replace(/^@/, "").trim()
  const group = bot.gml.get(e.group_id)
  const matches = [...bot.profiles.users].filter(([id, u]) =>
    (!group || group.has(id)) && (u.nickname === name || (e.isMaster && u.remark === name)))
  if (matches.length === 1) return matches[0][0]
  return matches.length > 1 ? "ambiguous" : undefined
}

export async function directory(e, save = configSave) {
  if (e.bot?.adapter?.id !== "douyin") return false
  const bot = e.bot
  const cmd = e.msg.replace(/^#?jp/i, "").trim()
  if (/^(清除)?本地备注/.test(cmd)) {
    if (!e.isMaster) return false
    const parts = cmd.match(/^(清除)?本地备注\s*(\d+)(?:\s+(.{1,48}))?$/)
    if (!parts || Boolean(parts[1]) === Boolean(parts[3]))
      return e.reply("用法 #jp本地备注 UID 名字 或 #jp清除本地备注 UID")
    const [, clear, uid, name] = parts
    if (!clear && !bot.profiles.users.has(uid)) return e.reply("请先同步会话或引用这位用户的消息")
    config.local_remarks ||= {}
    const notes = { ...config.local_remarks[bot.uin] }
    if (clear) delete notes[uid]
    else notes[uid] = name.trim()
    config.local_remarks[bot.uin] = notes
    await save()
    bot.profiles.local = notes
    bot.profiles.apply(bot, uid, {})
    return e.reply(clear ? "本地备注已清除" : "已保存本地备注，抖音端保持不变")
  }
  if (cmd === "好友列表" || cmd === "私信列表" || cmd === "联系人列表" || cmd === "群成员列表" || cmd.startsWith("查找用户")) {
    if (!e.isMaster) return false
    if (cmd === "私信列表") {
      const peers = await bot.getFriendMap()
      return replyList(e, "私信联系人（不含群聊与自聊）", [...peers].map(([id, u]) => label(id, u, true)))
    }
    if (cmd === "好友列表") {
      let list, title
      try {
        const result = await bot.getMutualFriends()
        list = result.friends
        title = result.partial ? "互关好友（部分结果）" : "互关好友"
      } catch (err) {
        list = await bot.getFriendMap()
        const reason = err.message?.includes("网页端未登录") ? "抖音网页端未登录" : "无法读取互关列表"
        if (!list.size) {
          const members = new Map()
          for (const group of bot.gml.values()) {
            for (const [id, user] of group) if (id !== bot.uin) members.set(id, user)
          }
          return replyList(e, reason + "，无私信联系人。以下仅为已知群成员，未确认好友关系",
            [...members].map(([id, u]) => label(id, u, false)))
        }
        title = "私信联系人（" + reason + "，未确认互关）"
      }
      return replyList(e, title, [...list].map(([id, u]) => label(id, u, true)))
    }
    if (cmd === "联系人列表") {
      const ids = new Set([...bot.fl.keys(), ...[...bot.gml.values()].flatMap(group => [...group.keys()])])
      ids.delete(bot.uin)
      await bot.profiles.warm(bot, ids)
      return replyList(e, "已知联系人（含群成员，未确认互关）",
        [...ids].map(id => label(id, bot.profiles.users.get(id), true)))
    }
    if (cmd === "群成员列表") {
      if (!e.group_id) return e.reply("请在抖音群内使用")
      const group = await bot.getMemberMap(e.group_id)
      await bot.profiles.warm(bot, group.keys())
      return replyList(e, "本群已知成员", [...group].map(([id, u]) =>
        (u.is_owner ? "群主 · " : "") + label(id, u, false)))
    }
    const query = cmd.slice(4).trim().toLowerCase()
    if (!query) return e.reply("用法 #jp查找用户 昵称、备注或 UID")
    await bot.profiles.warm(bot, bot.profiles.users.keys())
    const rows = [...bot.profiles.users].filter(([id, u]) => /^\d+$/.test(id) &&
      [id, u.nickname, u.remark, u.sec_uid].some(s => s?.toLowerCase().includes(query)))
    return replyList(e, "已知用户搜索结果", rows.map(([id, u]) => label(id, u, true)))
  }
  const match = cmd.match(/^(我的|自身|机器人)?(id|资料)\s*(.*)$/i)
  if (!match || (match[1] && match[3])) return false
  const id = match[1] === "我的" ? e.user_id : match[1] ? e.self_id : target(e, match[3])
  if (id === "ambiguous") return e.reply("有多位同名用户，请引用目标消息或指定 UID")
  if (!id) return e.reply("没有确定目标用户，请引用对方的消息再试")
  const uid = String(id)
  const self = uid === String(e.user_id) || uid === String(e.self_id)
  if (!e.isMaster && !self && !bot.gml.get(e.group_id)?.has(uid) && e.source?.user_id !== uid)
    return e.reply("只能查询自己、机器人或当前会话成员")
  if (e.source?.user_id === uid)
    bot.profiles.remember(uid, e.source.sender?.sec_uid, undefined, e.source.nickname)
  if (!self && !bot.profiles.users.has(uid) && !bot.fl.has(uid) && e.source?.user_id !== uid)
    return e.reply("没有这位用户的资料，请先同步会话或引用对方消息")
  const user = await bot.getUserInfo(uid)
  const lines = [label(uid, user, e.isMaster && match[2] === "资料")]
  if (self || e.isMaster) lines.push("sec_uid " + (user.sec_uid || "暂未获取"))
  if (match[2] === "资料") {
    if (e.isMaster && bot.profiles.local[uid]) lines.push("备注来源 本地设置")
    const avatar = user.avatar || await bot.getAvatarUrl(uid)
    if (avatar) lines.push("头像 " + avatar)
  }
  return e.reply(lines.join("\n"))
}
