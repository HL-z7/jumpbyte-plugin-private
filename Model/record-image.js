// 纯本机排版。Pango 接受标记，先转义消息中的特殊字符。
const escapeText = text => text.replace(/[\u0000-\u0008\u000B-\u001F]/g, " ")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

export async function recordImage(items) {
  const { default: sharp } = await import("sharp")
  const width = 1080
  const layers = []
  let top = 44
  const line = async (text, size, color) => {
    const input = await sharp({ text: {
      text: '<span foreground="' + color + '">' + escapeText(text) + "</span>",
      font: "Noto Sans CJK SC " + size, width: width - 112, wrap: "word-char",
      rgba: true, spacing: 8,
    } }).png().toBuffer({ resolveWithObject: true })
    layers.push({ input: input.data, left: 56, top })
    top += input.info.height + 18
  }
  await line("聊天记录  ·  " + items.length + " 条", 38, "#172c45")
  let truncated = false
  for (const [i, item] of items.entries()) {
    if (top > 8500 || i >= 200) { truncated = true; break }
    top += 24
    await line(String(i + 1).padStart(2, "0") + "   " + (item.nickname || "消息"), 24, "#2368ab")
    if (item.segment) {
      try {
        const data = await Bot.Buffer(item.segment.file)
        if (!Buffer.isBuffer(data) || data.length > 12 * 1024 * 1024) throw Error()
        const image = await sharp(data, { limitInputPixels: 24000000 }).rotate()
          .resize(920, 1000, { fit: "inside", withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true })
        layers.push({ input: image.data, left: 56, top })
        top += image.info.height + 18
      } catch {
        await line("[图片读取失败]", 28, "#526a80")
      }
    } else {
      const lines = item.text.split("\n")
      // 避免恶意长文本一次性创建超大画布。
      let chunk = ""
      let chars = 0
      for (const row of lines) {
        if (top > 8500 || chars > 12000) { truncated = true; break }
        const content = Array.from(row.slice(0, 13000))
        if (row.length > 13000) truncated = true
        do {
          const part = content.splice(0, 420).join("")
          chars += part.length
          chunk += part + "\n"
          if (chunk.length >= 420 || chunk.split("\n").length > 12) {
            if (chunk.trim()) await line(chunk.trimEnd(), 30, "#1f3042")
            chunk = ""
          }
          if (top > 8500 && content.length) { truncated = true; break }
        } while (content.length)
      }
      if (chunk.trim()) await line(chunk.trimEnd(), 30, "#1f3042")
      if (truncated) break
    }
  }
  if (truncated) await line("记录过长，后续内容已截断", 24, "#a34618")
  return sharp({ create: { width, height: top + 38, channels: 3, background: "#f7f9fc" } })
    .composite(layers).jpeg({ quality: 90 }).toBuffer()
}
