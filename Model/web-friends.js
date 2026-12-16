import { randomBytes } from "node:crypto"
import { WebError, launchWeb, currentUser, pullWeb } from "./douyin-page.js"
import { setTimeout as sleep } from "node:timers/promises"
import fs from "node:fs"
import path from "node:path"

const pending = new Set(["启动中","等待扫码","正在同步"])
const website = "https://www.douyin.com/"
const safePage = page => {
  try { return new URL(page.url()).origin === "https://www.douyin.com" } catch { return false }
}
async function open(label) {
  const browser = await launchWeb(label)
  try {
    const page=await browser.newPage()
    await page.setViewport({width:1120,height:760})
    await page.goto(website,{waitUntil:"domcontentloaded",timeout:40000})
    return {browser,page}
  } catch(err) {await browser.close().catch(()=>{});throw err}
}
async function discard(label) {
  if(!/^[a-f0-9]{24}$/.test(label))return
  const dir = "jpweb-"+label
  const root = process.getuid?.()===0 && process.platform==="linux" ?
    "/var/lib/private" : path.resolve("data/jumpbyte/spark/browser")
  const target=path.resolve(root,dir)
  if(path.dirname(target)!==root)return
  await fs.promises.rm(target,{recursive:true,force:true,maxRetries:3}).catch(()=>{})
}
const reason = err => err instanceof WebError ? err.message : "网页连接中断，请重试扫码或检查 Chromium"

export class WebFriends {
  jobs = new Map()
  running = new Map()
  errors = new Map()
  constructor(spark,driver={open,currentUser,pullWeb,discard}) {
    this.spark=spark
    this.driver=driver
    spark.db.web ||= {}
  }
  binding(id) { return this.spark.db.web[id] }
  info(id) {
    const w=this.binding(id)
    return {linked:!!w, at:w?.at, count:w?.count, scanned:w?.scanned,
      error:this.errors.get(id), active:pending.has(this.jobs.get(id)?.phase)||this.running.has(id)}
  }
  commit(id,label,result) {
    const old=this.binding(id)
    this.spark.db.web[id]={label,at:Date.now(),count:result.friends.size,scanned:result.scanned}
    try {this.spark.save()}catch(err){
      if(old)this.spark.db.web[id]=old
      else delete this.spark.db.web[id]
      throw err
    }
    this.errors.delete(id)
    if(old && old.label!==label) void this.driver.discard(old.label)
  }
  // 计划和 #jp好友列表共享同一账号的读操作。未绑定账号继续走原有网关。
  async read(bot) {
    const id=bot.uin, link=this.binding(id)
    if(!link)return null
    if(this.running.has(id))return this.running.get(id)
    if(pending.has(this.jobs.get(id)?.phase))throw new WebError("网页登录进行中")
    const task=(async()=>{
      let browser
      try{
        const opened=await this.driver.open(link.label)
        browser=opened.browser
        const page=opened.page
        await sleep(1200)
        const self=await this.driver.currentUser(page,id)
        if(!self)throw new WebError("请打开网页登录完成验证")
        const result=await this.driver.pullWeb(page,self)
        if(this.binding(id)!==link||this.spark.accounts.get(id)!==bot)throw new WebError("账号已切换")
        this.commit(id,link.label,result)
        return result
      }catch(err){
        this.errors.set(id,reason(err))
        throw new WebError(reason(err))
      }finally{await browser?.close().catch(()=>{})}
    })().finally(()=>this.running.delete(id))
    this.running.set(id,task)
    return task
  }
  start(id,owner) {
    const old=this.jobs.get(id)
    if(pending.has(old?.phase)){
      if(old.owner!==owner)throw new WebError("此账号正在另一面板登录")
      return
    }
    if(this.running.has(id)||this.spark.busy.has(id)||this.spark.syncing.has(id))throw new WebError("账号正在同步或执行任务，请稍后重试")
    const job={owner,phase:"启动中",label:randomBytes(12).toString("hex"),expires:Date.now()+300000}
    this.jobs.set(id,job)
    job.task=this.login(id,job)
  }
  async login(id,j) {
    const bot=this.spark.account(id)
    try{
      const opened=await this.driver.open(j.label)
      Object.assign(j,opened)
      if(j.cancelled)return
      j.phase="等待扫码"
      while(Date.now()<j.expires && !j.cancelled){
        await sleep(2400)
        if(j.cancelled)break
        if(j.page.isClosed())throw new WebError("网页已关闭")
        if(!safePage(j.page))continue
        let self
        try {self=await this.driver.currentUser(j.page,id)}
        catch(err){if(err instanceof WebError && err.message.includes("不一致"))throw err;continue}
        if(!self)continue
        j.phase="正在同步"
        const result=await this.driver.pullWeb(j.page,self,progress=>{j.progress=progress})
        await this.spark.syncing.get(id)?.catch(()=>{})
        if(j.cancelled||this.spark.accounts.get(id)!==bot)break
        this.commit(id,j.label,result)
        j.bound=true
        await this.spark.sync(id,true,result)
        j.phase="已完成"
        return
      }
      throw new WebError("本次登录已结束，请重新扫码")
    }catch(err){j.phase="未完成";j.error=reason(err)}
    finally{
      await j.browser?.close().catch(()=>{})
      if(!j.bound)await this.driver.discard(j.label)
      j.page=null;j.browser=null
      if(j.cancelled && this.jobs.get(id)===j)this.jobs.delete(id)
    }
  }
  owned(id,owner) {
    const j=this.jobs.get(id)
    if(!j||j.owner!==owner||j.cancelled)throw new WebError("请重新打开网页登录")
    return j
  }
  async view(id,owner) {
    const j=this.owned(id,owner)
    const out={phase:j.phase,expires:j.expires,error:j.error,progress:j.progress}
    if(j.phase==="等待扫码"&&j.page&&safePage(j.page)){
      if((await j.page.title().catch(()=>"")).includes("验证码")) out.phase="请在下方完成人工验证"
      const img=await j.page.screenshot({type:"jpeg",quality:84,encoding:"base64"}).catch(()=>null)
      if(img && j.phase==="等待扫码" && j.page && safePage(j.page))out.image="data:image/jpeg;base64,"+img
    }
    return out
  }
  async pointer(id,owner,input) {
    const j=this.owned(id,owner)
    if(j.phase!=="等待扫码"||!j.page||!safePage(j.page)||Date.now()>=j.expires)throw new WebError("当前页面不可操作")
    const {x,y,event}=input
    if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>1||y<0||y>1||!["down","move","up"].includes(event))
      throw new WebError("无效操作")
    const mouse=j.page.mouse
    await mouse.move(Math.round(x*1119),Math.round(y*759))
    if(event==="down")await mouse.down()
    if(event==="up")await mouse.up()
  }
  async cancel(id,owner) {
    const j=this.jobs.get(id)
    if(!j||j.owner!==owner)return
    j.cancelled=true
    await j.browser?.close().catch(()=>{})
    await j.task
    if(this.jobs.get(id)===j)this.jobs.delete(id)
  }
  stop(owner) {
    for(const [id,j] of this.jobs)if(!owner||owner===j.owner)void this.cancel(id,j.owner)
  }
  async unlink(id) {
    if(this.spark.busy.has(id)||this.info(id).active||this.spark.syncing.has(id))throw new WebError("请等待当前任务结束")
    const link=this.binding(id)
    if(!link)return
    delete this.spark.db.web[id]
    try{this.spark.save()}catch(err){this.spark.db.web[id]=link;throw err}
    this.errors.delete(id)
    this.spark.cache.delete(id)
    await this.driver.discard(link.label)
  }
}
