import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { mkdtemp, writeFile, readFile, rm, stat } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { config } from "./config.js"
import { getVideoCover } from "./media.js"

const run = promisify(execFile)
// 只解码本地单文件，拒绝播放列表和外部资源。
const inputOptions = ["-protocol_whitelist", "file", "-format_whitelist",
  "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpeg,mpegts,flv,wav,mp3,ogg,flac,aac,amr,asf,s16le"]
const limit = () => Math.min(Number(config.upload_limit) || 8388608, 8388608)

async function processMedia(file, work) {
  if (!file) throw Error("缺少媒体文件或可用下载地址")
  const input = await Bot.Buffer(file)
  if (!Buffer.isBuffer(input) || !input.length) throw Error("无法读取媒体")
  if (input.length > 128 * 1024 * 1024) throw Error("媒体输入超过 128 MiB")
  const cwd = await mkdtemp(path.join(os.tmpdir(), "jp-media-"))
  const opts = { cwd, windowsHide: true, timeout: 90000, maxBuffer: 4 * 1024 * 1024 }
  const ff = async args => {
    try {
      await run("ffmpeg", ["-nostdin", "-y", "-v", "error", ...inputOptions,
        "-threads", "2", ...args], opts)
    } catch (err) {
      throw Error(err.code === "ENOENT" ? "请安装 FFmpeg" : "媒体转码失败或超时，请检查输入格式")
    }
  }
  try {
    await writeFile(path.join(cwd, "input"), input, { mode: 0o600 })
    return await work(ff, name => path.join(cwd, name), opts)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

export async function videoParams(file) {
  return processMedia(file, async (ff, tmp, opts) => {
    let probe
    try {
      const result = await run("ffprobe", ["-v", "error", ...inputOptions, "-select_streams", "v:0",
        "-show_entries", "stream=width,height:format=duration", "-of", "json", "input"], opts)
      probe = JSON.parse(result.stdout)
    } catch { throw Error("无法读取视频信息，请检查 FFprobe 和输入格式") }
    const seconds = Number(probe.format?.duration)
    if (!probe.streams?.length || !Number.isFinite(seconds) || seconds <= 0)
      throw Error("缺少视频轨道或时长")
    const budget = limit()
    const rate = Math.floor(budget * 8 * 0.9 / seconds / 1000) - 96
    if (rate < 100) throw Error("视频过长，无法在当前上传限制内保留清晰度")
    const side = rate < 400 ? 480 : rate < 950 ? 720 : 1280
    const filter = "scale=w='min(" + side + ",iw)':h='min(" + side + ",ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1"
    for (const factor of [1, 0.65]) {
      const kb = Math.floor(Math.min(rate, 3200) * factor)
      await ff(["-i", "input", "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1",
        "-vf", filter, "-c:v", "libx264", "-preset", "veryfast", "-threads", "2", "-pix_fmt", "yuv420p",
        "-crf", "23", "-maxrate", kb + "k", "-bufsize", kb + "k",
        "-c:a", "aac", "-b:a", "80k", "-ac", "2", "-movflags", "+faststart", "clip.mp4"])
      if ((await stat(tmp("clip.mp4"))).size <= budget) break
      if (factor < 1) throw Error("视频压缩后仍超出上传限制")
    }
    return clipParams(ff, tmp, true)
  })
}

async function clipParams(ff, tmp, custom) {
  await ff(["-i", "clip.mp4", "-frames:v", "1", "-threads", "1", "-q:v", "3", "poster.jpg"])
  const { default: sharp } = await import("sharp")
  const frame = await readFile(tmp("poster.jpg"))
  const { width, height } = await sharp(frame).metadata()
  const cover = custom && config.video_cover ? (await getVideoCover()).buffer : frame
  const thumb = await sharp(cover).resize(720, 720, { fit: "inside", withoutEnlargement: true }).jpeg().toBuffer()
  return { width, height, data: await readFile(tmp("clip.mp4"), "base64"), cover: thumb.toString("base64") }
}

// 普通对象上传没有抖音语音播放地址。用视频承载音轨，避免发出不能播放的语音气泡。
export async function voiceParams(file) {
  return processMedia(file, async (ff, tmp) => {
    await ff(["-i", "input", "-map", "0:a:0", "-t", "61", "-ar", "16000", "-ac", "1",
      "-f", "s16le", "samples"])
    // 从解码后的音频检查时长，超限时整条拒绝，避免静默截掉尾部。
    const pcm = await stat(tmp("samples"))
    if (!pcm.size || pcm.size > 60000 * 32) throw Error("语音时长须在 60 秒以内")
    await ff(["-f", "s16le", "-ar", "16000", "-ac", "1", "-i", "samples", "-filter_complex",
      "[0:a]showwaves=s=640x240:mode=cline:n=1:scale=sqrt:colors=0x61e6c5,format=rgb24,pad=720:320:40:40:black,format=yuv420p[v]",
      "-map", "[v]", "-map", "0:a:0", "-c:v", "libx264", "-threads", "2", "-preset", "veryfast",
      "-crf", "24", "-maxrate", "650k", "-bufsize", "650k", "-c:a", "aac", "-b:a", "64k",
      "-movflags", "+faststart", "clip.mp4"])
    if ((await stat(tmp("clip.mp4"))).size > limit()) throw Error("语音转视频后超出上传限制")
    return clipParams(ff, tmp, false)
  })
}

export async function imageBuffer(file) {
  const data = await Bot.Buffer(file)
  if (!Buffer.isBuffer(data) || !data.length) throw Error("图片读取失败")
  const max = Math.min(limit(), 5 * 1024 * 1024)
  if (data.length <= max) return data
  const { default: sharp } = await import("sharp")
  for (const width of [2560, 1600, 960]) {
    const result = await sharp(data).rotate().resize(width, width, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#fff" }).jpeg({ quality: 85 }).toBuffer()
    if (result.length <= max) return result
  }
  throw Error("图片压缩后仍超出上传限制")
}
