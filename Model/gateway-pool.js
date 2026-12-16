import fs from "node:fs"
import path from "node:path"
import net from "node:net"
import { promisify } from "node:util"
import { generateKeyPair, privateDecrypt, randomBytes } from "node:crypto"
import GatewayRunner from "./runner.js"
import { readGatewayConf, QR_TTL } from "./gateway.js"
import { InputError, ensure } from "./spark.js"

const makeKeyPair = promisify(generateKeyPair)
const validUID = id => typeof id === "string" && /^[1-9]\d{0,19}$/.test(id)
const phases = {qrcode:"等待扫码",scanned:"请在手机确认",sms:"需要短信验证",submitted:"正在验证",ready:"正在接入"}
const duration = 240000
const nonce = () => randomBytes(12).toString("hex")

async function localPort(port=0) {
  const server = net.createServer()
  await new Promise((resolve,reject)=>{
    server.once("error",reject)
    server.listen({host:"127.0.0.1",port,exclusive:true},resolve)
  })
  const chosen=server.address().port
  await new Promise(resolve=>server.close(resolve))
  return chosen
}

// 每个副号有独立的进程和工作目录。主号和手动配置的网关从不由此管理器停止。
export class GatewayPool {
  slots = new Map()
  queue = Promise.resolve()
  constructor(adapter, root="data/jumpbyte/accounts", Runner=GatewayRunner) {
    this.adapter=adapter
    this.root=path.resolve(root)
    this.Runner=Runner
    this.file=path.join(this.root,"accounts.json")
    if(fs.existsSync(this.file)){
      const saved=JSON.parse(fs.readFileSync(this.file,"utf8"))
      for(const {id,label,port,enabled} of saved) {
        ensure(validUID(id)&&/^[a-f0-9]{24}$/.test(label)&&Number.isInteger(port)&&port>1023&&port<65536&&
          !this.slots.has(id)&&![...this.slots.values()].some(v=>v.port===port||v.label===label))
        this.slots.set(id,{id,label,port,enabled:enabled===true})
      }
    }
  }
  get spark(){return this.adapter.spark}
  serial(fn){
    const p=this.queue.then(fn)
    this.queue=p.catch(()=>{})
    return p
  }
  save(){
    const rows=[...this.slots.values()].map(({id,label,port,enabled})=>({id,label,port,enabled}))
    fs.writeFileSync(this.file+".tmp",JSON.stringify(rows),{mode:0o600,flush:true})
    fs.renameSync(this.file+".tmp",this.file)
  }
  list(){
    return [...this.slots.values()].map(s=>({id:s.id,enabled:s.enabled,
      saved:this.spark.plan(s.id).targets.length, scheduled:this.spark.plan(s.id).enabled,
      phase:s.error || (!s.enabled?"已暂停":s.runner?.ready?"已接入":"连接中")}))
  }
  async launch(s, fresh){
    const primary=this.adapter.runner
    ensure(primary?.bin && fs.existsSync(primary.bin),"请先完成主网关安装")
    const dir=path.join(this.root,s.label)
    fs.mkdirSync(this.root,{recursive:true,mode:0o700})
    if(fresh)fs.mkdirSync(dir,{mode:0o700})
    else ensure(fs.existsSync(path.join(dir,"cookie.json")),"登录资料缺失，请重新扫码")
    ensure(!fs.lstatSync(dir).isSymbolicLink(),"账号目录异常")
    const r=new this.Runner({...primary.conf,work_dir:dir,port:s.port,restart:false,privateLog:true})
    s.runner=r
    if(!fresh){
      const conf=await readGatewayConf(dir)
      ensure(conf.url==="http://127.0.0.1:"+s.port,"副号网关配置不匹配")
      if(process.platform==="linux")await r.killOrphan()
      try{await localPort(s.port)}catch{throw new InputError("副号端口已被占用")}
    }
    // 使用主号现成的编译产物，不执行 git、go build 或浏览器。
    fs.copyFileSync(primary.bin,r.bin+".new",fs.constants.COPYFILE_FICLONE)
    fs.renameSync(r.bin+".new",r.bin)
    fs.rmSync(path.join(dir,"qrcode.png"),{force:true})
    r.onSignal=kind=>{
      if(s.runner!==r)return
      if(kind==="failed")s.failed=true
      if(!fresh && ["invalid","sms","qrcode"].includes(kind))s.failed=true
      if(s.id && r.conf.restart && ["invalid","qrcode","sms"].includes(kind)){
        r.conf.restart=false
        this.serial(()=>this.fail(s,"登录已失效，请重新扫码")).catch(()=>{})
      }
    }
    s.failed=false
    s.error=""
    s.expires=Date.now()+duration
    await r.start()
    r.proc?.stdin?.on("error",()=>{})
    this.watch()
  }
  watch(){
    if(this.timer)return
    this.timer=setInterval(()=>{
      if(this.polling)return
      this.polling=true
      this.serial(()=>this.poll()).catch(()=>Bot.makeLog("warn","副号状态检查失败","JumpByte"))
        .finally(()=>{this.polling=false})
    },1200)
    this.timer.unref()
  }
  restore(){
    if(this.restored)return this.queue
    this.restored=true
    return this.serial(async()=>{
      for(const s of this.slots.values())if(s.enabled){
        try{await this.launch(s,false)}
        catch(err){await this.fail(s,err instanceof InputError ? err.message : "恢复失败，请重新启动副号")}
      }
    })
  }
  async poll(){
    const active=[...this.slots.values()].filter(s=>s.runner && !s.connected)
    if(this.job?.runner)active.push(this.job)
    if(!active.length){clearInterval(this.timer);this.timer=null}
    for(const s of active){
      const r=s.runner
      if(s.failed || !r.proc || Date.now()>s.expires){
        await this.fail(s,Date.now()>s.expires?"登录已超时，请重新扫码":"网关未完成登录，请重新扫码")
        continue
      }
      if(!r.ready)continue
      try{
        const root="http://127.0.0.1:"+s.port
        const res=await fetch(root+"/health",{redirect:"error",signal:AbortSignal.timeout(3000)})
        const id=(await res.json()).data?.accounts?.[0]?.uid
        ensure(validUID(id),"网关没有返回账号 UID")
        ensure(!s.id || s.id===id,"扫码账号与原副号不一致")
        ensure(!this.spark.accounts.has(id) && !Bot[id] && (!this.slots.has(id)||s.id===id),
          "该 UID 已接入或已保存，请勿重复扫码")
        ensure(!this.adapter.clients.has(root),"该端口已绑定其他网关")
        const result=await this.adapter.connect({dir:r.work,extra:true,slot:id,name:"副号 "+id})
        ensure(result===id,"副号连接失败，请稍后重试")
        s.base=root
        s.id=id
        s.connected=true
        s.enabled=true
        r.conf.restart=true
        if(s===this.job){
          const old=this.slots.get(id)
          this.slots.set(id,s)
          try{this.save()}catch(e){
            if(old)this.slots.set(id,old)
            else this.slots.delete(id)
            throw e
          }
          this.finish(s,{id,phase:"已接入"})
          if(old)await this.discard(old)
        }
        await fs.promises.rm(path.join(r.work,"qrcode.png"),{force:true}).catch(()=>{})
        this.spark.sync(id,true).catch(()=>{})
      }catch(err){
        await this.fail(s,err instanceof InputError ? err.message : "副号连接失败，请稍后重试")
      }
    }
  }
  async halt(s){
    const r=s.runner
    s.runner=null
    s.connected=false
    const bot=this.spark.accounts.get(s.id)
    if(s.base && bot?.gateway?.base===s.base && bot.gateway.dir===r?.work){
      this.adapter.disconnect(s.base)
      this.spark.accounts.delete(s.id)
      this.spark.cache.delete(s.id)
      if(Bot[s.id]===bot){
        delete Bot[s.id]
        if(Bot.bots?.[s.id]===bot)delete Bot.bots[s.id]
        if(Array.isArray(Bot.uin)){
          const i=Bot.uin.findIndex(v=>String(v)===s.id)
          if(i>=0)Bot.uin.splice(i,1)
          if(String(Bot.uin.now)===s.id)delete Bot.uin.now
        }
      }
    }
    if(r)await r.stop()
  }
  async discard(s){
    if(!/^[a-f0-9]{24}$/.test(s.label))return
    await fs.promises.rm(path.join(this.root,s.label),{recursive:true,force:true,maxRetries:3})
      .catch(()=>Bot.makeLog("warn","副号临时目录清理失败","JumpByte"))
  }
  finish(s,result){
    this.last={owner:s.owner,ticket:s.ticket,result}
    delete s.smsKeys
    delete s.owner
    delete s.operator
    delete s.ticket
    this.job=null
  }
  async fail(s,error){
    await this.halt(s)
    if(s===this.job){
      this.finish(s,{error,phase:"未完成"})
      await this.discard(s)
    }else s.error=error
  }
  async begin(owner,operator,id){
    ensure(!this.job,"已有网关正在扫码，请完成或取消后再添加")
    if(id!==undefined){
      const old=this.slots.get(id)
      ensure(old && !old.runner && !this.spark.accounts.has(id),"请先暂停需要重新扫码的副号")
    }
    let port
    do { port=await localPort() } while([...this.slots.values()].some(s=>s.port===port))
    const s={id,owner,operator,ticket:nonce(),label:nonce(),port}
    this.job=s
    this.last=null
    try{await this.launch(s,true)}
    catch(err){
      await this.fail(s,"无法启动副号网关")
      throw err
    }
    return {ticket:s.ticket}
  }
  view(owner,ticket){
    if(this.last && this.last.owner===owner && this.last.ticket===ticket)return this.last.result
    const s=this.job
    ensure(s && owner===s.owner && s.ticket===ticket,"请重新打开网关扫码")
    const r=s.runner
    if(!r)return {phase:"正在启动网关"}
    const stage=r.ready?"ready":r.loginStage
    const view={phase:phases[stage] || "正在启动网关",expires:s.expires,sms:stage==="sms"}
    if(stage==="qrcode"){
      const file=path.join(r.work,"qrcode.png")
      const stat=fs.statSync(file,{throwIfNoEntry:false})
      if(stat?.size>0 && stat.size<1024*1024 && Date.now()-stat.mtimeMs<QR_TTL*1000){
        view.image="data:image/png;base64,"+fs.readFileSync(file,"base64")
        view.expires=Math.min(view.expires,stat.mtimeMs+QR_TTL*1000)
      }
    }
    return view
  }
  smsJob(owner,operator,ticket){
    const s=this.job
    ensure(s && owner && operator && ticket && s.owner===owner && s.operator===operator &&
      s.ticket===ticket && Date.now()<s.expires && !s.runner?.ready && s.runner?.loginStage==="sms",
      "短信验证已结束或不属于此窗口")
    return s
  }
  async smsKey(owner,operator,ticket){
    const s=this.smsJob(owner,operator,ticket)
    // 仅在等待短信时生成，异步生成避免卡住消息处理。密钥不写入账号索引。
    s.smsKeys ??= makeKeyPair("rsa",{modulusLength:2048})
    const keys=await s.smsKeys
    this.smsJob(owner,operator,ticket)
    return {pem:keys.publicKey.export({type:"spki",format:"pem"})}
  }
  async submitSms(owner,operator,ticket,payload){
    const s=this.smsJob(owner,operator,ticket)
    ensure(s.smsKeys && typeof payload==="string" && payload.length===344, "请重新输入短信验证码")
    const keys=await s.smsKeys
    this.smsJob(owner,operator,ticket)
    let plain
    try {
      plain=privateDecrypt({key:keys.privateKey,oaepHash:"sha256"},Buffer.from(payload,"base64"))
      ensure(this.sms(operator,plain.toString()),"提交失败，请检查短信验证状态")
    } catch {
      throw new InputError("提交失败，请检查短信验证状态")
    } finally { plain?.fill(0) }
    return {ok:true}
  }
  sms(operator,code){
    const s=this.job
    if(!s || s.operator!==operator || s.runner?.loginStage!=="sms" || s.runner.ready ||
       !/^\d{4,8}$/.test(code) || Date.now()>=s.expires)return false
    if(!s.runner.write(code))return false
    delete s.smsKeys
    s.runner.loginStage="submitted"
    return true
  }
  cancel(owner,ticket){
    return this.serial(async()=>{
      if(this.job?.owner===owner && (!ticket||this.job.ticket===ticket))
        await this.fail(this.job,"已取消")
    })
  }
  async manage(op,id){
    const s=this.slots.get(id)
    ensure(s && (!this.job || this.job.id!==id),"副号不可用或正在登录")
    ensure(!this.spark.busy.has(id)&&!this.spark.syncing.has(id)&&!this.spark.web.info(id).active,
      "账号正在执行任务或同步，请稍后再试")
    if(op==="start"){
      ensure(!s.runner && !this.spark.accounts.has(id),"副号已在运行")
      try{
        await this.launch(s,false)
        s.enabled=true
        this.save()
      }catch(err){await this.fail(s,"启动失败，请检查副号登录状态");throw err}
    } else if(op==="pause"){
      await this.halt(s)
      s.enabled=false
      s.error=""
      this.save()
    } else if(op==="remove"){
      ensure(!this.spark.plan(id).enabled,"请先关闭该账号的自动续火再删除")
      if(s.enabled||s.runner||this.spark.accounts.has(id)){
        await this.halt(s)
        s.enabled=false
        s.error=""
      }
      this.slots.delete(id)
      try{this.save()}catch(e){this.slots.set(id,s);throw e}
      await this.discard(s)
    }else throw new InputError("未知网关操作")
    return {ok:true}
  }
}
