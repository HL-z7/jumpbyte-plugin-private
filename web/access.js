import { permits } from "./decision.js"

const valid=/^[1-9]\d{0,19}$/
const blank=()=>({enabled:true,private:true,group:true,overrides:{}})
const label=k=>k==="p"?"私信":k==="g"?"群聊":"群成员"
const marker=p=>!p?"":p.enabled?"● ":"○ "
const pressed=on=>`aria-pressed="${on}" class="${on?"on":""}"`
const byId=id=>document.getElementById(id)
const button=(op,v,text,on=false)=>`<button data-act="acl-${op}" data-v="${v}" ${pressed(on)}>${text}</button>`

export function accessPage({api,esc,icon,confirmBox,note,change,clean,dirty}) {
 let id,data,catalog,policies,rev,selected,target,edit,kind,group,members,query,search,configured,onlyOverrides
 const saved=r=>[r,...r.rules].some(x=>policies[x.id])
 const current=()=>selected?.rules.find(x=>x.id===target)||selected
 const nameOf=r=>r.folder?"全部 · "+r.name:r.name
 const title=()=>nameOf(selected)+(target!==selected.id?" / "+current().method:"")
 const ask=async()=>!dirty()||await confirmBox("放弃未保存的限制？","切换后会恢复上次保存的设置。","放弃修改")
 function select(row,rid){
   selected=row
   target=rid||row?.id
   edit=structuredClone(policies[target]||blank())
   clean()
   kind="p";search="";onlyOverrides=false
 }
 async function load(fresh){
   const account=fresh.account.id
   if(account===id&&dirty()){data=fresh;return}
   const result=await api("access",{id:account})
   const same=id===account
   id=account;data=fresh
   ;({catalog,policies,rev}=result)
   const known=new Set(catalog.flatMap(r=>[r.id,...r.rules.map(x=>x.id)]))
   for(const [key,p] of Object.entries(policies))if(!known.has(key))
     catalog.push({id:key,name:p.label,dir:p.dir,rules:[],stale:true})
   group="";members=[];query="";configured=false
   const previous=same?catalog.find(r=>r.id===selected?.id):null
   const first=previous||catalog.find(r=>r.name==="AI-Chat"&&!r.stale)||catalog.find(saved)||catalog[0]
   select(first,previous?.rules.some(r=>r.id===target)?target:null)
 }
 function plugins(){
   const q=query.trim().toLowerCase()
   const list=catalog.filter(r=>(!configured||saved(r))&&(!q||[r.name,r.dir,r.desc,...r.rules.flatMap(x=>[x.method,x.pattern])].some(x=>x?.toLowerCase().includes(q))))
   return list.map(r=>`<button class="aclItem ${r===selected?"active":""}" data-act="acl-plugin" data-v="${r.id}"><span class="grow"><b>${esc(nameOf(r))}</b><small>${esc(r.stale?"已失效 · "+r.dir:r.folder?"整个插件包":r.dir+" · "+r.rules.length+" 条正则")}</small></span>${saved(r)?'<span class="dot" title="已配置"></span>':""}</button>`).join("")||'<p>没有匹配的插件</p>'
 }
 function html(){
   if(!data||!selected)return "<section>当前没有已加载的消息插件</section>"
   return `<div class="accessLayout">
    <section class="aclList"><div class="between"><h3>插件限制</h3><small id="aclCounter">${Object.values(policies).filter(p=>p.enabled).length} 项启用</small></div>
      <label class="search">${icon("search")}<input id="aclQuery" value="${esc(query)}" autocomplete="off" placeholder="插件、指令、正则"></label>
      <div class="filters">${button("show","all","全部",!configured)}${button("show","saved","已配置",configured)}${button("ai","","AI 聊天")}</div>
      <div id="aclPlugins">${plugins()}</div>
    </section>
    <section class="aclEditor" id="aclEditor">${editor()}</section>
   </div>`
 }
 function editor(){
   const r=selected,rule=current()
   const header=`<div class="between"><div class="grow"><small>${esc(r.dir)} · ${esc(data.account.name)}</small><h2>${esc(nameOf(r))}</h2></div>
   ${r.stale?"":`<label class="switch"><input id="aclEnabled" type="checkbox" aria-label="启用此限制" ${edit.enabled?"checked":""}><span></span></label>`}</div>`
   if(r.stale)return header+`<p>插件未加载或规则已更改。旧设置仍保留，原规则回来后可恢复。请重新选择当前规则配置。</p>${button("remove","","移除旧设置")}`
   const upper=[r.parent,target!==r.id?r.id:null].filter(k=>policies[k]?.enabled)
   const levels=r.folder?"插件包内所有消息插件":"整个插件（含消息钩子和上下文）"
   return header+`
    <label class="scope">限制范围<select id="aclTarget" aria-label="限制范围">
     <option value="${r.id}">${marker(policies[r.id])}${levels}</option>
     ${r.rules.map(x=>`<option value="${x.id}" ${x.id===target?"selected":""}>${marker(policies[x.id])}${esc(x.method+" · "+x.pattern.slice(0,64))}</option>`).join("")}
    </select></label>
    <small class="aclDesc">${rule.pattern?esc(rule.pattern):esc(r.desc||"仅影响此抖音账号收到的消息，定时任务不受影响。")}</small>
    ${upper.length?'<small class="accent">上层有限制，任一层禁止都会拦截。下方结果已计入上层。</small>':""}
    <div class="aclPresets">${button("preset","only","仅指定对象可用") }${button("preset","except","仅禁止指定对象") }${button("preset","private","只开私信")}</div>
    <div class="aclDefaults">${["private","group"].map((k,i)=>`<div><b>${i?"所有群聊":"所有私信"}</b><div class="aclChoice">${button("default",k+"-1","允许",edit[k])}${button("default",k+"-0","禁止",!edit[k])}</div></div>`).join("")}</div>
    <div id="aclExceptions">${exceptions()}</div>
    <small class="aclHelp">群成员优先于所在群。插件包、插件、正则须同时允许，原有权限仍有效。</small>
    <div class="row aclFoot"><button class="primary" data-act="acl-save">${icon("save")}保存限制</button>
    ${policies[target]?button("remove","","删除限制"):""}<small id="aclStatus">${state()}</small></div>`
 }
 function state(){
   return (dirty()?"未保存":!policies[target]?"尚未设置":edit.enabled?"已启用":"已暂停")+" · "+Object.keys(edit.overrides).length+" 条例外"
 }
 function exceptions(){
   const groups=[...data.groups]
   for(const k of Object.keys(edit.overrides)){
     if(!k.startsWith("m:"))continue
     const g="g:"+k.split(":")[1]
     if(!groups.some(x=>x.id===g))groups.push({id:g,name:"未同步的群"})
   }
   return `<div class="filters aclTabs">${["p","g","m"].map(k=>button("kind",k,label(k),k===kind)).join("")}
   ${button("only","","只看例外",onlyOverrides)}</div>
   ${kind==="m"?`<select id="aclGroup" aria-label="选择群聊"><option value="">请选择群聊</option>${groups.map(r=>`<option value="${r.id.slice(2)}" ${group===r.id.slice(2)?"selected":""}>${esc(r.name)} · ${r.id.slice(2)}</option>`).join("")}</select>`:""}
   ${edit.enabled&&!edit.private&&!edit.group?'<div class="aclNotice">仅允许下方指定的对象。私信与群聊分开设置。</div>':""}
   <label class="search">${icon("search")}<input id="aclSearch" value="${esc(search)}" autocomplete="off" placeholder="搜索名称，或直接输入${kind==="g"?"群号":"UID"} 添加"></label>
   <div id="aclRows">${rows()}</div>`
 }
 function rows(){
   if(kind==="m"&&!group)return "<p>选择群聊后，可单独允许或禁止成员。</p>"
   const prefix=kind+":"+(kind==="m"?group+":":"")
   const all=new Map()
   const q=search.trim().toLowerCase()
   for(const r of kind==="p"?data.peers:kind==="g"?data.groups:members){
     const key=kind==="g"?r.id.slice(2):r.id
     all.set(key,{name:r.note||r.name,other:r.name})
   }
   for(const k in edit.overrides)if(k.startsWith(prefix)&&!all.has(k.slice(prefix.length)))all.set(k.slice(prefix.length),{name:"未同步"})
   if(valid.test(q)&&!all.has(q))all.set(q,{name:"手动指定"})
   const results=[]
   for(const [key,u] of all){
     const k=prefix+key,value=edit.overrides[k]
     if(onlyOverrides&&value===undefined)continue
     if(q&&![key,u.name,u.other].some(x=>x?.toLowerCase().includes(q)))continue
     const gid=kind==="m"?group:kind==="g"?key:""
     const sender=kind==="g"?"":key
     const allow=[selected.parent,selected.id,target].every(x=>permits(x===target?edit:policies[x],gid,sender))
     results.push(`<div class="aclPerson">
       <div class="grow"><b>${esc(u.name)}</b><small>${key}</small></div>
       <small class="${allow?"pass":"accent"}">${allow?"可用":"禁止"}</small>
       <div class="aclChoice">${button("set",k+"/auto","默认",value===undefined)}${button("set",k+"/yes","允许",value===true)}${button("set",k+"/no","禁止",value===false)}</div>
     </div>`)
   }
   return results.join("")||"<p>没有匹配对象，可退出「只看例外」后直接输入数字 ID。</p>"
 }

 function refresh(){
   byId("aclCounter").textContent=Object.values(policies).filter(p=>p.enabled).length+" 项启用"
   const pos=byId("aclPlugins").scrollTop
   byId("aclPlugins").innerHTML=plugins()
   byId("aclPlugins").scrollTop=pos
   byId("aclEditor").innerHTML=editor()
 }
 function redrawRows(){
   const box=byId("aclRows"),pos=box.scrollTop
   box.innerHTML=rows()
   box.scrollTop=pos
   byId("aclStatus").textContent=state()
 }
 function input(t){
   if(t.id==="aclQuery"){query=t.value;byId("aclPlugins").innerHTML=plugins()}
   if(t.id==="aclSearch"){search=t.value;redrawRows();byId("aclRows").scrollTop=0}
 }
 async function act(op,v){
   if(op==="show"){configured=v==="saved";query="";byId("aclQuery").value="";refresh()
     document.querySelectorAll('[data-act="acl-show"]').forEach(b=>{
       b.classList.toggle("on",b.dataset.v===v)
       b.setAttribute("aria-pressed",String(b.dataset.v===v))
     })
   }else if(op==="plugin"||op==="ai"||op==="target"){
     const row=op==="ai"?catalog.find(r=>r.name==="AI-Chat"&&!r.stale):op==="target"?selected:catalog.find(r=>r.id===v)
     if(!row)return note("未找到 AI-Chat，请搜索实际安装的聊天插件")
     if(!await ask()){if(op==="target")byId("aclTarget").value=target;return}
     select(row,op==="target"?v:null)
     refresh()
     byId("aclEditor").scrollIntoView({block:"start"})
   }else if(op==="kind"||op==="only"||op==="group"){
     if(op==="kind")kind=v
     if(op==="only")onlyOverrides=!onlyOverrides
     if(op==="group"){
       const available=data.groups.find(x=>x.id==="g:"+v)
       let result={members:[]}
       if(available && !available.archive){
         try{result=await api("access-members",{id,group:v})}
         catch{note("成员列表暂不可用，可输入 UID 设置")}
       }
       group=v;members=result.members
     }
     search=""
     byId("aclExceptions").innerHTML=exceptions()
   }else if(op==="preset"){
     if(Object.keys(edit.overrides).length&&!await confirmBox("替换当前例外？","套用方案会清空此范围的例外，保存后生效。","套用"))return
     edit={...blank(),private:v!=="only",group:v==="except"}
     change();refresh()
     byId("aclSearch").focus({preventScroll:true})
   }else if(op==="default"){
     const [key,n]=v.split("-")
     edit[key]=n==="1"
     change();refresh()
   }else if(op==="set"){
     const [key,action]=v.split("/")
     if(action==="auto")delete edit.overrides[key]
     else edit.overrides[key]=action==="yes"
     change();redrawRows()
   }else if(op==="enable"){
     edit.enabled=v
     change();refresh()
   }else if(op==="save"||op==="remove"){
     const remove=op==="remove"
     const summary=remove?"删除后，此范围只受其他限制和框架权限控制。":!edit.enabled?"暂停此项限制，保留例外设置。":
      `私信默认${edit.private?"允许":"禁止"}，群聊默认${edit.group?"允许":"禁止"}，共 ${Object.keys(edit.overrides).length} 条例外。`
     if(!await confirmBox(remove?"删除限制？":"确认保存限制",`${data.account.name}（${id}）\n${title()}\n${summary}`,remove?"删除":"保存"))return
     const result=await api("access-save",{id,target,rev,remove,policy:edit})
     ;({policies,rev}=result)
     const stale=selected.stale
     if(stale)catalog=catalog.filter(r=>r!==selected)
     select(stale?catalog[0]:selected,stale?null:target)
     if(selected)refresh()
     else byId("aclEditor").textContent="旧设置已移除"
     note(remove?"限制已删除":"已保存，下条消息生效")
   }
 }
 return {load,html,input,act}
}
