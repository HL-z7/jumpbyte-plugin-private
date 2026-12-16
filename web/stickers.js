export function stickerPanel({root,api,esc,icon,confirmBox,context,guard,note,sent}){
 let category="saved",record,hold,origin,suppress
 const tabs={saved:"面板收藏",recent:"最近表情",cloud:"抖音收藏"}
 const drawer=()=>root.querySelector("#stickerDrawer")
 const objects=new Set()
 function clear(){
   for(const url of objects)URL.revokeObjectURL(url)
   objects.clear()
 }
 function reset(){
   clear();clearTimeout(hold);record=origin=null;category="saved"
 }
 function close(){
   clear()
   const box=drawer()
   if(box){box.hidden=true;box.replaceChildren()}
   root.querySelector('[data-act="st-open"]')?.setAttribute("aria-expanded","false")
 }
 async function thumbs(box){
   const queue=[...box.querySelectorAll("[data-thumb]")]
   const {id}=context()
   async function next(){
     while(queue.length){
       const img=queue.shift()
       if(!img.isConnected)return
       try{
         const blob=await api("sticker-thumb",{id,key:img.dataset.thumb})
         if(!img.isConnected)return
         img.src=URL.createObjectURL(blob);objects.add(img.src)
       }catch{if(img.isConnected)img.alt="不可用"}
     }
   }
   await Promise.all([next(),next()])
 }
 function render(box){
   if(!box?.isConnected||!record)return
   clear()
   const local=category==="saved",cloud=category==="cloud"
   const entries=record[category]
   const action=local?"remove":"add"
   const title=local?"移出面板收藏":"加入面板收藏"
   const help=local?"长按聊天图片或表情收藏 · 仅保存在当前账号的面板":
     cloud?"手动读取抖音收藏，不会修改手机收藏":"来自本账号最近的聊天记录，点星标收藏"
   box.hidden=false
   box.innerHTML=`<div class="between"><div class="row">${Object.entries(tabs).map(([k,n])=>
      `<button data-act="st-tab" data-v="${k}" class="${category===k?"on":"ghost"}">${n}</button>`).join("")}</div>
      <button data-act="st-close" class="ghost" aria-label="关闭表情">${icon("close")}</button></div>
      <div class="between"><small>${help}</small>${cloud?`<button data-act="st-sync" class="ghost accent">${icon("refresh")}同步</button>`:local?`<button data-act="st-import" class="ghost accent">${icon("plus")}导入</button><input id="st-file" type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden>`:""}</div>
      <div class="st-grid">${entries.map(s=>`<div class="st-tile">
      <button data-act="st-send" data-v="${s.key}" title="${esc(s.name)}" aria-label="发送${esc(s.name)}">
      <img loading="lazy" referrerpolicy="no-referrer" alt="${esc(s.name)}" ${local?`data-thumb="${s.key}"`:`src="${esc(s.url)}"`}></button>
      <button class="st-edit" data-act="st-${action}" data-v="${s.key}" title="${title}" aria-label="${title}">${icon(local?"close":"star")}</button></div>`).join("")}</div>
      ${entries.length?"":`<div class="st-blank">${cloud?"还没有同步结果，点「同步」读取抖音收藏":local?"暂无收藏，试试长按聊天图片或从最近表情添加":"暂无可用表情"}</div>`}`
   root.querySelector('[data-act="st-open"]')?.setAttribute("aria-expanded","true")
   if(local)thumbs(box)
 }
 async function act(k,v){
   const box=drawer()
   const {id,peer,target,account}=context()
   if(k==="st-save"){
     if(!await confirmBox("加入面板收藏？",`保存到 ${account.name} 的表情库，其他账号不可见，不会修改抖音收藏。`,"收藏"))return
     record=await api("sticker-add",{id,peer,seq:Number(v)})
     if(box&&!box.hidden){category="saved";render(box)}
     note("已加入面板收藏")
     return
   }
   if(!box)return
   if(k==="st-import"){
     const input=box.querySelector("#st-file")
     input.onchange=()=>guard(async()=>{
       const file=input.files?.[0]
       input.value=""
       if(!file||!box.isConnected)return
       if(file.size>5*1024*1024)return note("请选择 5 MiB 以内的图片")
       if(!await confirmBox("导入面板收藏？","仅保存到当前账号，不会发送消息。","导入",file,"image"))return
       record=await api("sticker-import",{id},file)
       render(box);note("已加入面板收藏")
     })
     input.click()
     return
   }
   if(k==="st-close"||k==="st-open"&&!box.hidden)return close()
   if(k==="st-open"){
     record=await api("stickers",{id})
     if(!record.saved.length&&record.recent.length)category="recent"
   }else if(k==="st-tab")category=v
   else if(k==="st-sync"){
     note("正在读取抖音收藏…")
     record=await api("sticker-sync",{id})
     note("已同步 "+record.cloud.length+" 张表情")
   }else if(k==="st-add"){
     record=await api("sticker-add",{id,key:v})
     note("已加入面板收藏")
   }else if(k==="st-remove"){
     if(!await confirmBox("移出面板收藏？","不会删除聊天记录或抖音收藏。","移除"))return
     record=await api("sticker-remove",{id,key:v})
   }else if(k==="st-send"){
     const item=record[category].find(x=>x.key===v)
     if(!account.online||!target||target.archive||target.missing)return note("当前会话不可发送")
     const group=target.group?peer.slice(2):""
     const to=group?`群聊 ${target.name}（群号 ${group}）`:`${target.name}（UID ${peer}）`
     const ok=await confirmBox(group?"发送到群聊？":"发送表情？",`使用 ${account.name} 发给 ${to}\n${item.name} · ${item.native?"原生表情":"以图片发送"}`,"发送",null,null,
        box.querySelector(`[data-act="st-send"][data-v="${v}"] img`)?.src)
     if(!ok||!box.isConnected)return
     const out=await api("sticker-send",{id,peer,key:v,...(group?{group}:{})})
     if(!box.isConnected)return
     close();await sent(out)
     return
   }
   render(box)
 }
 const target=e=>e.target.closest(".bubble[data-sticker] :is(.thumb.image,.preview,.st)")
 function trigger(el){
   if(!el.isConnected)return
   const seq=el.closest(".bubble").dataset.sticker
   guard(()=>act("st-save",seq))
 }
 function cancel(){clearTimeout(hold);origin=null}
 root.addEventListener("pointerdown",e=>{
   cancel()
   const el=target(e)
   if(!el||e.button!==0)return
   origin={x:e.clientX,y:e.clientY}
   hold=setTimeout(()=>{
     origin=null;suppress=el;trigger(el)
     setTimeout(()=>{if(suppress===el)suppress=null},900)
   },520)
 })
 root.addEventListener("pointermove",e=>{
   if(origin&&Math.hypot(e.clientX-origin.x,e.clientY-origin.y)>10)cancel()
 })
 for(const event of ["pointerup","pointercancel","pointerleave"])root.addEventListener(event,cancel)
 root.addEventListener("contextmenu",e=>{
   const el=target(e)
   if(!el)return
   e.preventDefault();cancel()
   if(suppress!==el)trigger(el)
 })
 root.addEventListener("click",e=>{
   if(suppress&&target(e)===suppress){e.preventDefault();e.stopPropagation();suppress=null}
 },true)
 root.addEventListener("keydown",e=>{if(e.key==="Escape")close()})
 return {act,reset}
}
