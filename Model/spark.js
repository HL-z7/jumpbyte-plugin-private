import { notifyResult, pushOptions } from "./spark-report.js?qq=1"
import { WebFriends } from "./web-friends.js"
import { ChatDB } from "./chatdb.js"
import fs from "node:fs"
import path from "node:path"
import { buildConvID, pickImageURL, rewriteHost } from "./media.js"

const uid = s => typeof s === "string" && /^[1-9]\d{0,19}$/.test(s)
const groupID = peer => typeof peer === "string" && peer.startsWith("g:") && uid(peer.slice(2)) ? peer.slice(2) : ""
function sharedCover(data) {
  if (data.awe_type !== 800 || !Array.isArray(data.proto)) return ""
  try {
    const body = JSON.parse(data.proto.find(f=>f.f===8 && f.t==="string")?.v)
    for (const field of [body.cover_url,body.coverUrl,body.cover,body.cover_thumb,body.video?.cover]) {
      const url = cdn(field?.url_list?.[0] || field?.urlList?.[0] || field)
      if (url) return url
    }
  } catch {}
  return ""
}
export class InputError extends Error {}
export function ensure(ok, msg = "参数不正确") {
  if (!ok) throw new InputError(msg)
}
export function clock(now = Date.now()) {
  const date = new Date(now + 8 * 3600000).toISOString()
  return { day: date.slice(0, 10), time: date.slice(11, 16) }
}
export function cdn(raw) {
  try {
    const u = new URL(raw)
    if (u.protocol === "https:" && !u.username && !u.password &&
        /\.(douyinpic|douyinstatic|byteimg|douyincdn|pstatp|douyin|douyinvod)\.com$/.test(u.host)) return u.href
  } catch {}
  return ""
}
const missingEmoji = "请在抖音引用续火花发送 #jp设续火表情"
const validEmoji = (item, now) => !!(item && cdn(item.url) && (!item.expiry || item.expiry > now))
const defaults = { interval:3, catchUp:true, smartSkip:true }
const fresh = () => ({ ...defaults, enabled: false, time: "08:30", mode: "emoji", text: "", targets: [], rev: 0 })
const localLines = ["今天也要记得好好吃饭。","愿今天有件让你开心的小事。","忙里偷闲，吹吹风吧。","新的一天，愿你轻松自在。"]
// 只校验一言素材，不限制用户自定义模板和昵称。
// 拉丁语与英语共用字母，仅按常见短语和特征词组合识别。
function latin(t){
  const words=t.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().match(/[a-z]+/g)||[]
  if(/\b(carpe diem|veni vidi vici|memento mori|o fortuna|amor fati|ad astra|tempus fugit|cogito ergo sum|lorem ipsum|in vino veritas|alea iacta est)\b/.test(words.join(" ")))return true
  const markers="velut luna fortuna statu variabilis vita brevis ars longa est omnia vincit amor quod semper non sumus ergo nihil mundi lux veritas mortis aeterna nunc dominus deus vobiscum".split(" ")
  return new Set(words.filter(w=>markers.includes(w))).size>=2
}
const checks={
  latin, letters:t=>/\p{Script=Latin}/u.test(t),
  kana:t=>/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(t),
  korean:t=>/\p{Script=Hangul}/u.test(t),
  digits:t=>/\p{Nd}/u.test(t),
  chinese:t=>!/\p{Script=Han}/u.test(t)||/[^\p{Script=Han}\p{P}\p{Nd}\p{Zs}]/u.test(t)
}
function lineOptions({lineFilters=["latin"],lineMode="same"}){
  ensure(["same","each"].includes(lineMode),"一言分配方式无效")
  ensure(Array.isArray(lineFilters)&&lineFilters.length<=6&&lineFilters.every(k=>typeof k==="string"&&Object.hasOwn(checks,k)),"一言过滤选项无效")
  return {lineMode,lineFilters:[...new Set(lineFilters)].sort()}
}
const validLine=(t,rules)=>typeof t==="string"&&t.length<=96&&/[\p{L}\p{N}]/u.test(t)&&
  !/[\[\]<>\p{Cc}\p{Cf}]|https?:/iu.test(t)&&!rules.some(k=>checks[k](t))

function uniqueLocal(used){
  for(const start of ["今天","新的一天","忙碌之余","有空时","闲暇时","休息时","好天气里","此刻","日落前","放松时"])
    for(const action of ["喝杯茶","听首歌","散散步","看看天空","伸个懒腰","吹吹风","吃点水果","晒晒太阳","歇一会儿","读几页书"])
      for(const wish of ["愿你开心","祝你顺心","愿你自在","愿你好梦","愿你平安","愿你有好心情","愿你遇见惊喜","愿你一切顺利","祝你好运","愿你笑口常开"]){
        const text=start+"，"+action+"，"+wish+"。"
        if(!used.has(text))return {text,local:true}
      }
  throw new InputError("今日可用短句已用完")
}
export async function getLine(day, request=fetch, rules=["latin"]) {
  try {
    const res = await request("https://v1.hitokoto.cn/?c=i&c=k&max_length=48", {
      signal:AbortSignal.timeout(3500), redirect:"error"
    })
    if (res.ok) {
      const { hitokoto } = await res.json()
      if (validLine(hitokoto,rules))
        return {text:hitokoto.trim(),local:false}
    }
  } catch {}
  return {text:localLines[Math.floor(Date.parse(day)/86400000)%localLines.length],local:true}
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const profile = (id, u) => ({
  id, name: u?.nickname || id, note: u?.remark || "", avatar: cdn(u?.avatar)
})

// 任务和表情使用独立状态文件。私信写入按双 UID 隔离的 SQLite 数据库。
export class Spark {
  accounts = new Map()
  cache = new Map()
  syncing = new Map()
  busy = new Set()
  constructor(file = "data/jumpbyte/spark/state.json", wait = pause) {
    this.file = file
    this.wait = wait
    this.db = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) :
      { plans: {}, marks: {}, log: [], emoji: {} }
    if (!this.db.plans || !this.db.marks || !this.db.emoji || !Array.isArray(this.db.log)) throw Error("续火数据格式错误")
    this.web = new WebFriends(this)
    this.chat = new ChatDB(path.join(path.dirname(file), "chat.sq3"))
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(this.file + ".tmp", JSON.stringify(this.db), { mode: 0o600, flush: true })
    fs.renameSync(this.file + ".tmp", this.file)
  }
  attach(bot) {
    if (!uid(bot.uin)) return
    this.accounts.set(bot.uin, bot)
    this.cache.delete(bot.uin)
  }
  online(bot) {
    return bot?.state === "online" && !bot.gateway.closed && bot.gateway.ws?.readyState === 1
  }
  account(id) {
    const bot = this.accounts.get(id)
    ensure(bot && uid(id), "账号未接入")
    return bot
  }
  plan(id) { return this.db.plans[id] || fresh() }
  async dailyLine(id,day=clock().day,peer="",options=this.plan(id)) {
    this.account(id)
    const {lineMode,lineFilters}=lineOptions(options)
    const policy=JSON.stringify([lineMode,lineFilters])
    const key=lineMode==="each" && uid(peer) ? String(peer) : "shared"
    this.fetchingLines ??= new Map()
    // 串行分配，预览与定时任务并发时也不重复取句。
    const previous=this.fetchingLines.get(id)
    const task=Promise.resolve(previous).catch(()=>{}).then(async()=>{
      const saved=this.db.lines?.[id]
      const bucket=saved?.day===day && saved.policy===policy ? saved : {day,policy,entries:{}}
      const cached=bucket.entries[key]
      if(cached && validLine(cached.text,lineFilters))return cached
      const used=new Set(Object.values(bucket.entries).map(e=>e.text))
      let line=await getLine(day,fetch,lineFilters)
      if(!line.local && used.has(line.text))line=await getLine(day,fetch,lineFilters)
      if(used.has(line.text))line=uniqueLocal(used)
      const current=lineOptions(this.plan(id))
      if(policy===JSON.stringify([current.lineMode,current.lineFilters]) && (lineMode==="same"||key!=="shared")){
        this.db.lines ??= {}
        bucket.entries[key]=line
        this.db.lines[id]=bucket
        this.save()
      }
      return line
    }).finally(()=>{if(this.fetchingLines.get(id)===task)this.fetchingLines.delete(id)})
    this.fetchingLines.set(id,task)
    return task
  }
  async renderText(id, template, peer, day, options=this.plan(id), preview) {
    const entry=template.includes("{一言}") ? await this.dailyLine(id,day,peer.id,options) : null
    if(preview)preview.local=!!entry?.local
    const line=entry?.text||""
    const vars={"一言":line,"昵称":Array.from(peer.name||peer.id).slice(0,32).join(""),"日期":day}
    const text=template.replace(/\{(一言|昵称|日期)\}/g,(_,name)=>vars[name])
    ensure(text.length<=1500,"替换后的文字过长，请减少占位符")
    return text
  }
  // 只保存共享来源的 UID，直接复用各号已有的续火花，换图和过期即时生效。
  sharedEmoji(now = Date.now()) {
    const {source="auto",rev=0} = this.db.emojiShare || {}
    let active = ""
    if (source !== "off") {
      for (const [id,item] of Object.entries(this.db.emoji)) {
        if (!uid(id) || !validEmoji(item,now)) continue
        if (id === source) { active=id; break }
        if (!active || item.expiry > this.db.emoji[active].expiry) active=id
      }
    }
    return {source,rev,active}
  }
  setEmojiShare({source,rev}) {
    ensure(rev === (this.db.emojiShare?.rev ?? 0), "共享设置已变更，请刷新后重试")
    ensure(source === "auto" || source === "off" || (uid(source) && this.accounts.has(source) &&
      validEmoji(this.db.emoji[source],Date.now())), "请选择已设置有效专属表情的账号")
    const old=this.db.emojiShare
    this.db.emojiShare={source,rev:rev+1}
    try { this.save() } catch (err) { this.db.emojiShare=old; throw err }
  }
  resolveEmoji(id) {
    const now=Date.now(), own=this.db.emoji[id]
    if (validEmoji(own,now)) return {item:own,source:"own"}
    const {active,source}=this.sharedEmoji(now)
    if (active) return {item:this.db.emoji[active],source:"shared"}
    return {source:own || (source!=="off" && Object.keys(this.db.emoji).length) ? "expired" : "missing"}
  }
  sticker(id, seg) {
    id=String(id)
    this.account(id)
    const url = cdn(seg?.url)
    ensure(url && seg.asface && /^\[?续火花\]?$/.test(seg.summary), "请引用抖音原生续火花表情")
    const expiry = Number(new URL(url).searchParams.get("x-expires")) * 1000 || 0
    ensure(!expiry || expiry > Date.now(), "表情已过期，请重新设置")
    const old=this.db.emoji[id]
    this.db.emoji[id] = { url, expiry }
    try { this.save() } catch (err) {
      if (old) this.db.emoji[id]=old
      else delete this.db.emoji[id]
      throw err
    }
    return this.sharedEmoji().active===id
  }
  async sync(id, force = false, verified = null) {
    const bot = this.account(id)
    const prev = this.cache.get(id)
    if (this.syncing.has(id)) return this.syncing.get(id)
    if (!force && bot.panelGroups && prev && Date.now() - prev.at < 1800000) return prev
    ensure(this.online(bot), "账号未在线")
    const job = (async () => {
      const [dm, mutual] = await Promise.allSettled([
        bot.adapter.syncConversations(id, 500), verified || bot.getMutualFriends(),
      ])
      const peers = new Map()
      const add = (key, data, friend) => {
        if (!uid(key) || key === id) return
        const p = bot.fl.get(key)
        if (!friend && p?.conv_id !== buildConvID(id, key)) return
        if (verified && friend) bot.profiles.apply(bot,key,data)
        const info = { ...p, ...data, ...bot.profiles.users.get(key) }
        const relation=friend?"已互关":mutual.status==="fulfilled" && mutual.value.partial===false?"未在互关名单":"互关未确认"
        const flame=dm.status==="fulfilled" && p?.conv_id===buildConvID(id,key)?p.flame:null
        peers.set(key, { ...profile(key, info), friend, dm: !!p, relation, flame,
          last: Number(p?.last_msg_time || 0) })
      }
      if (dm.status === "fulfilled") for (const [key,u] of bot.fl) add(key, u, false)
      if (mutual.status === "fulfilled") for (const [key,u] of mutual.value.friends) add(key, u, true)
      const state = {
        at: Date.now(), peers,
        mutual: mutual.status !== "fulfilled" ? (mutual.reason?.message?.includes("网页端未登录") ? "网页端未登录" : "互关列表不可用")
          : mutual.value.partial ? "部分互关" : "已同步互关",
        source:mutual.status==="fulfilled" ? mutual.value.source || (verified?"网页":"网关") : "网关",
        dm: dm.status === "fulfilled",
      }
      ensure(this.accounts.get(id) === bot, "账号已切换")
      if (dm.status==="rejected") bot.panelGroups = new Set()
      this.cache.set(id, state)
      return state
    })().finally(() => this.syncing.delete(id))
    this.syncing.set(id, job)
    return job
  }
  configure(id, input) {
    this.account(id)
    const old = this.plan(id)
    ensure(input.rev === old.rev, "设置已变更，请刷新后再保存")
    ensure(typeof input.enabled === "boolean" && /^([01]\d|2[0-3]):[0-5]\d$/.test(input.time))
    ensure(["emoji","text"].includes(input.mode) && typeof input.text === "string" && input.text.length <= 300)
    const { interval=old.interval ?? defaults.interval, catchUp=old.catchUp ?? defaults.catchUp } = input
    ensure(Number.isInteger(interval) && interval>=3 && interval<=60, "发送间隔为 3 至 60 整秒")
    ensure(typeof catchUp==="boolean")
    ensure((input.text.match(/\{(一言|昵称|日期)\}/g)||[]).length<=10, "最多使用 10 个占位符")
    const smartSkip=input.smartSkip===undefined ? old.smartSkip!==false : input.smartSkip
    ensure(typeof smartSkip==="boolean")
    const push=pushOptions(input.push,old.push,ensure)
    const ids = input.ids
    ensure(Array.isArray(ids) && ids.length <= 500 && new Set(ids).size === ids.length)
    const targets = ids.map(key => {
      const peer = this.cache.get(id)?.peers.get(key)
      const previous = old.targets.find(t => t.uid === key)
      ensure(uid(key) && key !== id && (peer || previous), "请选择已同步的私信联系人或互关好友")
      return previous || { uid: key, mutual: peer.friend }
    })
    if (input.enabled) {
      ensure(targets.length, "请先选择好友")
      this.validateMedia(id, input)
    }
    this.db.plans[id] = { rev: old.rev + 1, enabled: input.enabled, time: input.time,
      mode: input.mode, text: input.text.trim(), interval, catchUp, smartSkip, ...lineOptions({...old,...input}), ...(push && {push}), targets }
    try { this.save() } catch (err) { this.db.plans[id]=old; throw err }
  }
  validateMedia(id, plan) {
    if (plan.mode === "text") ensure(plan.text?.trim(), "请填写消息")
    else {
      const {item}=this.resolveEmoji(id)
      ensure(item, missingEmoji)
      return item.url
    }
  }
  // 手动、定时共用占位。回执不明不重试，进程在发送中重启时保留占位。
  mark(id, key, day, status) {
    const row = { id, uid: key, day, status, at: Date.now() }
    this.db.marks[id + ":" + key] = row
    this.db.log = [row, ...this.db.log.filter(r => r.day !== day || r.id !== id || r.uid !== key)].slice(0, 1000)
    this.save()
  }
  checkRun(id,manual=false) {
    const bot=this.account(id), plan=this.plan(id)
    ensure(this.online(bot), "该账号未连接")
    ensure(manual || plan.enabled,"自动续火未开启")
    ensure(!this.busy.has(id) && !this.web.info(id).active, "任务或网页登录正在运行")
    ensure(plan.targets.length, "请先在面板选择好友并保存计划")
    if(manual)this.validateMedia(id,plan)
  }
  // 只认本账号今天在该私信中发出的续火花，不把收到的火花或普通对话当成已续火。
  sentFlame(id,key,day) {
    this.flameStmt ??= this.chat.db.prepare(`SELECT 1 FROM messages
      WHERE account=? AND peer=? AND mine=1 AND mid IS NOT NULL AND kind='image' AND at>=? AND at<?
      AND text IN ('续火花','[续火花]','[表情:续火花]','[表情:[续火花]]') LIMIT 1`)
    const start=Date.parse(day+"T00:00:00+08:00")
    return !!this.flameStmt.get(id,key,start,start+86400000)
  }
  async run(id,manual=false) {
    this.checkRun(id,manual)
    const bot=this.account(id),plan=this.plan(id)
    const {day}=clock()
    const r={day,manual,total:plan.targets.length,sent:0,pending:0,done:0,skipped:0}
    const stopped=()=>this.plan(id)!==plan || this.accounts.get(id)!==bot || !this.online(bot) || clock().day!==day
    this.busy.add(id)
    try {
      try {
        this.validateMedia(id,plan)
        const {peers}=await this.sync(id,true)
        for (const target of plan.targets) {
          if (stopped())break
          const key=target.uid
          const prior=this.db.marks[id+":"+key]
          if(prior?.day===day){
            if(prior.status==="待确认"){r.pending++;continue}
            if(prior.status==="已发送" && (!manual || plan.smartSkip!==false)){r.done++;continue}
          }
          if(plan.smartSkip!==false && this.sentFlame(id,key,day)){
            this.mark(id,key,day,"已发送")
            r.done++
            continue
          }
          const peer=peers.get(key)
          if (!peer || (target.mutual && !peer.friend)) {
            if(prior?.day!==day || prior.status!=="已发送")this.mark(id,key,day,"跳过")
            r.skipped++
            continue
          }
          this.validateMedia(id,plan)
          const text=plan.mode==="text" ? await this.renderText(id,plan.text,peer,day,plan) : ""
          if(stopped())break
          this.mark(id,key,day,"待确认")
          let result
          try { result=await this.send(id,key,plan.mode,text) } catch {}
          if(result){this.mark(id,key,day,"已发送");r.sent++}
          else r.pending++
          await this.wait((plan.interval ?? defaults.interval)*1000)
        }
      } catch(err) {
        r.error=err instanceof InputError ? err.message : "请检查网关、同步和存储状态"
      }
      r.left=r.total-r.sent-r.pending-r.done-r.skipped
      if(r.left&&!r.error)r.error="计划变更、账号离线或日期已切换"
      // 同一计划在素材过期等异常时仅报告一次，避免每个调度周期重复推送。
      if(r.error && !manual) {
        this.db.halted ??= {}
        this.db.halted[id]={day,rev:plan.rev,missingEmoji:r.error===missingEmoji}
      }
      r.time=clock().time
      r.at=Date.now()
      r.push=this.plan(id)===plan ? await notifyResult(id,r,plan.push) : "计划已变更"
      this.db.results ??= {}
      this.db.results[id]=r
      this.save()
      return r
    } finally { this.busy.delete(id) }
  }
  async tick() {
    const { day, time } = clock()
    for (const [id,bot] of this.accounts) {
      if (!this.online(bot) || this.busy.has(id) || this.web.info(id).active) continue
      const plan = this.plan(id)
      const halted=this.db.halted?.[id]
      // 兼容旧版停发记录。仅恢复缺表情的任务，其他异常仍按原计划暂停。
      const blocked=halted?.day===day && halted.rev===plan.rev
      const recovered=blocked && plan.mode==="emoji" &&
        (halted.missingEmoji ?? (this.db.results?.[id]?.error===missingEmoji)) && this.resolveEmoji(id).item
      const due = plan.enabled && (!blocked || recovered) && (plan.catchUp===false ? time===plan.time : time>=plan.time) && plan.targets.some(t => this.db.marks[id+":"+t.uid]?.day !== day)
      const job = due ? this.run(id) : this.sync(id)
      job.catch(err => {
        if (!(err instanceof InputError)) Bot.makeLog("warn","续火任务或同步失败，请检查面板",id)
      })
    }
  }
  capture(id, peer, item) {
    if ((!uid(peer) && !groupID(peer)) || peer === id || !this.accounts.has(id)) return
    if (item.mine) item={...item,sender:id}
    try { this.chat.record(id,peer,item) }
    catch { Bot.makeLog("error","会话写入 SQLite 失败，请检查磁盘",id) }
  }
  incoming(bot, data) {
    const group = data.message_type === "group"
    if (this.accounts.get(bot.uin) !== bot || (!group && data.message_type !== "private")) return
    const peer = group ? "g:"+data.conv_id : String(data.conv_id || "").split(":").slice(2).find(v => v !== bot.uin)
    if (group) {
      if (!uid(data.conv_id)) return
      bot.panelGroups?.add(data.conv_id)
    } else if (!uid(peer) || buildConvID(bot.uin,peer) !== data.conv_id) return
    const cache = this.cache.get(bot.uin)
    if (!group && cache && !cache.peers.has(peer) && data.sub_type !== "self")
      cache.peers.set(peer, { ...profile(peer,bot.fl.get(peer)), dm:true, friend:false })
    const seg = data.message.find(s => ["image","video","record"].includes(s.type))
    const shared = data.awe_type === 800 && !seg
    const media = shared ? sharedCover(data) : cdn(seg?.type==="video" ? seg.poster : seg?.url)
    this.capture(bot.uin, peer, { mine: data.sub_type === "self", mid: data.server_msg_id,
      sender:group ? data.user_id : peer,
      text: data.raw_message || (data.forward_json ? "[聊天记录]" : "[消息]"),
      media, kind:seg?.type || (shared ? "share" : "text") })
  }
  history(id,peer,before) {
    const bot = this.account(id), group = groupID(peer)
    const result=this.chat.list(id,peer,before)
    if (group) for (const m of result.messages) {
      if (m.mine) continue
      m.author=profile(m.sender || "群成员",bot.gml?.get(group)?.get(m.sender) || bot.profiles.users.get(m.sender))
    }
    return result
  }
  // 请求方只提供本库序号。按同一账号、会话、消息 ID 重新取得播放地址。
  async media(id, peer, seq, poster=false) {
    const bot = this.account(id)
    const group = groupID(peer)
    ensure((group || uid(peer)) && Number.isSafeInteger(seq))
    const asset = this.chat.asset.get(id,peer,seq)
    ensure(asset?.mid && ["image","video"].includes(asset.kind),"无媒体记录")
    const conv = group || buildConvID(id,peer)
    const contact = group ? bot.gl.get(group) : bot.fl.get(peer)
    const row = await bot.gateway.action("get_message",{
      conv_id:conv, server_msg_id:asset.mid, conv_short_id:contact?.conv_short_id,
    })
    ensure(row.conv_id===conv && row.server_msg_id===asset.mid &&
      (group ? uid(asset.sender) && row.sender_id===asset.sender : [id,peer].includes(row.sender_id)))
    const base = bot.gateway.base
    const video = asset.kind === "video" && !poster
    const image = asset.kind === "video" ? row.video?.poster : row.image
    const link = video ? rewriteHost(row.video?.play_url,base) : poster && image?.links?.medium ?
      rewriteHost(image.links.medium,base) : pickImageURL(image,base)
    ensure(link,"资源已失效")
    const url = new URL(link)
    ensure(url.origin===new URL(base).origin && url.pathname===(video?"/video":"/img"))
    const response = await fetch(url,{redirect:"error", signal:AbortSignal.timeout(45000)})
    ensure(response.ok,"资源不可用")
    const parts=[]
    let size=0
    for await (const part of response.body) {
      size+=part.length
      ensure(size <= 32*1024*1024,"媒体超过 32 MiB")
      parts.push(part)
    }
    ensure(size,"空媒体")
    const mime = response.headers.get("content-type")?.split(";")[0]
    return { body:Buffer.concat(parts), mime:video?"video/mp4":/^image\/(jpeg|png|webp|gif)$/.test(mime)?mime:"image/jpeg" }
  }
  async send(id, key, mode, text, file) {
    const bot = this.account(id)
    ensure(this.online(bot), "该账号未连接")
    ensure(uid(key) && key !== id && this.cache.get(id)?.peers.has(key), "请刷新联系人再发送")
    const chat = bot.pickFriend(key)
    ensure(chat.conv_id === buildConvID(id, key) && chat.bot === bot, "私信会话不匹配")
    return this.deliver(id,key,chat,mode,text,file)
  }
  // 自动任务只调用 send。群聊需要面板另外确认同一群号，绝不回退到私信。
  async sendGroup(id, peer, confirmed, mode, text, file) {
    const bot = this.account(id)
    const group = groupID(peer)
    ensure(this.online(bot), "该账号未连接")
    ensure(group && confirmed === group && bot.panelGroups?.has(group) &&
      bot.gl.get(group)?.conv_id === group, "请同步群聊并确认目标群号")
    const chat = bot.pickGroup(group)
    ensure(chat.bot === bot && chat.group_id === group && chat.conv_id === group, "群聊会话不匹配")
    return this.deliver(id,peer,chat,mode,text,file)
  }
  async deliver(id, key, chat, mode, text, file) {
    let ret, media = ""
    if (file) ensure(["image","video","record","sticker"].includes(mode))
    if (mode === "sticker") {
      media=cdn(file?.url)
      ensure(media,"表情地址不可用")
      text=file.name
      ret=await chat.sendEmoji(media,text,file.options)
    } else if (mode === "emoji") {
      media = this.validateMedia(id, {mode})
      ret = await chat.sendEmoji(media, "续火花", {image_type:"png", width:100, height:100})
      text = "[续火花]"
    } else if (file) {
      ret = await chat.sendMsg({type:mode,file,privateRecord:true})
      text = {image:"[图片]", video:"[视频]", record:"[语音视频]"}[mode]
    } else {
      ensure(mode === "text" && typeof text === "string" && text.trim() && text.length <= 1500, "请输入 1 至 1500 字")
      ret = await chat.sendMsg({type:"text",text})
    }
    const mid = ret?.server_msg_id
    ensure(mid, "未收到回执，请先在手机确认")
    const kind = media || mode==="image" ? "image" : file ? "video" : "text"
    this.capture(id, key, { mine:true, text, media, mid, kind })
    return true
  }
  summary(id) {
    const bot = this.account(id)
    const plan = this.plan(id)
    const state = this.cache.get(id)
    const emoji=this.resolveEmoji(id)
    return { ...profile(id,{...bot,...bot.profiles.users.get(id)}), online:this.online(bot),
      web:{...this.web.info(id),enabled:!!this.browserEnabled}, source:state?.source, count:state?.peers.size || 0, synced:state?.at, mutual: state?.mutual, dm:state?.dm,
      result:this.db.results?.[id], busy:this.busy.has(id), enabled:plan.enabled, time:plan.time, total:plan.targets.length,
      sent:plan.targets.filter(t=>this.status(id,t.uid)==="已发送").length,
      hasEmoji:!!emoji.item, expiry:emoji.item?.expiry, emojiSource:emoji.source,
      ownExpired:!!this.db.emoji[id] && emoji.source!=="own" }
  }
  status(id,key) {
    const m = this.db.marks[id+":"+key]
    return m?.day === clock().day ? m.status : ""
  }
  details(id) {
    const peers = this.cache.get(id)?.peers || new Map()
    const plan = this.plan(id)
    const list = new Map(peers), groups = new Map(), bot = this.account(id)
    for (const [key,g] of bot.gl || []) {
      if (!uid(key) || g.conv_id!==key) continue
      const people = [...(bot.gml?.get(key)?.values() || [])].filter(m=>m.user_id!==id)
        .map(m=>m.remark || m.nickname).filter(Boolean).slice(0,3)
      groups.set("g:"+key,{id:"g:"+key, group:true, archive:!bot.panelGroups?.has(key), name:g.group_name || people.join("、") || "群聊 "+key.slice(-6),
        avatar:cdn(g.avatar), last:g.last_msg_time})
    }
    for (const {peer} of this.chat.contacts.all(id)) {
      if (groupID(peer)) {
        if (!groups.has(peer)) groups.set(peer,{id:peer,group:true,name:"群聊 "+peer.slice(-6),archive:true})
        continue
      }
      if (!list.has(peer)) list.set(peer,{...profile(peer,this.account(id).fl.get(peer)),missing:true,archive:true})
    }
    for (const t of plan.targets) if (!list.has(t.uid)) list.set(t.uid,{id:t.uid,name:t.uid,missing:true})
    const sorted = source => [...source.values()].map(p=>{
        const last = this.chat.latest.get(id,p.id)
        return {...p, flame:p.flame?.until>Date.now()/1000?p.flame:undefined, status:this.status(id,p.id), last:last?.at || (p.last < 1e12 ? p.last*1000 : p.last),
          preview:last?.text.slice(0,60)}
      }).sort((a,b)=>(b.last||0)-(a.last||0))
    return { plan:{...defaults,...plan}, log:this.db.log.filter(r=>r.id===id).slice(0,200),
      peers:sorted(list),groups:sorted(groups) }
  }
}
