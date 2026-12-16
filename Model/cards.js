import { clock } from "./spark.js"

const dim="#b4bdd6", mint="#56e6bd", rose="#ff7997"
const xml=s=>String(s).replace(/\p{Cc}/gu," ").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
const label=(x,y,str,size=26,color="#f5f6ff",weight=400)=>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" font-weight="${weight}">${xml(str)}</text>`
const box=(x,y,w,h,fill="#282b3b",r=24)=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"/>`

async function card(title,tag,body,height,footer){
  const sharp=(await import("sharp")).default
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="${height}" font-family="Microsoft YaHei,Noto Sans CJK SC,sans-serif">
    ${box(0,0,900,height,"#191b26",0)}
    <path fill="#ff506f" d="M69 40C74 64 41 68 45 98a36 36 0 1 0 69-20l-9 11Q103 59 69 40"/>
    <path fill="#ffce68" d="M79 81C81 96 61 97 64 113a17 17 0 1 0 33-8Q94 92 79 81"/>
    ${label(145,64,"J U M P B Y T E",21,rose,700)}
    ${label(141,122,title,47,"white",700)}
    ${label(586,104,tag,23,dim)}
    ${body}
    ${label(44,height-34,footer,23,dim)}
  </svg>`
  return sharp(Buffer.from(svg)).png().toBuffer()
}

const sections=[
  ["账号与面板",[
    ["#jp面板  /  #jp面板下线","主人获取或注销私信链接"],
    ["#jp登录  /  #jp验证码 123456","私聊扫码或提交短信验证码"],
    ["#jp状态  /  #jp会话","查看连接或同步会话"]]],
  ["好友续火",[
    ["#jp续火状态","查看今日进度和上次执行结果"],
    ["#jp一键续火","立即执行已保存的名单"],
    ["#jp设续火表情","引用抖音原生续火花设置"]]],
  ["资料与消息",[
    ["#jp我的ID  /  #jp机器人ID","查看本人或机器人 UID"],
    ["#jp头像  /  #jp资料","可引用消息或指定 UID"],
    ["#jp好友列表  /  #jp群成员列表","查看互关好友或当前群成员"],
    ["#jp取  /  #jppb  /  #jp引用","查看引用消息或解析 PB"],
    ["#jp取表情  /  #jp复发语音","引用相应的表情或语音使用"]]],
  ["网关管理",[
    ["#jp安装  /  #jp日志","部署网关或查看最近日志"],
    ["#jp启动  /  #jp停止  /  #jp重启","管理网关进程"],
    ["#jp更新  /  #jp更新网关","更新插件或网关"]]]
]
export function helpCard(){
  let y=165,body=""
  for(const [heading,rows] of sections){
    const h=88+rows.length*51
    body+=box(32,y,836,h)+label(63,y+47,heading,30,mint,700)
    rows.forEach(([cmd,note],i)=>{
      const line=y+100+i*51
      body+=label(63,line,cmd,26)+label(493,line,note,24,dim)
    })
    y+=h+18
  }
  return card("常用指令","抖音适配器   /   HELP",body,y+55,"管理指令仅限授权用户。多账号续火可在指令后加空格和抖音 UID。")
}

export function statusCard(spark,ids){
  const now=clock()
  let body="",y=165
  for(const id of ids){
    const a=spark.summary(id), p=spark.plan(id), r=a.result
    const count=status=>p.targets.filter(t=>spark.status(id,t.uid)===status).length
    const pending=count("待确认"),skipped=count("跳过")
    const name=Array.from(a.name||id).slice(0,14).join("")
    body+=box(32,y,836,366)+label(62,y+51,name,33,"white",700)
    body+=label(726,y+50,a.busy?"执行中":a.online?"已在线":"已离线",25,a.online?mint:rose)
    body+=label(63,y+93,"UID "+id,23,dim)+label(495,y+93,p.enabled?"每日 "+p.time:"定时关闭",23,dim)
    body+=label(665,y+93,"智能跳过"+(p.smartSkip===false?"关":"开"),23,dim)
    ;[["今日已发",a.sent,mint],["待确认",pending,rose],["已跳过",skipped],["名单人数",a.total]].forEach(([key,n,c],i)=>{
      const x=64+198*i
      body+=label(x,y+150,n,40,c,700)+label(x,y+188,key,23,dim)
    })
    body+=box(64,y+211,770,9,"#414456",4)
    if(a.sent)body+=box(64,y+211,770*a.sent/a.total,9,mint,4)
    body+=label(64,y+265,r?`${r.day} ${r.time}   ${r.manual?"手动":"定时"} · 发出 ${r.sent}   已发跳过 ${r.done}   未处理 ${r.left}`:"尚无执行结果",25)
    body+=label(64,y+315,r?`${r.push}  ·  ${(r.error?Array.from(r.error).slice(0,23).join(""):"")||("待确认 "+r.pending+"   关系未确认 "+r.skipped)}`:"结果推送"+(p.push?.enabled?"已开启":"未开启"),23,r?.error?rose:dim)
    y+=384
  }
  return card("续火状态",now.day+"   "+now.time+" 北京",body,y+55,"按北京时间统计发送记录，收到回执不代表抖音已点亮火花。")
}

export async function replyCard(e,render,fallback){
  try {
    const result=await e.reply({type:"image",file:await render(),privateRecord:true})
    if(result!==false && !result?.error?.length)return true
  } catch {}
  return e.reply(fallback)
}
