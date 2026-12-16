import { createHash } from "node:crypto"
import { ensure } from "./spark.js"
import { permits } from "../web/decision.js"

const hook = Symbol.for("jumpbyte.messageAccess")
const uid = /^[1-9]\d{0,19}$/
const peer = /^(?:[pg]:[1-9]\d{0,19}|m:[1-9]\d{0,19}:[1-9]\d{0,19})$/
const key = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0,32)
const empty = () => ({rev:0, policies:{}})
const directory = entry => String(entry.key).split("/")[0]
const method = rule => typeof rule.fnc === "string" ? rule.fnc : rule.fnc?.name || "fnc"
const pluginKey = entry => key("plugin", entry.key, entry.name)
const ruleKey = (id,rule) => key(id, method(rule), String(rule.reg), String(rule.event || ""))
const clip = (s,n) => String(s||"").length>n ? String(s).slice(0,n)+"…" : String(s||"")

// 面板与分发共用规则指纹，热重载替换规则对象时自动失效。
const ruleMemo=new WeakMap()
function fingerprint(id,rule) {
  const saved=ruleMemo.get(rule)
  if(saved?.id===id && saved.reg===rule.reg && saved.fnc===rule.fnc && saved.event===rule.event)return saved.key
  const value=ruleKey(id,rule)
  ruleMemo.set(rule,{id,key:value,reg:rule.reg,fnc:rule.fnc,event:rule.event})
  return value
}
function catalog(loader) {
  const rows=new Map(),seen=new Set()
  for (const entry of loader.priority) {
    const p=entry.plugin, dir=directory(entry)
    if (!p || !["message","*"].includes(String(p.event||"message").split(".")[0])) continue
    const parent=key("dir",dir), id=pluginKey(entry)
    if(!rows.has(parent))rows.set(parent,{id:parent,dir,name:dir,folder:true,rules:[]})
    const row=rows.get(id) || {id,dir,parent,name:String(entry.name),desc:clip(p.dsc,100),rules:[]}
    rows.set(id,row)
    for(const rule of Array.isArray(p.rule)?p.rule:[]){
      if(!rule || (rule.event && !["message","*"].includes(String(rule.event).split(".")[0])))continue
      const rid=fingerprint(id,rule)
      if(seen.has(rid))continue
      seen.add(rid)
      row.rules.push({id:rid,method:method(rule),pattern:clip(rule.reg,240)})
    }
  }
  return [...rows.values()].sort((a,b)=>a.dir.localeCompare(b.dir)||Number(!!b.folder)-Number(!!a.folder)||a.name.localeCompare(b.name))
}

// 只为本次抖音消息裁剪候选项。框架缓存、插件单例、正则与其余适配器共用的数组均保持原样。
function filterEntries(entries, event, policies, dirs) {
  const group=event.message_type==="group" ? String(event.group_id||"?") : ""
  const sender=String(event.user_id||"")
  const allowed=id=>permits(policies[id],group,sender)
  const result=[]
  for(const entry of entries){
    const dir=directory(entry)
    if(dirs && !dirs.has(dir)){result.push(entry);continue}
    const id=pluginKey(entry)
    const blocked=!allowed(key("dir",dir)) || !allowed(id)
    const plugin=entry.plugin
    // 主人仍可私聊取回管理入口，权限继续交给原插件和框架校验。
    const rescue=event.isMaster && !group && entry.name==="JumpByteAdapter" &&
      /^#?jp(?:续火面板|面板(?:下线)?)$/i.test(String(event.msg))
    if(blocked && !rescue)continue
    const rules=plugin.rule
    if(!Array.isArray(rules)||!rules.length){result.push(entry);continue}
    const selected=rules.filter(r=>(rescue && r.fnc==="Panel") || (!blocked && allowed(fingerprint(id,r))))
    if(selected.length===rules.length)result.push(entry)
    else {
      // 保留插件实例的其他自有属性，避免 beforeMessage/afterMessage 克隆时丢失状态。
      const descriptors=Object.getOwnPropertyDescriptors(plugin)
      descriptors.rule={value:selected,enumerable:true,writable:true,configurable:true}
      result.push({...entry,plugin:Object.create(Object.getPrototypeOf(plugin),descriptors)})
    }
  }
  return result
}

export class Access {
  constructor(spark,loader) {
    this.spark=spark
    this.loader=loader
    this.index=new Map()
  }
  install() {
    const loader=this.loader
    if(typeof loader?.candidates!=="function" || !Array.isArray(loader.priority))return false
    if(!loader[hook]){
      const original=loader.candidates
      const state={original}
      state.wrapper=function(event){
        const entries=original.call(this,event)
        return state.current?.filter(entries,event) ?? entries
      }
      loader.candidates=state.wrapper
      loader[hook]=state
    }
    loader[hook].current=this
    return true
  }
  uninstall(){
    const loader=this.loader,state=loader?.[hook]
    if(state?.current!==this)return
    state.current=null
    if(loader.candidates===state.wrapper){
      loader.candidates=state.original
      delete loader[hook]
    }
  }
  filter(entries,e){
    if(e?.post_type!=="message" || e.bot?.adapter?.id!=="douyin" || !["group","private"].includes(e.message_type))return entries
    const account=this.spark.db.access?.[e.self_id]
    if(!account)return entries
    let cached=this.index.get(e.self_id)
    if(cached?.account!==account){
      const dirs=new Set(Object.values(account.policies).filter(p=>p.enabled).map(p=>p.dir))
      cached={account,dirs}
      this.index.set(e.self_id,cached)
    }
    if(!cached.dirs.size)return entries
    return filterEntries(entries,e,account.policies,cached.dirs)
  }
  view(id){
    this.spark.account(id)
    ensure(this.loader?.[hook]?.current===this,"当前框架不支持插件限制，请检查 JiuLi 版本")
    return {...(this.spark.db.access?.[id]||empty()),catalog:catalog(this.loader)}
  }
  update(id,input){
    const view=this.view(id), target=input.target
    ensure(view.rev===input.rev,"设置已在其他页面变更，请重新载入")
    ensure(typeof target==="string" && /^[a-f0-9]{32}$/.test(target))
    const policies={...view.policies}
    if(input.remove===true){
      ensure(policies[target],"没有需要删除的限制")
      delete policies[target]
    }else{
      const row=view.catalog.find(r=>r.id===target || r.rules.some(v=>v.id===target))
      ensure(row,"插件已卸载或规则已变更，请重新载入")
      const rule=row.rules.find(r=>r.id===target)
      const p=input.policy
      ensure(p && [p.enabled,p.private,p.group].every(x=>typeof x==="boolean"))
      ensure(p.overrides && typeof p.overrides==="object" && !Array.isArray(p.overrides))
      const entries=Object.entries(p.overrides)
      ensure(entries.length<=1000 && entries.every(([k,v])=>peer.test(k) && typeof v==="boolean"),"请检查 UID、群号及例外数量（最多 1000 个）")
      policies[target]={dir:row.dir,label:clip(row.name+(rule?" · "+rule.method:""),120),
        enabled:p.enabled,private:p.private,group:p.group,overrides:Object.fromEntries(entries)}
    }
    const previous=this.spark.db.access
    this.spark.db.access={...previous,[id]:{rev:view.rev+1,policies}}
    try{this.spark.save()}catch(error){this.spark.db.access=previous;throw error}
    return this.spark.db.access[id]
  }
  members(id,group){
    const bot=this.spark.account(id)
    ensure(typeof group==="string" && uid.test(group) && bot.gl.has(group),"请选择当前账号的群聊")
    const members=[]
    for(const [user,m] of bot.gml.get(group)||[]){
      if(typeof user==="string" && user!==id && uid.test(user))members.push({id:user,name:m.remark||m.nickname||user})
    }
    return {members}
  }
}
