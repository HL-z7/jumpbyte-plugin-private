import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

// systemd 为每个账号分配临时低权限用户。Chromium 保留沙箱，通过私有管道通信，不监听端口。
async function isolated(p, name, executable) {
  const args = await p.defaultArgs({headless:true})
  const proc = spawn("systemd-run", [
    "--pipe","--quiet","--wait","--collect","--unit="+name,
    "-p","DynamicUser=yes","-p","ProtectHome=yes","-p","PrivateTmp=yes",
    "-p","StateDirectory="+name,"-p","StateDirectoryMode=0700","-p","RuntimeMaxSec=900",
    "--setenv=HOME=/var/lib/"+name, "/bin/sh","-c",
    'exec "$@" 3<&0 4>&1 </dev/null >/dev/null', "chrome",
    executable,"--user-data-dir=/var/lib/"+name+"/profile","--remote-debugging-pipe",
    "--disk-cache-size=16777216","--disable-dev-shm-usage","--lang=zh-CN",...args,
  ], {stdio:["pipe","pipe","ignore"]})
  let tail = ""
  const transport = {
    send(message) { proc.stdin.write(message+"\0") },
    close() { proc.stdin.end() },
  }
  proc.stdout.setEncoding("utf8")
  proc.stdout.on("data", chunk=>{
    const messages = (tail+chunk).split("\0")
    tail = messages.pop()
    for(const msg of messages) if(msg) transport.onmessage?.(msg)
  })
  proc.stdin.on("error",()=>{})
  proc.on("error",()=>transport.onclose?.())
  proc.once("close",()=>transport.onclose?.())
  try {
    const browser=await p.connect({transport,protocolTimeout:25000})
    return browser
  } catch(err) { transport.close(); throw err }
}
export async function launchWeb(label) {
  if (!/^[a-z0-9-]+$/.test(label)) throw Error("profile")
  const {default:p}=await import("puppeteer")
  const executable=process.env.JUMPBYTE_CHROME || ["/usr/bin/chromium","/usr/bin/google-chrome","C:/Program Files/Google/Chrome/Application/chrome.exe"].find(x=>fs.existsSync(x)) || p.executablePath()
  const name="jpweb-"+label
  if(process.getuid?.()===0 && process.platform==="linux")return isolated(p,name,executable)
  const dir=path.resolve("data/jumpbyte/spark/browser",name)
  fs.mkdirSync(dir,{mode:0o700,recursive:true})
  return p.launch({executablePath:executable,userDataDir:dir,headless:true,pipe:true,
    args:["--lang=zh-CN","--disk-cache-size=16777216"],protocolTimeout:25000})
}
// 同一页面只请求当前用户自己的资料与关注列表，登录状态始终由 Chromium 管理。
const origin = "https://www.douyin.com"
export class WebError extends Error {}

function parse(text) {
  try {
    return JSON.parse(text, (key, value, ctx) => {
      if (["uid","user_id","uid_str"].includes(key) && typeof value === "number")
        return ctx?.source || (Number.isSafeInteger(value) ? String(value) : "")
      return value
    })
  } catch { throw new WebError("网页返回的数据不可用，请在面板完成验证") }
}

export function identity(text, expected) {
  const body = parse(text)
  const user = body?.user || body?.data?.user
  if (body?.status_code !== 0 || !user) return null
  const id = user.uid_str || user.uid || user.user_id
  if (!id || id === "0" || !user.sec_uid) return null
  if (id !== expected) throw new WebError("扫码账号与当前抖音 UID 不一致，未绑定")
  return { uid:id, sec:user.sec_uid, total:Number.isSafeInteger(user.following_count) ? user.following_count : undefined }
}

export async function collectMutual(self, read, progress = ()=>{}) {
  const seen = new Set(), friends = new Map()
  let offset = 0
  for (let page=1; page<=500; page++) {
    const body = parse(await read(offset))
    if (body?.status_code === 8) throw new WebError("网页端未登录，请重新扫码")
    if (body?.status_code !== 0 || !Array.isArray(body.followings))
      throw new WebError("网页暂未提供关注列表，请检查网页授权")
    if (![true,false,0,1].includes(body.has_more)) throw new WebError("缺少分页结束标记")
    const before = seen.size
    for (const u of body.followings) {
      const key=u?.uid_str || u?.uid
      if (typeof key !== "string" || !/^[1-9]\d{0,19}$/.test(key)) throw new WebError("好友 UID 不完整")
      if (key === self.uid) continue
      seen.add(key)
      const explicit = typeof u.is_friend === "boolean" || [0,1].includes(u.is_friend)
      const follower = [0,1,2].includes(u.follower_status)
      if (!explicit && !follower && u.follow_status !== 2)
        throw new WebError("网页缺少互关标记，已停止同步")
      if (!(u.is_friend === true || u.is_friend === 1 || u.follower_status === 1 || u.follow_status === 2)) continue
      friends.set(key,{user_id:key, uid:key, nickname:String(u.nickname||""), remark:String(u.remark_name||""),
        avatar:u.avatar_thumb?.url_list?.[0], sec_uid:u.sec_uid})
    }
    progress({page, read:seen.size, count:friends.size})
    if (seen.size===before && (offset || body.has_more)) throw new WebError("分页未前进，未能完整同步")
    if (!body.has_more) {
      if (self.total > seen.size) throw new WebError("可见关注数 "+seen.size+" / "+self.total+"，未能确认完整列表")
      return {friends, partial:false, scanned:seen.size}
    }
    const next=body.next_offset ?? (offset+body.followings.length)
    if (!Number.isSafeInteger(next)||next<=offset) throw new WebError("分页游标无效")
    offset=next
  }
  throw new WebError("关注列表未返回结束标记")
}

export async function readData(page, route, params={}) {
  const url = new URL("/aweme/v1/web/user/"+route+"/",origin)
  url.search = new URLSearchParams({aid:"6383",device_platform:"webapp",...params})
  return page.evaluate(async target => {
    if(location.origin!=="https://www.douyin.com")return ""
    const r = await fetch(target,{redirect:"error",cache:"no-store",signal:AbortSignal.timeout(14000)})
    return r.ok ? await r.text() : ""
  },url.href)
}

export async function currentUser(page, uid) {
  if ((await page.title()).includes("验证码")) return null
  const result = await readData(page,"profile/self")
  return result ? identity(result,uid) : null
}

export async function pullWeb(page, self, onprogress) {
  const result = await collectMutual(self, async offset=>{
    if (offset) await sleep(350)
    return readData(page,"following/list",{user_id:self.uid,sec_user_id:self.sec,count:"20",offset:String(offset),source_type:"4",max_time:"0",min_time:"0"})
  },onprogress)
  const final=await currentUser(page,self.uid)
  if(!final || final.sec!==self.sec || final.total!==self.total)throw new WebError("账号或关注数已变化，请重新同步")
  return result
}
