import { stickerPanel } from "./stickers.js"
import { accessPage } from "./access.js"
const root = document.querySelector("#root")
const dialog = document.querySelector("#dialog")
const toast = document.querySelector("#toast")
const paths = {
 image:"M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5zm0 11 4.5-4.5a1.5 1.5 0 0 1 2.1 0L15 16l2.5-2.5a1.5 1.5 0 0 1 2.1 0L20 14 M8.5 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z",
 video:"M3 6.5A2.5 2.5 0 0 1 5.5 4h8A2.5 2.5 0 0 1 16 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-8A2.5 2.5 0 0 1 3 17.5v-11z M16 10l4.2-2.6a1 1 0 0 1 1.5.85v7.5a1 1 0 0 1-1.5.85L16 14",
 record:"M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z M5 11v1a7 7 0 0 0 14 0v-1 M12 19v3m-3 0h6",
 play:"M7.5 4.8a1 1 0 0 1 1.5-.86l11 6.7a1 1 0 0 1 0 1.72l-11 6.7a1 1 0 0 1-1.5-.86V4.8z",
 qr:"M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h3v3h-3z M20 14v3h-3 M14 20h6 M20 17v3",
 home:"M4 10.5 12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5h-4.2v-5.3a1.3 1.3 0 0 0-1.3-1.3h-2a1.3 1.3 0 0 0-1.3 1.3v5.3H5.5A1.5 1.5 0 0 1 4 19v-8.5z",
 user:"M12 12a4.2 4.2 0 1 0 0-8.4 4.2 4.2 0 0 0 0 8.4z M4.5 20.2a7.5 6.2 0 0 1 15 0",
 chat:"M12 3.5c5.2 0 9.5 3.7 9.5 8.3 0 4.6-4.3 8.3-9.5 8.3-1.4 0-2.8-.3-4-.8L3.5 20.8l1.3-4C3.3 15.4 2.5 13.7 2.5 11.8c0-4.6 4.3-8.3 9.5-8.3z M8.5 11.8h.01M12 11.8h.01M15.5 11.8h.01",
 fire:"M12.3 2.2c.7 6.3-7.3 6.8-6.4 13.4a6.7 6.7 0 0 0 13.2-1.8c0-2.5-1.2-4.7-2.9-6.2.3 2.1-.9 3.2-2 3.2 1.7-3.6-.6-7.1-1.9-8.6z M12.2 13.8c.2 1.8-2.5 2.1-1.7 4.7a2.4 2.4 0 0 0 4.6-.8c0-1.2-.9-2.8-2.9-3.9z",
 log:"M12 3.5a8.5 8.5 0 1 1-6.2 2.7 M3.5 3.5v3.8h3.8 M12 7.5v4.8l3.2 2",
 refresh:"M20 5v4.8h-4.8 M4 19v-4.8h4.8 M19.6 9.8A8 8 0 0 0 5.3 7.2 M4.4 14.2a8 8 0 0 0 14.3 2.6",
 logout:"M10 3.5H5.5A1.5 1.5 0 0 0 4 5v14a1.5 1.5 0 0 0 1.5 1.5H10 M15.5 7.5 20 12l-4.5 4.5 M20 12H9.5",
 search:"M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14zm5.2-1.8L20.5 20.5",
 up:"M12 19.5v-15m-6.5 6.5L12 4.5l6.5 6.5",
 send:"M21 3.5 10.5 14 M21 3.5l-6.4 17.2-3.9-6.9-6.9-3.9L21 3.5z",
 back:"M15 5l-7 7 7 7", next:"M9 5l7 7-7 7",
 file:"M3.5 18.5v-13A1.5 1.5 0 0 1 5 4h4.6l2.4 2.5H19A1.5 1.5 0 0 1 20.5 8v10.5A1.5 1.5 0 0 1 19 20H5a1.5 1.5 0 0 1-1.5-1.5z",
 clock:"M12 20.5a8.5 8.5 0 1 1 0-17 8.5 8.5 0 0 1 0 17zM12 7.5v4.8l3.5 2",
 check:"M4.5 12.2l4.8 4.8L19.5 6.8", plus:"M5 12h14M12 5v14",
 save:"M5 4h11.5L20 7.5V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z M8 4v4.5h7.5V4 M8 20v-6.5h8V20",
 face:"M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zm-3.5-10.5v.8m7-.8v.8M8.3 14.6a4.8 4.8 0 0 0 7.4 0",
 star:"M12 2.5l2.8 6 6.5.9-4.7 4.6 1.1 6.5L12 17.4l-5.7 3.1 1.1-6.5-4.7-4.6 6.5-.9L12 2.5z",
 close:"M6.5 6.5l11 11M17.5 6.5l-11 11",
 shield:"M12 2.5l7.5 2.8v5.6c0 6.2-7.5 10.3-7.5 10.3S4.5 17.1 4.5 10.9V5.3L12 2.5z M8.5 12l2.5 2.5 4.8-5.2",
 trash:"M4 7h16M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7m-9 0 1 12.5A1.5 1.5 0 0 0 8.5 21h7a1.5 1.5 0 0 0 1.5-1.5L18 7M10 11v6M14 11v6",
}
const icon = name => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name]}"/></svg>`
const esc = s => String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))
const date = (v,full=false) => v ? new Date(v).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false,
  ...(full ? {month:"2-digit",day:"2-digit"}:{}),hour:"2-digit",minute:"2-digit"}) : "—"
const btn = (action,label,symbol,cls="",extra="") => `<button class="${cls}" data-act="${action}" ${extra}>${icon(symbol)}${label}</button>`
const avatar = (u,cls="") => `<span class="avatar ${cls}">${esc(Array.from(u.name||"?")[0])}${u.avatar?`<img loading="lazy" src="${esc(u.avatar)}" alt="">`:""}</span>`
const dyNote = `<svg class="dy-logo" viewBox="0 0 48 48" aria-hidden="true"><path fill="#25F4EE" d="M33.2 14.2a6.4 6.4 0 0 1-6-5.9h-4.9v19.4a3.8 3.8 0 1 1-3.8-3.8c.5 0 1 .1 1.5.3v-5a8.8 8.8 0 1 0 7.2 8.7v-9.7a11.3 11.3 0 0 0 6.5 2.1v-5.9l-.5-.2Z"/><path fill="#FE2C55" d="M35.1 15.9a6.4 6.4 0 0 1-6-5.9h-4.9v19.4a3.8 3.8 0 1 1-3.8-3.8c.5 0 1 .1 1.5.3v-5a8.8 8.8 0 1 0 7.2 8.7v-9.7a11.3 11.3 0 0 0 6.5 2.1v-5.9l-.5-.2Z"/><path fill="#FFFFFF" d="M34.6 15.7a6.4 6.4 0 0 1-5.5-5.7h-4.9v19.4a3.8 3.8 0 0 1-6.4 2.8 3.8 3.8 0 0 1 2.8-6.5c.5 0 1 .1 1.5.3v-3.3a8.8 8.8 0 0 0-7 14.2 8.8 8.8 0 0 0 14-7v-9.7a11.3 11.3 0 0 0 6.5 2.1v-6.1a6.2 6.2 0 0 1-1-.5Z"/></svg>`
const flame = `<svg class="flame" viewBox="0 0 40 44" aria-hidden="true"><path fill="#FE2C55" d="M21 1C22 14 4 15 4 29a16 15 0 0 0 32-2c0-6-3-11-6-14 0 4-2 6-4 6C30 8 23 3 21 1Z"/><path fill="#FF8A2B" d="M17 20c1 6-6 7-6 14a10 9 0 0 0 20-2c-1-3-2-6-4-7 1 4-2 5-3 5 1-5-3-8-7-10Z"/><path fill="#FACE15" d="M20 31c0 4-5 4-4 8 1 6 11 3 9-2-1-3-3-5-5-6Z"/></svg>`
const brand = `<div class="brand"><i>${dyNote}</i><div><span class="brand-title">抖音</span></div></div>`
const pages = {home:"主页总览",chat:"私信会话",user:"抖音账号",fire:"自动续火",shield:"插件限制",log:"执行记录"}
let slots=[], manager=false, senders=null, emojiShare=null
let token = sessionStorage.getItem("jp") || "", page="home", id="", accounts=[], data, peer="", draft, query="", filter="all", dirty=false, serial=0, pending=false, timer
const access=accessPage({api,esc,icon,confirmBox,note,change,clean:()=>{dirty=false},dirty:()=>dirty})
const stickers=stickerPanel({root,api,esc,icon,confirmBox,note,guard,
 context:()=>({id,peer,target:who(peer),account:cur()}),
 sent:async out=>{data=out;updateList();await thread(true)}
})
const cur = () => data?.account || accounts.find(x=>x.id===id)
const who = key => (key.startsWith("g:")?data?.groups:data?.peers)?.find(p=>p.id===key)
function note(text) {
  toast.textContent=text
  toast.hidden=false
  clearTimeout(timer)
  timer=setTimeout(()=>toast.hidden=true,3400)
}
async function api(op, body={}, file) {
  const headers={"Content-Type":file?"application/x-jumpbyte-media":"application/json"}
  if(token) headers.Authorization="Bearer "+token
  const r=await fetch("./api/"+op+(file?"?"+new URLSearchParams(body):""),{
    method:"POST",headers,body:file||JSON.stringify(body),cache:"no-store"
  })
  if(r.status===401) login()
  if((op==="media"||op==="sticker-thumb")&&r.ok)return r.blob()
  const out=await r.json().catch(()=>({error:"请求失败，请检查网络或文件大小"}))
  if(!r.ok||out.error) throw Error(out.error||"操作失败")
  return out
}
function login() {
  token=""
  knownBadges.clear()
  sessionStorage.removeItem("jp")
  serial++
  page="home";data=null;accounts=[];manager=false;senders=null;emojiShare=null;slots=[];id="";peer="";draft=null;dirty=false
  releaseMedia()
  dialog.close()
  root.innerHTML=`<div class="login"><header class="dy-guest-top">${brand}<span class="pill">未登录</span></header><section class="dy-login-modal"><div class="dy-login-head">${dyNote}<div><h1>登录后畅享完整服务</h1><small>✓ 网页私信收发　✓ 自动续火花</small></div></div><div class="dy-login-tabs"><span class="on">单次口令登录</span></div><p>请使用主人账号私聊机器人发送 <b>#jp面板</b>，打开返回的单次授权链接，或将链接粘贴至下方。</p><form id="entry"><div class="dy-input-wrap"><input autocomplete="off" type="password" required placeholder="粘贴 #jp面板 返回的单次链接"></div><button class="primary">登录</button></form><small class="dy-login-foot">单次链接仅限使用一次 · 私聊发送 <b>#jp面板下线</b> 可随时注销</small></section></div>`
  document.querySelector("#entry").onsubmit=e=>{e.preventDefault();start(e.target.querySelector("input").value.trim().split("#").at(-1))}
}
async function start(ticket) {
  try {
    if(ticket){
      token=(await api("login",{ticket})).token
      sessionStorage.setItem("jp",token)
    }
    if(!token) return login()
    await load()
  } catch(e){login();note(e.message)}
}
async function load(op="detail") {
  const n=++serial
  const result=await api("accounts")
  if(n!==serial)return
  accounts=result.accounts;emojiShare=result.emojiShare;senders=result.senders; slots=result.slots||[];manager=!!result.manager
  if(!accounts.find(a=>a.id===id)){
    // 账号被其他窗口暂停时，不把它的未保存草稿带到下一个账号。
    if(dirty)note("原账号已断开，保留上次保存的设置")
    dirty=false;peer="";data=null;draft=null;query="";filter="all"
    id=accounts[0]?.id||""
  }
  if(!id){ data=null;render();return }
  if(!data) root.innerHTML=`<div class="login"><section class="dy-loading">${dyNote}<h3>正在同步抖音账号与好友…</h3><small>请稍候，正在拉取最新会话数据</small></section></div>`
  const fresh=await api(op,{id})
  if(n!==serial)return
  if(page==="shield"){
    try{await access.load(fresh)}
    catch(e){page="home";note(e.message)}
    if(n!==serial)return
  }
  adopt(fresh)
}
function adopt(fresh) {
  if(fresh.account.id!==id)return
  data=fresh
  accounts=accounts.map(a=>a.id===id?data.account:a)
  if(!dirty) draft={...data.plan,ids:data.plan.targets.map(t=>t.uid),
    ...(senders?{push:{enabled:false,onlyIssues:false,bot:"",user:"",...data.plan.push}}:{})}
  if(!who(peer)||(who(peer)?.missing&&!who(peer)?.archive))peer=""
  render()
}
function badge(a) {return `<span class="pill ${a.online?"ok":""}"><i></i>${a.online?"在线":"离线"}</span>`}
const title = p => esc(p.note||p.name)
const mediaObjects=new Set()
let observer
function releaseMedia(){
 stickers.reset()
 observer?.disconnect()
 for(const link of mediaObjects)URL.revokeObjectURL(link)
 mediaObjects.clear()
}
function render(){
  releaseMedia()
  const a=cur()
  const nav=Object.entries(pages).map(([k,v])=>`${k==="fire"?'<i class="nav-sep" aria-hidden="true"></i>':""}<button data-act="nav" data-v="${k}" class="${page===k?"active":""}">${icon(k)}<span>${v}</span></button>`).join("")
  const tabs=accounts.map(u=>`<button class="tab ${u.id===id?"on":""} ${u.online?"online":""}" data-act="acct" data-v="${u.id}">${avatar(u)}<span>${esc(u.name)}</span></button>`).join("")
  root.innerHTML=`<div class="shell">
   <aside>${brand}<nav>${nav}</nav><footer><span>抖音控制台</span>${btn("logout","","logout","ghost",'title="退出登录" aria-label="退出登录"')}</footer></aside>
   <div class="main">
    <header>
     <div class="dy-top-bar">
      <button type="button" class="dy-searchbar" data-act="top-search" title="搜索联系人、私信或插件">
       ${icon("search")}
       <span class="dy-search-ph">${a?`搜索 ${esc(a.name)} 的联系人、私信或群聊`:"搜索你感兴趣的内容"}</span>
       <b class="dy-search-btn">搜索</b>
      </button>
     </div>
     <div class="dy-top-actions">
      ${a?badge(a):""}
      ${a?`<button class="dy-act" data-act="sync" title="同步好友">${icon("refresh")}<span>同步</span></button>
      <button class="dy-act ${page==="chat"?"on":""}" data-act="nav" data-v="chat" title="私信会话">${icon("chat")}<span>私信</span></button>
      <button class="dy-act ${page==="fire"?"on":""}" data-act="nav" data-v="fire" title="自动续火">${icon("fire")}<span>续火</span></button>
      <button class="dy-me" data-act="nav" data-v="user" title="${esc(a.name)} · 账号管理">${avatar(a)}</button>`:""}
      <button class="dy-act" data-act="logout" title="退出登录" aria-label="退出登录">${icon("logout")}<span>退出</span></button>
     </div>
    </header>
    ${a&&accounts.length?`<div class="tabs">${tabs}</div>`:""}
    <div class="body ${page}">${!a&&page==="user"?users():!a?`<div class="dy-empty-wrap">${empty("尚未接入抖音账号","请私聊发送 #jp登录 完成扫码，再刷新页面。")}${btn("sync","刷新状态","refresh","primary")}</div>`:views[page](a)}</div>
   </div></div>`
  if(page==="chat"&&peer&&a){thread();refreshFlame()}
}
function empty(head,text) { return `<div class="empty">${icon("chat")}<h3>${head}</h3><small>${text}</small></div>` }
function summary(a) {
  const dmCount=data.peers.filter(p=>p.dm).length
  const mutualCount=a.mutual?.includes("互关")&&!a.mutual.includes("不可用")?data.peers.filter(p=>p.friend).length:"—"
  const stats=[["chat","私信联系人",dmCount],["user","互关好友",mutualCount],["fire","续火名单",a.total],["check","今日已发",a.sent]]
  return `<section class="hero dy-profile">
   <div class="dy-profile-main">
    ${avatar(a,"big")}
    <div class="dy-profile-info">
     <div class="row dy-name-row"><h2>${esc(a.name)}</h2>${badge(a)}</div>
     <div class="dy-counts">
      <span>私信 <strong>${dmCount}</strong></span><i></i>
      <span>互关 <strong>${mutualCount}</strong></span><i></i>
      <span>续火 <strong>${a.total}</strong></span><i></i>
      <span>今日已发 <strong>${a.sent}</strong></span>
     </div>
     <div class="dy-bio-meta">
      <span>抖音号 UID：${esc(id)}</span>
      <span>${a.enabled?"每天 "+esc(a.time)+" 自动续火 · 北京时间":"自动续火未开启"}</span>
      <span>火花表情：${esc(emojiLabel(a))}</span>
     </div>
    </div>
   </div>
   <div class="dy-profile-btns">
    ${btn("nav","管理续火","fire","primary",'data-v="fire"')}
    ${btn("nav","发私信","chat","dy-sec",'data-v="chat"')}
   </div>
  </section>
  <div class="dy-subtabs">
   <button class="on" data-act="nav" data-v="home">作品与概览</button>
   <button data-act="nav" data-v="chat">私信 <span>${dmCount}</span></button>
   <button data-act="nav" data-v="fire">续火花 <span>${a.total}</span></button>
   <button data-act="nav" data-v="log">记录 <span>${data.log.length}</span></button>
  </div>
  <div class="stats">${stats.map(([k,label,n])=>`<section>${icon(k)}<span>${label}</span><strong>${n}</strong></section>`).join("")}</div>
  <div class="duo"><section><div class="between"><h3>最近执行</h3>${btn("nav","全部记录","next","ghost",'data-v="log"')}</div>${records(4)}</section>
  <section><h3>账号状态与网页授权</h3>${health(a)}${webState(a)}</section></div>`
}
function emojiLabel(a) {
  const source={own:"本号专属",shared:"全账号共享",expired:"已过期",missing:"未设置"}[a.emojiSource] || "未设置"
  return source+(a.expiry ? " · "+new Date(a.expiry).toLocaleDateString("zh-CN",{timeZone:"Asia/Shanghai"})+" 到期" : "")
}
function health(a) {
  return `<dl><dt>网关连接</dt><dd>${badge(a)}</dd><dt>上次同步</dt><dd>${date(a.synced,true)}</dd>
  <dt>好友来源</dt><dd>${esc(a.source||"网关")} · ${esc(a.mutual||"等待同步")}</dd><dt>续火花表情</dt><dd>${emojiLabel(a)}</dd>
  <dt>今日进度</dt><dd>${a.sent} / ${a.total}</dd></dl><progress max="${a.total||1}" value="${a.sent}"></progress>`
}
function webState(a) {
 const w=a.web||{}
 if(!w.enabled)return `<div class="webstate"><b>网关模式 · 无浏览器</b><small>${a.mutual==="网页端未登录"?"当前网关未获互关列表授权，私信联系人仍可使用。":"使用现有网关登录同步好友，不启动 Chromium。"}</small></div>`
 const detail=w.error|| (w.linked ? `核对 ${w.scanned} 个关注 · 互关 ${w.count} 人 · ${date(w.at,true)}` : "扫码后按 UID 同步互关名单")
 return `<div class="webstate"><div class="between"><b>抖音网页版</b><span class="pill ${w.error?"warn":w.linked?"ok":""}">${w.active?"处理中":w.error?"需要检查":w.linked?"已绑定":"待扫码"}</span></div>
 <small>${esc(detail)}</small><div class="row">
 ${btn("web",w.linked?"重新扫码":"扫码登录","qr","primary",`data-v="${a.id}" ${a.online?"":"disabled"}`)}
 ${w.linked?btn("unlink","解除绑定","logout","ghost",`data-v="${a.id}"`):""}</div></div>`
}
async function webLogin(account){
 const a=accounts.find(item=>item.id===account)
 if(!a?.online)throw Error("请先确认网关已上线")
 const payload={id:account}
 await api("web-start",payload)
 dialog.classList.add("browser")
 dialog.innerHTML=`<div class="between dy-modal-head"><div class="row">${dyNote}<div><h2>抖音网页版扫码登录</h2><small>${esc(a.name)} · UID ${a.id}</small></div></div><button id="finish" class="ghost">取消</button></div>
 <p>请使用此 UID 对应的 <b>抖音 App</b> 扫码并确认。若出现验证码请在下方画面直接点击操作；如未显示二维码，请点击画面右上角「登录」。</p>
 <div class="webbar">${icon("shield")} https://www.douyin.com <b id="phase">正在打开官网…</b></div>
 <div class="webview"><img hidden draggable="false" alt="抖音官方登录页"></div>
 <div class="between"><small>独立沙箱浏览器 · 仅用于同步互关好友，不修改续火计划</small><button id="zoom">放大</button></div>`
 dialog.showModal()
 const img=dialog.querySelector("img"), wrap=img.parentElement
 const phase=dialog.querySelector("#phase"),button=dialog.querySelector("#finish")
 const zoom=dialog.querySelector("#zoom")
 zoom.onclick=()=>{
   zoom.textContent=wrap.classList.toggle("zoom")?"缩小":"放大"
   wrap.scrollLeft=(wrap.scrollWidth-wrap.clientWidth)/2
   wrap.scrollTop=(wrap.scrollHeight-wrap.clientHeight)/2
 }
 let done=false, closed=false, held=false, moves=Promise.resolve(), last=0
 const end=new Promise(resolve=>{
   dialog.onclose=()=>{closed=true;resolve()}
   button.onclick=()=>dialog.close()
 })
 function input(e,event){
   const r=img.getBoundingClientRect()
   const normal=v=>Math.max(0,Math.min(1,v))
   const pointer={...payload,event,x:normal((e.clientX-r.left)/r.width),y:normal((e.clientY-r.top)/r.height)}
   moves=moves.then(()=>closed?null:api("web-pointer",pointer)).catch(()=>{})
 }
 img.onpointerdown=e=>{
   if(held||!e.isPrimary)return
   img.setPointerCapture(e.pointerId);held=true;input(e,"down")
 }
 img.onpointermove=e=>{
   if(held&&e.isPrimary&&Date.now()-last>=45){last=Date.now();input(e,"move")}
 }
 img.onpointercancel=img.onpointerup=e=>{
   if(held&&e.isPrimary){held=false;input(e,"up")}
 }
 async function poll(){
   if(closed)return
   try{
     const state=await api("web-view",payload)
     if(closed)return
     const p=state.progress
     phase.textContent=state.error||state.phase+(p?` · 第 ${p.page} 页 · ${p.count} 位互关`:"")
     if(state.image){
       img.src=state.image;img.hidden=false
     }else if(state.phase!=="等待扫码")img.hidden=true
     if(["已完成","未完成"].includes(state.phase)){
       done=state.phase==="已完成"
       button.textContent="关闭"
       wrap.hidden=zoom.hidden=true
       if(done)setTimeout(()=>{if(!closed)dialog.close()},900)
       return
     }
   }catch(e){if(!closed)phase.textContent=e.message}
   if(!closed)setTimeout(poll,held?240:900)
 }
 poll()
 await end
 dialog.classList.remove("browser")
 img.removeAttribute("src")
 await api("web-cancel",payload).catch(()=>{})
 if(token)await load()
 if(done)note("互关好友已同步，续火名单未变更")
}
async function encryptSms(pem,code){
 if(window.crypto?.subtle){
   const der=Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\s/g,"")),c=>c.charCodeAt(0))
   const key=await crypto.subtle.importKey("spki",der,{name:"RSA-OAEP",hash:"SHA-256"},false,["encrypt"])
   const out=await crypto.subtle.encrypt({name:"RSA-OAEP"},key,new TextEncoder().encode(code))
   return btoa(String.fromCharCode(...new Uint8Array(out)))
 }
 // HTTP 直连通常没有 SubtleCrypto。仅在短信阶段加载本站的 Forge，不允许明文降级。
 await import("./forge.min.js")
 const {pki,md,util}=window.forge
 const seed=String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))
 return util.encode64(pki.publicKeyFromPem(pem).encrypt(code,"RSA-OAEP",{md:md.sha256.create(),seed}))
}
async function gatewayLogin(target){
 const {ticket}=await api("gateway-begin",target?{id:target}:{})
 dialog.classList.add("gatewayLogin")
 dialog.innerHTML=`<div class="between dy-modal-head"><div class="row">${dyNote}<div><h2>${target?"重新扫码登录":"登录抖音"}</h2><small>${target?"验证 UID "+esc(target):"扫码接入新的抖音账号"}</small></div></div><button type="button" class="ghost dy-close-x" aria-label="关闭">${icon("close")}</button></div>
 <div class="dy-login-tabs"><span class="on">扫码登录</span><span class="pill ok" style="margin-left:auto;align-self:center"><i></i>官方网关</span></div>
 <p>${target?"仅限 UID "+esc(target):"打开手机"} <b class="accent">抖音 App</b>，点击「我 - 右上角菜单 - 扫一扫」扫码确认。请勿扫描已在线的主号。</p>
 <div class="scan"><img hidden alt="抖音网关登录二维码"><span>正在获取登录二维码…</span></div>
 <div class="between"><b id="loginPhase">正在连接抖音…</b><small id="loginTTL"></small></div>
 <div class="sms" hidden>
   <label for="smsCode">短信安全验证</label>
   <div class="row"><input id="smsCode" type="password" inputmode="numeric" autocomplete="one-time-code" maxlength="8" placeholder="输入 4–8 位短信验证码">
   <button class="primary">验证登录</button></div>
   <small role="status"></small>
 </div>
 <p class="tip">登录成功后自动同步互关关系，不会改动现有续火计划。</p>
 <button class="cancel">取消登录</button>`
 const img=dialog.querySelector("img"),placeholder=dialog.querySelector(".scan span")
 const phase=dialog.querySelector("#loginPhase"),ttl=dialog.querySelector("#loginTTL")
 const tip=dialog.querySelector(".tip"),cancel=dialog.querySelector(".cancel")
 const sms=dialog.querySelector(".sms"),code=sms.querySelector("input"),submit=sms.querySelector("button")
 const status=sms.querySelector("small"),intro=tip.textContent
 let closed=false,done="",timer,submitting=false
 submit.onclick=async()=>{
   if(submitting||closed||sms.hidden)return
   if(!/^\d{4,8}$/.test(code.value)){status.textContent="请输入 4 至 8 位数字";code.focus();return}
   submitting=submit.disabled=code.disabled=true
   status.textContent="正在提交…"
   try{
     const {pem}=await api("gateway-key",{ticket})
     if(closed||sms.hidden)return
     const payload=await encryptSms(pem,code.value)
     code.value=""
     if(closed||sms.hidden)return
     await api("gateway-sms",{ticket,payload})
     sms.hidden=true
     phase.textContent="正在验证"
   }catch{
     status.textContent="未确认提交，请检查登录状态，或使用主人私聊指令"
   }finally{
     code.value=""
     submitting=submit.disabled=code.disabled=false
   }
 }
 code.onkeydown=e=>{if(e.key==="Enter"&&!e.isComposing){e.preventDefault();submit.click()}}
 const end=new Promise(resolve=>{dialog.onclose=()=>{closed=true;clearTimeout(timer);resolve()}})
 cancel.onclick=()=>dialog.close()
 dialog.querySelector(".dy-close-x").onclick=()=>dialog.close()
 dialog.showModal()
 async function poll(){
   try{
     const state=await api("gateway-view",{ticket})
     if(closed)return
     phase.textContent=state.error||state.phase
     ttl.textContent=state.expires?Math.max(0,Math.ceil((state.expires-Date.now())/1000))+" 秒":""
     img.hidden=!state.image
     placeholder.hidden=!!state.image
     if(state.image&&img.src!==state.image)img.src=state.image
     if(!state.image){
       img.removeAttribute("src")
       placeholder.textContent=state.sms?"请查看手机短信":state.phase
     }
     dialog.querySelector(".scan").hidden=!!state.sms
     if(state.sms&&sms.hidden&&!submitting){
       sms.hidden=false
       status.textContent=""
       tip.textContent=(window.isSecureContext?"":"HTTP 页面可能被篡改，请只在可信网络操作。")+"验证码仅用于本次网关登录，也可在原主人私聊使用 #jp副号验证码。"
       code.focus()
     }else if(!state.sms){
       sms.hidden=true
       code.value=""
       tip.textContent=intro
     }
     if(state.id){done=state.id;dialog.close();return}
     if(state.error){cancel.textContent="关闭";return}
   }catch(e){if(!closed)phase.textContent=e.message}
   if(!closed)timer=setTimeout(poll,1400)
 }
 poll()
 await end
 code.value=""
 dialog.replaceChildren()
 img.removeAttribute("src")
 dialog.classList.remove("gatewayLogin")
 if(!done)await api("gateway-cancel",{ticket}).catch(()=>{})
 if(!token)return
 if(done){id=done;data=null;peer="";note("副号已接入，正在同步联系人")}
 await load()
}
function users(){
 const waiting=slots.filter(s=>!accounts.some(a=>a.id===s.id))
 return `<div class="between accountbar"><h2>抖音账号 · ${accounts.length}</h2>${manager?btn("add","添加账号","plus","primary"):""}</div>
 <p>${manager?"新增账号使用独立网关扫码，互不影响。仅网关授权允许时可同步完整互关。":"当前链接仅管理本账号。添加副号请从 QQ 等其他平台的主人私聊打开 #jp面板。"}</p>
 <div class="grid">${accounts.map(a=>{
   const slot=slots.find(s=>s.id===a.id)
   return `<section><div class="row">${avatar(a,"big")}<div class="grow"><h3>${esc(a.name)}</h3><small>UID · ${a.id}</small></div><span class="pill">${slot?"托管副号":"已接入"}</span></div>
   ${health(a)}${webState(a)}<div class="row controls">${btn("open","聊天会话","chat","",`data-v="${a.id}"`)}${btn("task","续火设置","fire","primary",`data-v="${a.id}"`)}${slot?btn("pause","暂停","logout","ghost",`data-v="${a.id}"`)+btn("remove","删除账号","trash","ghost accent",`data-v="${a.id}"`):""}</div></section>`
 }).join("")}
 ${waiting.map(s=>`<section><h3>托管副号</h3><small>UID · ${s.id}</small><p>${esc(s.phase)}</p><div class="webstate"><b>原 UID 设置已保留</b><small>续火${s.scheduled?"已开启":"已关闭"} · 名单 ${s.saved||0} 人。启动或扫码登录同一账号后恢复。</small></div>
 <div class="row controls">${s.enabled?btn("pause","暂停","logout","",`data-v="${s.id}"`)+btn("remove","删除账号","trash","ghost accent",`data-v="${s.id}"`):btn("start","启动","play","primary",`data-v="${s.id}"`)+btn("relogin","重新扫码","qr","",`data-v="${s.id}"`)+btn("remove","删除账号","trash","ghost accent",`data-v="${s.id}"`)}</div></section>`).join("")}</div>`
}
function records(max=200){
  return data.log.length?`<div class="records">${data.log.slice(0,max).map(r=>`<div class="row"><div class="grow"><b>${title(who(r.uid)||{name:r.uid})}</b><small>UID ${r.uid}</small></div><small>${date(r.at,true)}</small><span class="pill ${r.status==="已发送"?"ok":"warn"}">${esc(r.status)}</span></div>`).join("")}</div>`:empty("还没有执行记录","自动任务运行后，可在这里查看每个 UID 的发送结果")
}
function hasFlame(p){
  const f=p?.flame
  return !!f&&Number.isSafeInteger(f.days)&&f.days>=0&&f.until>Date.now()/1000
}
function filtered(){
  const list=(filter==="groups"?data.groups:data.peers).filter(p=>(page!=="chat"||!p.missing||p.archive)&&
    (filter==="all"||filter==="groups"||filter==="chosen"&&draft.ids.includes(p.id)||filter==="mutual"&&p.friend||filter==="dm"&&p.dm)&&
    [p.name,p.note,p.id].some(s=>s?.toLowerCase().includes(query.toLowerCase())))
  return page==="fire"?list.sort((a,b)=>Number(hasFlame(b))-Number(hasFlame(a))):list
}
function search(){
  if(page==="chat"){
    const count=data.peers.filter(p=>!p.missing||p.archive).length
    return `<div class="filters kinds">${["all","groups"].map((k,i)=>`<button data-act="filter" data-v="${k}" class="${k===filter?"on":""}" aria-pressed="${k===filter}">${i?"群聊":"私信"}<span>${i?data.groups.length:count}</span></button>`).join("")}</div>
    <label class="search">${icon("search")}<input id="q" autocomplete="off" value="${esc(query)}" placeholder="${filter==="groups"?"搜索群名或群号":"搜索昵称、备注或 UID"}"></label>`
  }
  return `<label class="search">${icon("search")}<input id="q" value="${esc(query)}" autocomplete="off" placeholder="搜索昵称、备注或 UID"></label>
   <div class="filters names">${Object.entries({all:"全部个人",mutual:"互关",dm:"私信",chosen:"已选"}).map(([k,v])=>`<button data-act="filter" data-v="${k}" class="${k===filter?"on":""}">${v}</button>`).join("")}
   <button data-act="groups" title="进入群聊，不加入续火">群聊 ${data.groups.length} ↗</button></div>`
}
const badgeColors={"默认":"#FF7A45","伴侣":"#FE2C55","姐妹":"#D888FF","兄弟":"#52A8FF","家人":"#24DB9A","死党":"#FACE15","多闪专属":"#25F4EE"}
const knownBadges=new Map()
function badgeKey(key){return id+":"+key}
function relationship(key){
  const item=knownBadges.get(badgeKey(key))
  if(!item||item.until<Date.now())return ""
  return `<span class="dy-rel" style="color:${badgeColors[item.name]}">${esc(item.name)}</span> `
}
let flameSerial=0
function showFlame(result){
  const box=root.querySelector("#flameDetails")
  if(!box)return
  if(result.unavailable){box.textContent=result.reason;return}
  const key=badgeKey(peer)
  if(Object.hasOwn(badgeColors,result.badge))knownBadges.set(key,{name:result.badge,until:Date.now()+300000})
  else knownBadges.delete(key)
  box.innerHTML=relationship(peer)||"标识未知"
  updateList()
}
async function refreshFlame(){
  const seq=++flameSerial,box=root.querySelector("#flameDetails")
  if(!box||!cur()?.online)return
  box.textContent="正在核对火花…"
  try{
    const result=await api("flame-info",{id,peer})
    if(seq===flameSerial&&box.isConnected)showFlame(result)
  }catch(e){if(seq===flameSerial&&box.isConnected)box.textContent=e.message}
}
function flameBadge(p,full=false){
  if(p.group)return ""
  if(!hasFlame(p))return full?"火花未知":""
  const f=p.flame
  const state=({1:"已点亮",2:"灰色",3:"重燃期",4:"已熄灭"})[f.state]||""
  return `<span class="days fire-${Number(f.state)}">🔥 ${f.days}天 ${esc(f.progress?"重燃 "+f.progress:full?state:"")}</span>`
}
function rows(){
  const chat=page==="chat"
  return filtered().map(p=>{
    const chosen=draft.ids.includes(p.id)
    const sub=p.archive?"仅历史记录":p.missing?"本次未同步 · 任务跳过":chat&&p.preview?p.preview:p.group?"群号 "+p.id.slice(2):"UID "+p.id
    return `<button data-act="${chat?"peer":"pick"}" data-v="${p.id}" class="contact ${chat&&p.id===peer?"selected":""}" aria-pressed="${chat?p.id===peer:chosen}">
     ${avatar(p)}<div class="grow"><div class="line"><b>${title(p)}</b>${p.group?"":relationship(p.id)}${flameBadge(p)}${chosen&&!chat?icon("check"):""}${!chat?`<em>${p.friend?"互关":p.missing?"缺失":"私信"}</em>`:""}</div>
     <small>${esc(sub)}</small></div>
     ${chat?`<small>${date(p.last,true)}</small>`:`<small>${esc(p.status)}</small><span class="box ${chosen?"checked":""}">${chosen?icon("check"):""}</span>`}</button>`
  }).join("") || empty(filter==="groups"?"暂无群聊":"暂无联系人", "切换筛选条件或同步好友")
}
function reportSettings(push){
 if(!push)return '<small>请从 QQ 等其他平台的主人私聊打开面板，设置续火结果推送。</small>'
 const list=senders.slice()
 if(push.bot&&!list.some(s=>s.id===push.bot))list.push({id:push.bot,name:"已离线",platform:"保留"})
 return `<div class="reports">
 <div class="between"><label for="pushEnabled">续火结果推送</label><label class="switch"><input id="pushEnabled" type="checkbox" aria-label="续火结果推送" ${push.enabled?"checked":""}><span></span></label></div>
 <small>定时或手动执行后，私聊发送一份统计，不含好友名单。</small>
 <div id="pushOptions" ${push.enabled?"":"hidden"}>
 <label>推送 Bot<select id="pushBot"><option value="">请选择发送账号</option>
 ${list.map(s=>`<option value="${esc(s.id)}" ${s.id===push.bot?"selected":""}>${esc(s.name)} · ${esc(s.platform)} · ${esc(s.id)}</option>`).join("")}</select></label>
 <label>接收用户 ID<input id="pushUser" maxlength="164" value="${esc(push.user)}" placeholder="QQBot 填私聊 OpenID，其他平台填用户 ID" autocomplete="off"></label>
 <small>QQBot 主人可私聊发送 #jp绑定推送 ${esc(id)}，绑定后刷新面板。主动私信需要平台允许。</small>
 <div class="row">${btn("push-test","测试推送","up")}<small id="pushFeedback" role="status">保存后可发送一条测试私信</small></div>
 <div class="timing"><label><input id="onlyIssues" type="checkbox" ${push.onlyIssues?"checked":""}>仅在有异常、关系未确认或待确认时推送</label></div>
 </div></div>`
}
function emojiSettings(a){
  const hint=(a.ownExpired?"本号表情已过期。":"")+"在抖音引用「续火花」发送 #jp设续火表情 可"+(a.emojiSource==="own"?"更新":"设置")+"本号专属表情。"
  const status=`<div class="sticker">${flame}<div><b>续火花</b><small class="${a.hasEmoji?"":"accent"}">${emojiLabel(a)}</small></div></div>`
  if(!emojiShare)return status+`<small>${hint}共享设置请在全账号面板调整。</small>`
  const {source,active}=emojiShare
  const name=uid=>accounts.find(u=>u.id===uid)?.name||uid
  const options=[["auto","自动选择有效期较长的表情"],...accounts.filter(u=>u.emojiSource==="own").map(u=>[u.id,`${u.name} · ${u.id}`]),["off","关闭共享，仅用本号表情"]]
  if(!options.some(([key])=>key===source))options.push([source,`${name(source)} · 已保留优先来源`])
  const info=source==="off" ? "共享已关闭，每个账号需单独设置。" : !active ? "暂无有效的共享表情。" :
    (source!=="auto"&&active!==source?"优先来源已失效，自动改用":"当前共享来源为")+name(active)+"。"
  return `${status}<div class="emoji-config"><label for="emojiShare">全账号共享来源</label>
    <select id="emojiShare">${options.map(([key,label])=>`<option value="${esc(key)}" ${key===source?"selected":""}>${esc(label)}</option>`).join("")}</select>
    <small>${esc(info)}${active?"本号表情缺失或过期时才使用共享表情。":""}</small><small>${hint}</small></div>`
}
async function changeEmojiShare(source){
  const choice=source==="off"?"关闭后，没有有效专属表情的账号将无法发送续火花。":
    source==="auto"?"自动选择有效期较长的表情供所有账号使用。":`优先共享 ${accounts.find(u=>u.id===source)?.name} 的续火花。过期后自动选择其他有效表情。`
  if(!await confirmBox("更改全账号共享设置？",choice+" 本号专属表情始终优先。确认后立即生效，未保存的计划不会提交。","确认更改"))return
  await api("emoji-share",{source,rev:emojiShare.rev})
  const area=root.querySelector(".body"),top=area.scrollTop
  await load()
  const updated=root.querySelector(".body")
  if(updated)updated.scrollTop=top
  root.querySelector("#emojiShare")?.focus({preventScroll:true})
  note("已更新全账号共享设置")
}
function lineSettings(plan){
 const selected=plan.lineFilters??["latin"]
 const modes=[["same","chat","全员同句","每天共享一句"],["each","user","每人不同","按好友单独取句"]]
 const rules={latin:"拉丁语",letters:"拉丁字母",kana:"日文假名",korean:"韩文",digits:"数字",chinese:"仅限中文"}
 return `<div class="jp-lines">
   <div class="jl-head"><strong>一言分配</strong><span>每日更新</span></div>
   <div class="jl-modes" role="radiogroup" aria-label="一言分配">
     ${modes.map(([key,img,title,hint])=>`<label>
       <input type="radio" name="lineMode" value="${key}" ${(plan.lineMode||"same")===key?"checked":""}>
       <span>${icon(img)}<span>${title}<small>${hint}</small></span><i></i></span>
     </label>`).join("")}
   </div>
   <div class="jl-head"><strong>一言过滤</strong><span>可多选 · <output>${selected.length?"已选 "+selected.length+" 项":"已关闭"}</output></span></div>
   <div class="jl-chips" role="group" aria-label="一言过滤">
     ${Object.entries(rules).map(([key,title])=>`<label>
       <input type="checkbox" data-line-filter="${key}" ${selected.includes(key)?"checked":""}>
       <span>${icon("check")}${title}</span>
     </label>`).join("")}
   </div>
   <details><summary>过滤规则与备用短句</summary>
     <small>仅影响 {一言}。拉丁语按常见短语识别，可能漏判。拉丁字母也会过滤英文。取消全部勾选即可关闭语言过滤。<br>同一好友当天沿用原句。命中过滤、取句失败或重试后仍重复时，使用本地中文短句。</small>
   </details>
 </div>`
}

function fire(a){
  const checked=draft.enabled?"checked":""
  const emoji=draft.mode==="emoji"
  return `<div class="work"><section class="plan">
   <div class="between"><h2>每日续火</h2><label class="switch"><input type="checkbox" id="enable" aria-label="启用每日续火" ${checked}><span></span></label></div>
   <p>按 UID 定时发送，新好友不会自动加入。关闭定时仍可手动执行。</p>
   <label class="field">发送时间 <small>北京时间</small><input type="time" id="time" value="${draft.time}"></label>
   <div class="timing"><label>发送间隔 <input id="interval" type="number" min="3" max="60" step="1" value="${draft.interval??3}"> 秒</label><label><input type="checkbox" id="catchUp" ${draft.catchUp===false?"":"checked"}> 当天错过补发</label></div>
   <div class="timing"><label><input type="checkbox" id="smartSkip" ${draft.smartSkip===false?"":"checked"}> 智能跳过今日已续火好友</label></div>
   <small>识别今日成功记录和聊天库中本人已发的原生续火花。关闭后手动执行可重发，定时仍去重，待确认始终跳过。</small>
   <label class="field">发送内容</label><div class="modes">
   ${btn("mode","原生表情","fire",emoji?"on":"",'data-v="emoji"')}${btn("mode","自定义文字","chat",!emoji?"on":"",'data-v="text"')}</div>
   ${emoji?emojiSettings(a):`<textarea maxlength="300" rows="3" id="text" placeholder="例如：早安，{昵称}！{一言}">${esc(draft.text)}</textarea>
   <div class="insert row">${["一言","昵称","日期"].map(x=>`<button data-act="insert" data-v="${x}">＋${x}</button>`).join("")}<button data-act="preview" class="ghost">预览</button></div>
   ${lineSettings(draft)}
   <div class="sample" hidden></div>`}
   ${reportSettings(draft.push)}
   <div class="notice">${icon("shield")}<span>互关列表不可用时，已选互关好友将跳过。单独勾选的私信联系人仍可发送。</span></div>
   <div class="row">${btn("save","保存计划","save","primary")}${btn("run",a.busy?"执行中":"立即执行","up","",(!a.total||dirty||a.busy||!a.online)?"disabled":"")}</div>
   <small>发送回执不代表平台已点亮火花。</small>
   ${a.result?`<div class="lastReport"><b>上次${a.result.manual?"手动":"定时"} · ${esc(a.result.day)} ${esc(a.result.time)}</b>
    <small>已发 ${a.result.sent} · 已发跳过 ${a.result.done} · 关系未确认 ${a.result.skipped} · 待确认 ${a.result.pending} · 未处理 ${a.result.left}</small>
    <small>推送状态 · ${esc(a.result.push)} ${esc(a.result.error||"")}</small></div>`:""}
   </section><section class="list"><div class="between"><h3>续火名单 <b class="accent" id="count">${draft.ids.length}</b></h3>
   ${btn("clear","清空选择","refresh","ghost")}</div>${search()}
   <div class="between"><small>${esc(a.web?.error||a.mutual||"等待同步")} · 私信关系不代表互关</small>
    ${a.web?.enabled&&(!a.web?.linked||a.web?.error)?btn("web","网页登录","qr","ghost",`data-v="${a.id}"`):""}</div>
   <div class="contacts">${rows()}</div></section></div>`
}
function chats(a){
 const p=who(peer)
 const readOnly=p?.archive || p?.missing
 const tools=Object.entries({image:"图片",video:"视频",record:"音频"}).map(([k,label])=>
   btn("file",label,k,"ghost",`data-v="${k}" title="发送${label}"`)).join("")
 return `<div class="workspace ${p?"inchat":""}"><section class="list">${search()}<div class="contacts">${rows()}</div></section>
 <div class="thread">${!p?empty(filter==="groups"?"选择群聊":"选择私信",filter==="groups"?"按群号独立存档，群聊不会加入续火名单":"查看聊天记录，发送文字、图片、视频或音频"):`
 <div class="threadhead">${btn("back","","back","mobile ghost",'aria-label="返回"')}${avatar(p)}<div class="grow"><b>${title(p)}</b><small>${p.group?"群号 "+p.id.slice(2):"UID "+p.id}</small></div>
 ${readOnly?'<span class="pill">只读</span>':p.group?'<span class="pill">群聊</span>':btn("toggle",draft.ids.includes(peer)?"已加入":"加入续火","fire",draft.ids.includes(peer)?"on":"")}</div>
 ${p.group?"":`<div class="peer-info"><span>${esc(p.relation||"互关未确认")} · ${flameBadge(p,true)}</span>${!p.archive&&!p.missing?'<small id="flameDetails">等待核对</small>':""}${btn("sync","核对关系","refresh","ghost")}</div>`}
 <div id="history"></div>
 ${readOnly?`<small class="readonly">${p.group?"仅存档，未同步到该群。请先同步好友":"仅有历史记录，无法发送"}</small>`:`
 <div class="composebox"><div id="stickerDrawer" hidden></div><div class="tools">${btn("st-open","表情","face","ghost",'aria-expanded="false" aria-controls="stickerDrawer"')}${tools}${btn("emoji","续火花","fire","ghost accent")}</div>
 <div class="composer"><textarea id="compose" rows="1" maxlength="1500" placeholder="${p.group?"发送群消息…":"发送私信…"}（支持粘贴或拖拽图片）"></textarea>
 <input type="file" hidden id="file">
 ${btn("send","","send","primary round",'aria-label="发送消息"')}</div></div>`}`}</div></div>`
}
const views = {shield:access.html,home:summary,user:users,fire,chat:chats,log:()=>`<section><h2>执行记录</h2><p>北京时间 · 最近 200 条。待确认表示未收到明确回执，请先核对手机。跳过表示联系人缺失或无法确认互关。</p>${records()}</section>`}
function mediaHTML(m){
 const shared=m.text.match(/^\[分享视频\]\s*([\s\S]*?)\s*https:\/\/www\.douyin\.com\/video\/(\d{1,20})\s*$/)
 if(shared)return `<a class="workcard" href="https://www.douyin.com/video/${shared[2]}" target="_blank" rel="noopener noreferrer">${m.media?`<img loading="lazy" src="${esc(m.media)}" alt="">`:""}<span>${icon("play")} 抖音作品 ↗</span>${esc(shared[1]||"打开分享视频")}</a>`
 if(m.media&&m.kind==="record")return `<audio controls preload="none" src="${esc(m.media)}"></audio>`
 if(m.media&&m.kind==="image")return `<img class="st" loading="lazy" src="${esc(m.media)}" alt="${esc(m.text)}">`
 if(!["image","video"].includes(m.kind))return `<div>${esc(m.text)}</div>`
 const video=m.kind==="video"
 return `<button class="thumb ${m.kind}" data-act="media" data-v="${m.seq}" data-cover="${esc(m.media||"")}">
   <span>${icon(video?"play":"image")}${video?"播放视频":"查看原图"}</span></button>`
}
// 仅加载可见消息的缩略图，原视频等点击后再下载。
function thumbnails(box) {
 if(!box.previews){
   const queue=[]
   let running=0
   async function next(){
     if(running>=2||!box.isConnected||!queue.length)return
     const el=queue.shift()
     running++
     try{
       if(!el.isConnected)return
       const img=new Image()
       img.alt=""
       if(el.dataset.cover)img.src=el.dataset.cover
       else{
         const blob=await api("media",{id,peer,seq:Number(el.dataset.v),poster:true})
         if(!el.isConnected||!blob.type.startsWith("image/"))return
         img.src=URL.createObjectURL(blob)
         mediaObjects.add(img.src)
       }
       el.prepend(img)
     }catch{}finally{running--;next()}
   }
   observer=box.previews=new IntersectionObserver((entries,obs)=>{
     for(const e of entries)if(e.isIntersecting){
       obs.unobserve(e.target)
       queue.push(e.target)
       next()
     }
   },{root:box})
 }
 for(const el of box.querySelectorAll(".thumb:not([data-observed])")){
   el.dataset.observed="1"
   box.previews.observe(el)
 }
}
async function thread(force=false,earlier=false){
  const box=document.querySelector("#history")
  if(!box||!peer||!token||box.waiting)return
  box.waiting=true
  try{
    const before=earlier?Number(box.dataset.first):undefined
    const {messages,more}=await api("chat",{id,peer,before})
    if(!box.isConnected)return
    const p=who(peer)
    const old=Number(box.dataset.rev||0)
    const newRows=earlier ? messages : messages.filter(m=>m.seq>old)
    if(!newRows.length&&old)return
    if(!old&&newRows.length===0&&box.querySelector(".empty"))return
    const html=newRows.map(m=>{
      const author=m.mine?cur():m.author||p
      return `<div class="stamp">${date(m.at,true)}</div>${p.group&&!m.mine?`<small class="author">${title(author)}</small>`:""}<div class="bubble ${m.mine?"mine":""}" ${m.kind==="image"?`data-sticker="${m.seq}"`:""}>${avatar(author)}${mediaHTML(m)}${m.kind==="image"?btn("st-save","","star","ghost st-save",`data-v="${m.seq}" aria-label="加入面板收藏" title="加入面板收藏"`):""}</div>`
    }).join("")
    const height=box.scrollHeight, top=box.scrollTop
    const scroll=!old||height-top-box.clientHeight<80
    if(!old)box.innerHTML=""
    if(earlier||!old){
      box.querySelector(".older")?.remove()
      box.dataset.first=String(messages[0]?.seq||0)
      box.insertAdjacentHTML("afterbegin",(more?btn("earlier","更早的消息","log","ghost older"):"")+html)
    }else box.insertAdjacentHTML("beforeend",html)
    if(!old&&!messages.length)box.innerHTML=empty("暂无消息","从开启对应会话存档后开始保存")
    thumbnails(box)
    if(earlier)box.scrollTop=top+box.scrollHeight-height
    else {
      box.dataset.rev=String(messages.at(-1)?.seq||0)
      if(scroll||force)box.scrollTop=box.scrollHeight
    }
  }catch(e){note(e.message)}finally{box.waiting=false}
}
function confirmBox(head,text,label="确定",file,mode,stickerURL){
 return new Promise(resolve=>{
   dialog.innerHTML=`<h2>${esc(head)}</h2><p>${esc(text)}</p><form method="dialog" class="row"><button value="no" autofocus>取消</button><button value="ok" class="primary">${esc(label)}</button></form>`
   let preview
   if(stickerURL){
     const img=new Image()
     img.className="st-confirm";img.referrerPolicy="no-referrer";img.src=stickerURL
     dialog.querySelector("form").before(img)
   }
   if(file){
     const media=document.createElement({video:"video",record:"audio",image:"img"}[mode])
     preview=URL.createObjectURL(file)
     media.src=preview;media.controls=true;media.playsInline=true;media.className="attachment"
     dialog.querySelector("form").before(media)
   }
   dialog.returnValue=""
   dialog.onclose=()=>{
     if(preview){dialog.querySelector(".attachment")?.remove();URL.revokeObjectURL(preview)}
     resolve(dialog.returnValue==="ok")
   }
   dialog.showModal()
 })
}
async function save(){
 if(!Number.isInteger(draft.interval)||draft.interval<3||draft.interval>60)return note("请填写 3 到 60 秒的整数间隔")
 const extra=draft.ids.filter(k=>!who(k)?.friend)
 const push=draft.push
 if(push?.enabled&&(!push.bot||!push.user.trim()))return note("请选择推送 Bot 并填写接收用户 ID")
 const details=[draft.enabled?`账号 ${cur().name}（${id}）每天 ${draft.time} 给 ${draft.ids.length} 人发私信，${extra.length} 人当前未确认互关。${draft.catchUp===false?"错过不补发。":"若已过计划时间，今天未执行的目标会在保存后补发。"}`:"",
   push?.enabled?`由 Bot ${push.bot} 私聊发送${push.onlyIssues?"异常":"执行"}结果给用户 ${push.user}。`:"",
   draft.smartSkip===false?"智能跳过已关闭，手动执行可能重复发送。":""].filter(Boolean)
 if(details.length&&!await confirmBox("确认续火计划",details.join("\n"),"确认保存"))return
 const result=await api("settings",{id,...draft})
 dirty=false;adopt(result);note("计划已保存")
}
async function send(mode,file){
 const target=who(peer)
 if(!target||target.archive||target.missing) return note("该会话仅可查看历史记录")
 const composer=document.querySelector("#compose")
 if(!composer||!cur()?.online)return note("当前账号离线，请重新连接")
 const original=composer.value,text=original.trim()
 if(mode==="text"&&!text)return
 if(file&&file.size>32*1024*1024)throw Error("请选择 32 MiB 以内的文件")
 if(file&&!file.size)throw Error("请选择非空文件")
 const group=target.group?peer.slice(2):""
 const hint=mode==="record"?" · 音频将以波形视频发送，最长 60 秒":""
 const content=mode==="text"?text:file?.name||"续火花 · "+emojiLabel(cur())
 const recipient=group?`群聊 ${target.name}（群号 ${group}）`:`${target.name}（UID ${peer}）`
 if((group||mode!=="text")&&!await confirmBox(group?"发送到群聊？":"确认发送",`使用 ${cur().name} 发给 ${recipient}\n${content}${hint}`,"发送",file,mode))return
 if(!composer.isConnected||who(peer)?.id!==target.id)return
 if(file)note("正在处理并发送，请稍候…")
 const out=await api(file?"upload":"send",{id,peer,mode,...(group?{group}:{}),text:mode==="text"?text:""},file)
 if(mode==="text"&&composer.value===original)composer.value=""
 if(file)note("已发送")
 data=out
 updateList()
 await thread(true)
}
function updateList(){
 const list=document.querySelector(".contacts")
 if(list)list.innerHTML=rows()
 if(page==="chat"){
   const counts=document.querySelectorAll(".kinds span")
   if(counts.length===2){
     counts[0].textContent=data.peers.filter(p=>!p.missing||p.archive).length
     counts[1].textContent=data.groups.length
   }
 }
 const n=document.querySelector("#count")
 if(n)n.textContent=draft.ids.length
}
function change(){
 const box=document.querySelector(".sample")
 if(box)box.hidden=true
 dirty=true
 const run=document.querySelector('[data-act="run"]')
 if(run)run.disabled=true
}
async function act(k,v){
 if(k==="top-search"){
   const box=root.querySelector("#q,#aclQuery")
   if(box){box.focus();return}
   if(!cur())return
   if(dirty&&!await confirmBox("放弃未保存的修改？","离开后会恢复已保存的设置。","离开"))return
   dirty=false;query="";filter="all";peer="";page="chat"
   await load()
   root.querySelector("#q")?.focus()
   return
 }
 if(k==="push-test"){
   const p=data.plan.push
   if(dirty||!p?.enabled)return note("请先保存推送设置")
   if(!await confirmBox("测试结果推送","将通过 "+p.bot+" 向 "+p.user+" 发送一条测试私信，不执行续火。","发送测试"))return
   const feedback=root.querySelector("#pushFeedback")
   feedback.textContent="正在等待平台回执…"
   try{feedback.textContent=(await api(k,{id,rev:data.plan.rev})).status}
   catch(err){feedback.textContent=err.message}
   return
 }
 if(k.startsWith("st-"))return stickers.act(k,v)
 if(k.startsWith("acl-"))return access.act(k.slice(4),v)
 if(k==="web")return webLogin(v)
 if(k==="unlink"&&await confirmBox("解除网页绑定？","将删除此账号在服务器上的网页浏览器资料，保留 IM 登录和续火设置。仅依赖网页确认的互关目标可能跳过。","解除绑定")){
   await api("web-unlink",{id:v});await load();note("已解除网页绑定");return
 }
 if(k==="media"){
   const button=document.querySelector(`[data-act="media"][data-v="${v}"]`)
   button.disabled=true
   let blob
   try {blob=await api("media",{id,peer,seq:Number(v)})}
   finally{button.disabled=false}
   if(!button?.isConnected)return
   const media=document.createElement(blob.type==="video/mp4"?"video":"img")
   media.src=URL.createObjectURL(blob)
   mediaObjects.add(media.src)
   media.className="preview";media.controls=true
   media.playsInline=true
   media.onerror=()=>{media.replaceWith(button);note("媒体无法播放，请重试或在抖音查看")}
   button.replaceWith(media)
   if(media.tagName==="VIDEO")media.play().catch(()=>{})
   return
 }
 if(k==="earlier")return thread(false,true)
 if(k==="logout"){await api("logout");login();return}
 if(k==="add"||k==="relogin")return gatewayLogin(v)
 if(["pause","start","remove"].includes(k)){
   if(k==="pause"&&!await confirmBox("暂停副号 "+v,"仅暂停这个副号。登录资料、续火计划、表情和聊天记录均保留。恢复后按原计划执行。","暂停"))return
   if(k==="remove"&&!await confirmBox("删除账号 "+v,"将停止并删除此托管账号的本地网关登录资料。聊天存档和已关闭的计划会保留，重新接入需要扫码。","删除账号"))return
   await api("gateway-"+k,{id:v})
   if(k==="remove")note("已删除账号 "+v)
   await load()
   return
 }
 if(["nav","acct","open","task","groups"].includes(k)){
   if(dirty&&!await confirmBox("放弃未保存的修改？","离开后会恢复已保存的设置。","离开"))return
   dirty=false;query="";filter="all";peer=""
   if(k==="groups")filter="groups"
   page=k==="nav"?v:["open","groups"].includes(k)?"chat":k==="task"?"fire":page
   if(["acct","open","task"].includes(k)&&id!==v){id=v;data=null}
   await load();return
 }
 if(k==="sync"){
   if(page==="chat"&&peer&&data){
     const fresh=await api("sync",{id})
     data=fresh
     updateList()
     const target=who(peer),info=root.querySelector(".peer-info>span")
     if(info&&target)info.innerHTML=esc(target.relation||"互关未确认")+" · "+flameBadge(target,true)
     refreshFlame()
     note(target?.relation||cur()?.mutual||"联系人同步完成")
     return
   }
   await load("sync");note(cur()?.web?.error||cur()?.mutual||"联系人同步完成");return
 }
 if(k==="filter"&&page==="chat"){if(filter!==v){filter=v;query="";peer="";render()}return}
 if(k==="filter"){filter=v;document.querySelectorAll(".filters button").forEach(b=>b.classList.toggle("on",b.dataset.v===v));updateList()}
 if(k==="clear"){draft.ids=[];change();updateList()}
 if(k==="insert"){
   const t=document.querySelector("#text")
   const tag="{"+v+"}"
   if(t.value.length-t.selectionEnd+t.selectionStart+tag.length>300)return note("文字最多 300 字")
   t.setRangeText(tag,t.selectionStart,t.selectionEnd,"end")
   t.focus()
   t.dispatchEvent(new Event("input",{bubbles:true}))
 }
 if(k==="preview"){
   if(!draft.text.trim())return note("请先输入文字或插入一言")
   const box=document.querySelector(".sample"),text=draft.text
   const result=await api("preview",{id,text,peer:draft.ids[0],lineFilters:draft.lineFilters,lineMode:draft.lineMode})
   if(box.isConnected&&text===draft.text){
     box.textContent=`${result.local?"本地短句 · ":""}预览（不会发送）\n${result.text}`
     box.hidden=false
     box.scrollIntoView({block:"nearest"})
   }
 }
 if(k==="mode"){draft.mode=v;change();render()}
 if(k==="pick"||k==="toggle"){
   const uid=v||peer
   if(who(uid)?.group)return
   if(who(uid)?.missing&&!draft.ids.includes(uid))return note("该用户仅有历史记录，请先同步联系人")
   draft.ids=draft.ids.includes(uid)?draft.ids.filter(x=>x!==uid):[...draft.ids,uid]
   change()
   if(k==="toggle"){page="fire";filter="chosen";query="";render();note("请检查名单并保存计划")}
   else updateList()
 }
 if(k==="peer"||k==="back"){const list=document.querySelector(".contacts"),pos=list.scrollTop;peer=v||"";render();document.querySelector(".contacts").scrollTop=pos}
 if(k==="save")await save()
 if(k==="run"&&await confirmBox("立即执行续火？",`将按已保存的计划给 ${cur().total} 个目标发私信，${draft.smartSkip===false?"智能跳过已关闭，今天已发送的好友会再次收到消息。":"今天已发送的目标会跳过。"}待确认的目标不会重发。`,"立即执行")){adopt(await api("run",{id,rev:draft.rev}));note("任务已提交")}
 if(k==="send"||k==="emoji")await send(k==="send"?"text":"emoji")
 if(k==="file"){
   const file=document.querySelector("#file")
   file.accept={image:"image/*",video:"video/*",record:"audio/*"}[v]
   file.dataset.mode=v
   file.click()
 }
}
async function guard(fn){
 if(pending)return
 pending=true;root.setAttribute("aria-busy","true")
 try{await fn()}catch(e){note(e.message)}finally{pending=false;root.removeAttribute("aria-busy")}
}
root.onclick=e=>{const b=e.target.closest("[data-act]");if(b)guard(()=>act(b.dataset.act,b.dataset.v))}
root.oninput=e=>{
 const t=e.target
 if(page==="shield")return access.input(t)
 if(t.id==="q"){query=t.value;updateList()}
 if(draft?.push&&["pushEnabled","pushBot","pushUser","onlyIssues"].includes(t.id)){
   const key={pushEnabled:"enabled",pushBot:"bot",pushUser:"user",onlyIssues:"onlyIssues"}[t.id]
   draft.push[key]=t.type==="checkbox"?t.checked:t.value.trim()
   document.querySelector("#pushOptions").hidden=!draft.push.enabled
   change()
 }
 if(t.name==="lineMode"&&t.checked){draft.lineMode=t.value;change();return}
 if(t.dataset.lineFilter){
   draft.lineFilters=Array.from(root.querySelectorAll("[data-line-filter]:checked"),el=>el.dataset.lineFilter)
   const count=draft.lineFilters.length
   t.closest(".jp-lines").querySelector("output").textContent=count?"已选 "+count+" 项":"已关闭"
   change()
   return
 }
 if(["time","text","enable","catchUp","interval","smartSkip"].includes(t.id)){
   if(t.id==="smartSkip"){draft.smartSkip=t.checked;change();return}
   if(t.id==="enable")draft.enabled=t.checked
   else if(t.id==="catchUp")draft.catchUp=t.checked
   else if(t.id==="interval")draft.interval=Number(t.value)
   else draft[t.id]=t.value
   change()
 }
}
function attach(files){
 if(!files.length)return
 if(files.length!==1)return note("每次请发送一个文件")
 const f=files[0]
 const mode=({image:"image",video:"video",audio:"record"})[f.type.split("/")[0]]
 if(!mode||f.type==="image/svg+xml")return note("请选择图片、视频或音频")
 guard(()=>send(mode,f))
}
root.onpaste=e=>{
 if(e.target.id!=="compose"||!e.clipboardData)return
 const dt=e.clipboardData
 const files=dt.files?.length?Array.from(dt.files):Array.from(dt.items||[]).filter(x=>x.kind==="file").map(x=>x.getAsFile()).filter(Boolean)
 if(files.length){e.preventDefault();attach(files)}
}
root.ondragover=e=>{if(e.dataTransfer.types.includes("Files"))e.preventDefault()}
root.ondrop=e=>{
 if(!e.dataTransfer.files.length)return
 e.preventDefault()
 if(e.target.closest(".thread")&&document.querySelector("#compose"))attach(e.dataTransfer.files)
}
root.onchange=e=>{
 if(e.target.id==="emojiShare"){
   const source=e.target.value
   e.target.value=emojiShare.source
   return guard(()=>changeEmojiShare(source))
 }
 if(page==="shield"){
   const t=e.target,op={aclGroup:"group",aclTarget:"target",aclEnabled:"enable"}[t.id]
   if(op)guard(async()=>{t.disabled=true;try{await access.act(op,t.id==="aclEnabled"?t.checked:t.value)}finally{t.disabled=false}})
   return
 }
 if(e.target.id!=="file")return
 const f=e.target.files[0];e.target.value=""
 if(f){
   const mode=e.target.dataset.mode
   if(f.type&&!f.type.startsWith(e.target.accept.slice(0,-1)))return note("请按所选媒体类型选择文件")
   guard(()=>send(mode,f))
 }
}
root.onkeydown=e=>{if(e.target.id==="compose"&&e.key==="Enter"&&!e.isComposing&&!e.shiftKey){e.preventDefault();guard(()=>send("text"))}}
root.addEventListener("error",e=>{if(e.target.tagName==="IMG")e.target.remove()},true)
window.addEventListener("beforeunload",e=>{if(dirty){e.preventDefault();e.returnValue=true}})
setInterval(async()=>{
 if(!token||pending||document.hidden)return
 if(page==="user"){
   try{
     const n=serial,result=await api("accounts")
     if(n!==serial||pending||page!=="user")return
     if(JSON.stringify([accounts,slots])!==JSON.stringify([result.accounts,result.slots||[]]))await load()
   }catch(e){note(e.message)}
   return
 }
 if(page==="fire"&&data&&!dirty&&!cur().busy){
   try{
     const n=serial,result=await api("accounts")
     if(n!==serial||pending||dirty||page!=="fire")return
     const a=result.accounts.find(item=>item.id===id)
     if(!a||a.busy||a.online!==cur().online||a.result?.at!==cur().result?.at||
       JSON.stringify(emojiShare)!==JSON.stringify(result.emojiShare)||
       JSON.stringify(accounts)!==JSON.stringify(result.accounts)||
       JSON.stringify(senders)!==JSON.stringify(result.senders))await load()
   }catch(e){note(e.message)}
   return
 }
 if(!data||dirty||page==="shield"){
   await api("session").catch(()=>{})
   return
 }
 if(page==="chat")await thread()
 if(!token||!data)return
 if(!dirty && (page==="log"||page==="home"||page==="user"||page==="chat"||cur().busy)){
   const n=serial
   try{
     const fresh=await api("detail",{id})
     if(n!==serial||pending||dirty||fresh.account.id!==id)return
     if(page==="chat"){
       const before=who(peer)
       data=fresh
       if(before?.archive&&!who(peer)?.archive)render()
       else if(before&&who(peer)&&!before.group){
         const info=root.querySelector(".peer-info>span")
         if(info)info.innerHTML=esc(who(peer).relation||"互关未确认")+" · "+flameBadge(who(peer),true)
         updateList()
       }
       else updateList()
     }
     else if(JSON.stringify(data)!==JSON.stringify(fresh))adopt(fresh)
   }catch(e){note(e.message)}
 }
},5000)
const ticket=location.hash.slice(1)
history.replaceState(null,"",location.pathname)
start(ticket)
