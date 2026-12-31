import { lanOrigin } from "./panel-delivery.js"
import { flameInfo } from "./flame-info.js"
import { Stickers } from "./stickers.js"
import { senders, notifyResult } from "./spark-report.js?qq=1"
import { InputError as ReportInputError } from "./spark.js?line=2"
import { WebError } from "./douyin-page.js"
import express from "express"
import { fileURLToPath } from "node:url"
import { randomBytes } from "node:crypto"
import { Spark, InputError, ensure, clock } from "./spark.js"

const base = "/jumpbyte"
const assets = fileURLToPath(new URL("../web/", import.meta.url))
const random = () => randomBytes(32).toString("base64url")

// 入口只信任管理员配置，决不使用请求头拼装一次性链接。
export function panelOrigin(value, port) {
  if (!value) return "http://127.0.0.1:" + port
  const url = new URL(value)
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
      url.href !== url.origin + "/" || !/^https?:\/\/[^/?#@\s\\]+\/?$/i.test(value))
    throw new Error("panel_origin 只允许 HTTP(S) 源地址")
  return url.origin
}

export function installPanel(app, spark = new Spark(), publicOrigin = "", options = {}) {
  const stickers=new Stickers(spark)
  const tickets = new Map(), sessions = new Map(), sending = new Set()
  const direct = publicOrigin.startsWith("http://")
  const ticketMinutes = direct ? 2 : 5
  const sessionMinutes = direct ? 15 : 120
  const stop = key => {
    spark.web.stop(key)
    if (spark.pool?.job?.owner===key) spark.pool.cancel(key).catch(()=>{})
  }
  const expire = (revoke = () => false) => {
    for (const table of [tickets,sessions]) for (const [key, value] of table)
      if (Date.now() >= value.until || revoke(value)) { table.delete(key); if (table===sessions) stop(key) }
  }
  const tick = () => { expire(); if (!options.externalTick) spark.tick().catch(() => Bot.makeLog("warn","续火调度异常","JumpByte")) }
  const timer = setInterval(tick, 30000)
  timer.unref()
  const router = express.Router()
  router.use((req,res,next) => {
    const local = ["127.0.0.1","::1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress)
    const host = req.get("host") || ""
    const origin = req.get("origin")
    const loopback = local && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)
    if (req.get("forwarded") || req.get("x-forwarded-for") || req.get("x-real-ip"))
      return res.sendStatus(403)
    const lan=!publicOrigin && lanOrigin(req.socket,host)
    if (lan || (direct && "http://" + host === publicOrigin)) {
      // 直连只在主人签发入口或存在有效会话期间开放。仅信任 TCP 对端。
      expire()
      const opened=lan
        ? [...tickets.values()].some(g=>g.lan.includes(lan)) || [...sessions.values()].some(s=>s.lan===lan && s.client===req.socket.remoteAddress)
        : tickets.size || sessions.size
      if (!opened) {
        res.set("Cache-Control","no-store")
        if (req.method === "POST") return res.status(401).json({error:"请私聊发送 #jp面板 获取新链接"})
        return res.status(404).type("text").send("入口已关闭，请私聊机器人发送 #jp面板 获取新链接")
      }
      if ((origin || req.method === "POST") && origin !== (lan||publicOrigin)) return res.sendStatus(403)
      req.panelLan=lan||undefined
      req.panelClient = req.socket.remoteAddress
    } else if (!loopback || (origin && origin !== "http://" + host &&
               (direct || origin !== publicOrigin))) return res.sendStatus(403)
    res.set({
      "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff",
      "Referrer-Policy":"no-referrer", "X-Frame-Options":"DENY",
      "Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; connect-src 'self'; media-src https: blob:; base-uri 'none'; form-action 'none'"
    })
    next()
  })
  router.use(express.static(assets, { fallthrough: true, index:"index.html", redirect:false }))
  router.post("/api/login", express.json({limit:"2kb", inflate:false}), (req,res) => {
    expire()
    const key = req.body?.ticket
    const grant = tickets.get(key)
    if (!grant || (direct && !req.panelClient) || (req.panelLan && !grant.lan.includes(req.panelLan))) return res.status(401).json({error:"链接已失效，请私聊发送 #jp面板"})
    tickets.delete(key)
    const token = random()
    sessions.set(token, { scope: grant.scope, owner: grant.owner, client: req.panelClient, lan:req.panelLan,
      until:Date.now()+sessionMinutes*60000 })
    res.json({token})
  })
  router.use("/api", (req,res,next) => {
    const key = req.get("authorization")?.match(/^Bearer ([\w-]{43})$/)?.[1]
    const s = sessions.get(key)
    if (!s || s.lan!==req.panelLan || s.client !== req.panelClient || s.until <= Date.now()) return res.status(401).json({error:"请重新登录"})
    req.panel = { ...s, key }
    next()
  })
  const raw = express.raw({type:"application/x-jumpbyte-media", limit:"32mb"})
  router.post("/api/:op", express.json(), raw, async (req,res) => {
    try {
      const op = req.params.op
      const input = Buffer.isBuffer(req.body) ? req.query : req.body || {}
      const {scope,key} = req.panel
      const ids = [...spark.accounts.keys()].filter(id => !scope || scope === id)
      if (op === "session") return res.json({ok:true})
      if (op === "logout") { sessions.delete(key); stop(key); return res.json({}) }
      const pool = !scope && spark.pool
      if (op === "emoji-share") {
        ensure(!scope,"请从全账号面板设置共享表情")
        spark.setEmojiShare(input)
        return res.json({ok:true})
      }
      if (op === "accounts") return res.json({accounts:ids.map(id => spark.summary(id)),
        emojiShare:scope?null:spark.sharedEmoji(),
        senders:scope?null:senders(),manager:!!pool,slots:pool ? pool.list() : []})
      const { id, peer } = input
      if (op.startsWith("gateway-")) {
        ensure(pool,"请从其他平台的主人私聊打开全账号面板")
        if(op==="gateway-begin")return res.json(await pool.serial(()=>pool.begin(key,req.panel.owner,id)))
        ensure(op!=="gateway-view" || typeof input.ticket==="string")
        if(op==="gateway-view")return res.json(pool.view(key,input.ticket))
        if(op==="gateway-key")return res.json(await pool.smsKey(key,req.panel.owner,input.ticket))
        if(op==="gateway-sms")return res.json(await pool.submitSms(key,req.panel.owner,input.ticket,input.payload))
        if(op==="gateway-cancel"){
          ensure(typeof input.ticket==="string" && !!input.ticket)
          await pool.cancel(key,input.ticket)
          return res.json({ok:true})
        }
        ensure(!sending.has(id),"正在发送，请稍后再试")
        return res.json(await pool.serial(()=>pool.manage(op.slice(8),id)))
      }
      ensure(ids.includes(id),"账号不可用")
      if(op==="push-test"){
        ensure(!scope,"请从全账号面板测试推送")
        const plan=spark.plan(id)
        ensure(plan.rev===input.rev&&plan.push?.enabled,"请先保存并刷新推送设置")
        const cooldown=spark.pushTests??=new Map()
        const target=JSON.stringify([plan.push.bot,plan.push.user])
        ensure(!(cooldown.get(target)>Date.now()),"测试间隔为 30 秒")
        for(const [key,until] of cooldown)if(until<=Date.now())cooldown.delete(key)
        cooldown.set(target,Date.now()+30000)
        return res.json({status:await notifyResult(id,{},plan.push,true)})
      }
      if(op==="flame-info")return res.json(await flameInfo(spark,input))
      if(op==="stickers")return res.json(stickers.list(id))
      if(op==="sticker-sync")return res.json(await stickers.sync(id))
      if(op==="sticker-thumb")return res.type("image/webp").send(stickers.thumb(id,input.key))
      if(op==="sticker-remove")return res.json(stickers.remove(id,input.key))
      if(op==="sticker-add"||op==="sticker-import"){
        if(op==="sticker-import")ensure(Buffer.isBuffer(req.body)&&req.body.length,"请先选择图片")
        ensure(!sending.has(id),"正在处理图片，请稍后再试")
        sending.add(id)
        try{return res.json(await stickers.save(id,input,op==="sticker-import"?req.body:null))}
        finally{sending.delete(id)}
      }
      if (op === "access") return res.json(spark.access.view(id))
      if (op === "access-save") return res.json(spark.access.update(id,input))
      if (op === "access-members") return res.json(spark.access.members(id,input.group))
      if (op === "web-start") {
        ensure(spark.browserEnabled,"已关闭浏览器同步")
        ensure(spark.online(spark.account(id)), "请先连接此账号的 IM 网关")
        spark.web.start(id,key)
        return res.json({ok:true})
      }
      if (op === "web-view") return res.json(await spark.web.view(id,key))
      if (op === "web-pointer") {
        await spark.web.pointer(id,key,input)
        return res.json({ok:true})
      }
      if (op === "web-cancel") {
        await spark.web.cancel(id,key)
        return res.json({ok:true})
      }
      if (op === "web-unlink") {
        await spark.web.unlink(id)
        return res.json({ok:true})
      }
      if (op === "preview") {
        ensure(typeof input.text==="string" && input.text.length<=300)
        const sample=spark.cache.get(id)?.peers.get(peer) || {name:"好友"}
        const preview={}
        const text=await spark.renderText(id,input.text,sample,clock().day,{...spark.plan(id),...input},preview)
        return res.json({text,...preview})
      }
      if (op === "media") {
        const {body,mime} = await spark.media(id,peer,input.seq,input.poster===true)
        return res.type(mime).send(body)
      }
      if (op === "chat") {
        ensure(typeof peer === "string" && (spark.cache.get(id)?.peers.has(peer) || (peer.startsWith("g:") && spark.account(id).gl?.has(peer.slice(2))) || spark.chat.latest.get(id,peer)), "请重新选择联系人")
        return res.json(spark.history(id,peer,input.before))
      }
      if (op === "sync") await spark.sync(id, true)
      else if (op === "settings") {
        ensure(!scope || input.push===undefined,"请从全账号面板设置推送")
        spark.configure(id,input)
      }
      else if (op === "run") {
        ensure(input.rev === spark.plan(id).rev,"请刷新并检查任务状态")
        spark.checkRun(id,true)
        spark.run(id,true).catch(() => Bot.makeLog("warn","本次续火执行中断，请核对回执",id))
      } else if (op === "send" || op === "upload" || op === "sticker-send") {
        ensure(!sending.has(id),"上一条消息仍在发送")
        const {mode,file}=op==="sticker-send" ? stickers.payload(id,input.key) :
          {mode:input.mode,file:op==="upload"?req.body:null}
        ensure(mode!=="sticker"||op==="sticker-send")
        if (op === "upload") ensure(Buffer.isBuffer(file) && file.length)
        sending.add(id)
        try {
          if (input.group !== undefined) await spark.sendGroup(id,peer,input.group,mode,input.text,file)
          else await spark.send(id,peer,mode,input.text,file)
        }
        finally { sending.delete(id) }
      } else if (op === "detail") {
        if ((!spark.cache.has(id) || !spark.account(id).panelGroups) && spark.online(spark.account(id))) await spark.sync(id)
      } else throw new InputError("未知操作")
      const details=spark.details(id)
      if(scope)delete details.plan.push
      res.json({account:spark.summary(id), ...details})
    } catch (err) {
      res.status(400).json({error:err instanceof InputError || err instanceof ReportInputError || err instanceof WebError ? err.message : "操作失败，请核对连接及手机回执"})
    }
  })
  router.use((err,req,res,next) => res.status(400).json({error:"请求格式错误或文件超过 32 MiB"}))
  router.use((req,res) => res.sendStatus(404))
  app.get(base, (req,res,next) => req.path === base ? res.redirect(base+"/") : next())
  app.use(base, router)
  if (!app.public?.includes(base)) app.public?.push(base)
  if (!app.quiet?.includes(base+"/api/")) app.quiet?.push(base+"/api/")
  return {
    spark, retire(){
      clearInterval(timer)
      for (const key of sessions.keys()) stop(key)
      tickets.clear()
      sessions.clear()
    }, close:() => { clearInterval(timer); spark.web.stop(); spark.chat.close() },
    ticketMinutes, sessionMinutes,
    revoke(owner) { expire(value => value.owner === owner) },
    cancelIssue(path,owner){
      const key=path.split("#")[1]
      if(tickets.get(key)?.owner===owner)tickets.delete(key)
    },
    issue(scope, owner, lan=[]) {
      expire()
      for (const [key, grant] of tickets) if (owner && grant.owner === owner) tickets.delete(key)
      const key = random()
      tickets.set(key,{scope,owner,lan:[...lan],until:Date.now()+ticketMinutes*60000})
      return base+"/#"+key
    },
  }
}
