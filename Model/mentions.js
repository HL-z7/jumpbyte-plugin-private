// IM 扩展字段的长 UID 不能经过 Number。只检查消息本身，避免把引用中的 @ 当作新提及。
function mentioned(event) {
  const ids=new Set()
  const add=value=>{
    if(Array.isArray(value)){for(const v of value)add(v);return}
    if(value && typeof value==="object"){add(value.uid??value.user_id??value.id);return}
    if(typeof value==="number"&&!Number.isSafeInteger(value))return
    for(const uid of String(value??"").replace(/[\[\]"]/g,"").split(/[,\s]+/)){
      if(/^[1-9]\d{0,19}$/.test(uid))ids.add(uid)
    }
  }
  add(event.mentioned_users)
  add(event.mentions)
  const proto=Array.isArray(event.proto)?event.proto:[]
  const ext=proto.filter(f=>f.f===100 && Array.isArray(f.v)).flatMap(f=>f.v.filter(x=>x.f===5))
  for(const field of [...proto,...ext]){
    if(field.t==="message" && Array.isArray(field.v)){
      const name=field.v.find(x=>x.f===1)?.v
      if(name==="s:mentioned_users"||name==="mentioned_users")add(field.v.find(x=>x.f===2)?.v)
    }
    if(field.f===8 && field.t==="string" && /mentioned_users|at_user_list|mention_users/.test(field.v)){
      try{
        const body=JSON.parse(field.v.replace(/([:,\[]\s*)(\d{16,20})(?=\s*[,}\]])/g,'$1"$2"'))
        add(body.mentioned_users??body.at_user_list??body.mention_users)
      }catch{}
    }
  }
  return ids
}

export function parseMentions(bot,event,message){
  const ids=mentioned(event)
  const text=message.find(m=>m.type==="text")
  const names=new Map()
  const self=String(bot.uin)
  const collect=(id,u)=>{
    if(!u||!/^[1-9]\d{0,19}$/.test(id)||ids.size&&!ids.has(id))return
    for(const name of [u.nickname,u.card,u.platform_remark,id]){
      if(typeof name!=="string"||!name.trim())continue
      const same=names.get(name)
      names.set(name,same===undefined||same===id?id:null)
    }
  }
  if(!ids.size&&!text?.text.includes("@"))return
  collect(self,bot)
  collect(self,bot.profiles.users.get(self))
  for(const [key,u] of bot.gml.get(event.conv_id)||[])collect(String(key),u)
  for(const key of ids)collect(key,bot.profiles.users.get(key))
  const tags=new Map()
  const tag=(id,name)=>tags.set(id,{type:"at",qq:id,name})
  const labels=[...names.keys()].sort((a,b)=>b.length-a.length)
  if(text){
    const rest=text.text
    let out="",last=0
    for(const hit of rest.matchAll(/(^|[^\w.@])@/gu)){
      const at=hit.index+hit[0].length-1
      if(at<last)continue
      const name=labels.find(n=>rest.startsWith(n,at+1)&&
        (ids.has(names.get(n))||/^(?:[\s\u200b，,。！？!?：:]|$)/u.test(rest.slice(at+1+n.length))))
      // 有且仅有一个明确 UID 时，允许本群昵称与资料名不一致。
      const alias=!name && ids.size===1 && !tags.size && at===0 && !rest.slice(1).includes("@")
        ? rest.slice(1).match(/^[^\s\u200b]{1,40}(?=[\s\u200b]|$)/u)?.[0] : ""
      const id=alias ? [...ids][0] : names.get(name)
      if(!id)continue
      tag(id,name||alias)
      out+=rest.slice(last,at)
      last=at+1+(name||alias).length
    }
    if(last)text.text=(out+rest.slice(last)).replace(/^[\s\u200b]+|[\s\u200b]+$/gu,"")
  }
  for(const key of ids)if(!tags.has(key))tag(key,bot.profiles.users.get(key)?.nickname||key)
  if(text&&!text.text)message.splice(message.indexOf(text),1)
  message.unshift(...tags.values())
  return tags.has(self)
}
