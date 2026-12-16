const array = value => Array.isArray(value) ? value : [value]

function clip(value, limit) {
  const chars = Array.from(value)
  return chars.length > limit ? chars.slice(0, limit - 1).join("") + "…" : value
}

export function itemLabel(item) {
  return item.text || (item.video || item.segment?.type === "video" ? "[视频]" :
    item.voice || item.segment?.type === "record" ? "[语音]" : "[图片]")
}

export function summary(items) {
  const lines = items.map(item => (item.nickname ? item.nickname + "：" : "") + itemLabel(item))
  return clip("聊天记录（" + items.length + " 条）\n" + lines.join("\n"), 1500)
}

// 只编译卡片内的内容，绝不执行内嵌的 raw 动作。嵌套记录按原顺序放进同一张卡片。
export async function makeForward(segments, upload, native, viaSelf = false, media = false) {
  const items = []
  async function walk(parts, nickname, depth) {
    if (depth > 8) throw new Error("合并转发嵌套超过 8 层")
    let text = ""
    const flush = () => {
      if (text.trim()) items.push({ nickname, text: text.trim() })
      text = ""
    }
    for (const part of array(parts)) {
      if (part == null) continue
      if (typeof part !== "object") {
        text += String(part)
        continue
      }
      switch (part.type) {
        case "node":
          flush()
          for (const node of array(part.data)) {
            const name = String(node?.nickname || node?.sender?.nickname || nickname)
            await walk(node?.message ?? node, clip(name, 48), depth + 1)
          }
          break
        case "reply": break
        case "text": text += part.text ?? ""; break
        case "at": text += "@" + (part.name || part.qq || "成员") + " "; break
        case "image": {
          if (!native || viaSelf) { flush(); items.push({ nickname, segment: part }); break }
          try {
            const result = await upload(part)
            if (result.action === "send_image") {
              flush()
              items.push({ nickname, image: result.params.image })
            } else {
              text += result.text || "[图片]"
            }
          } catch {
            text += "[图片上传失败]"
          }
          break
        }
        case "video":
        case "record":
          if (native && viaSelf && media) { flush(); items.push({ nickname, segment: part }) }
          else text += part.type === "video" ? "[视频]" : "[语音]"
          break
        case "file": text += "[文件：" + (part.name || "附件") + "]"; break
        default: text += "[不支持的消息]"
      }
    }
    flush()
  }
  await walk(segments, "", 0)
  if (!items.length) return []
  const log = "[合并转发：" + items.length + " 条]"
  // 一条短文本直接发出，避免客户端对单节点卡片显示占位符。
  if (items.length === 1 && items[0].text) {
    const { nickname, text } = items[0]
    const line = (nickname ? nickname + "：" : "") + text
    if (line.length <= 1500) return [{ action: "send_text", params: { text: line }, log }]
  }
  if (native && viaSelf) {
    if (items.length <= 20 && items.every(item => item.segment ? media :
        Array.from((item.nickname ? item.nickname + "：" : "") + item.text).length <= 1500)) {
      const ready = []
      for (const item of items) {
        if (!item.segment) { ready.push(item); continue }
        const result = await upload({ ...item.segment, staged: true })
        const kind = item.segment.type === "record" ? "video" : item.segment.type
        const asset = result.params?.[kind]
        if (!asset) throw Error("转发媒体上传失败")
        ready.push({ nickname: item.nickname, [kind]: asset })
      }
      return [{ action: "send_forward_staged", params: { title: "聊天记录", items: ready }, log }]
    }
    for (const item of items) {
      if (item.segment && item.segment.type !== "image") {
        item.text = itemLabel(item)
        delete item.segment
      }
    }
    native = false
  }
  if (!native && (items.some(i => i.segment) || items.reduce((n,i) =>
    n + (i.nickname?.length || 0) + (i.text?.length || 0) + 2, 24) > 1450)) {
    try {
      const { recordImage } = await import("./record-image.js")
      const result = await upload({ type: "image", file: await recordImage(items), privateRecord: true })
      if (result.action === "send_image") return [{ ...result, log }]
    } catch {
      // 只在提交消息之前降级。不能因回执不确定而重复发送。
    }
  }
  if (!native || items.length > 200)
    return [{ action: "send_text", params: { text: summary(items) }, log }]
  return [{ action: "send_forward", params: { title: "聊天记录", items }, log }]
}

// 只读取当前层正文。嵌套卡片和媒体用占位符，避免再次构造合并转发。
export function describeForward(target) {
  let lines = target.forward_lines
  let total = lines?.length || 0
  let preview = false
  if (!lines && target.forward_json) {
    try {
      const card = JSON.parse(target.forward_json)
      total = card.msg_ids?.length || 0
      lines = card.inline_content?.map(row => {
        try {
          const body = typeof row.content === "string" ? JSON.parse(row.content) : row.content
          if (body.aweType === 13600) return "[嵌套聊天记录]"
          if (body.video) return "[视频]"
          if (body.duration && body.resource_url) return "[语音]"
          return body.text || body.display_name || body.title || (body.resource_url ? "[图片]" : "[非文本消息]")
        } catch { return "[无法解析的消息]" }
      })
      if (!lines?.length) {
        preview = true
        lines = card.list_content?.map(row => [row.nick_name, row.text].filter(Boolean).join("："))
      }
    } catch { /* 只有标题 */ }
  }
  const header = ["聊天记录", total || lines?.length ? (total || lines.length) + " 条" : "",
    preview ? "仅预览" : "", target.server_msg_id].filter(Boolean).join(" · ")
  if (!lines?.length) return header + "\n引用中没有正文或预览"
  return clip([header, ...lines.map((s, i) => (i + 1) + ". " + clip(String(s), 240))].join("\n"), 1500)
}
