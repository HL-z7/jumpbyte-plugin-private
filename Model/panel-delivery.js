import { networkInterfaces } from "node:os"
import { isIPv4 } from "node:net"
import { buildConvID } from "./media.js"

const ipv4=value=>String(value||"").replace(/^::ffff:/i,"")
function privateIP(ip){
  if(!isIPv4(ip))return false
  const [a,b]=ip.split(".").map(Number)
  return a===10 || a===192&&b===168 || a===172&&b>=16&&b<=31
}
const originFor=(host,port)=>"http://"+host+(port===80?"":":"+port)

// 只列出服务实际监听的内网地址。回环监听不推送手机无法访问的链接。
export function panelAddresses(publicOrigin,server,interfaces=networkInterfaces){
  if(publicOrigin)return [{label:"面板入口",origin:publicOrigin}]
  const {port,address}=server||{}
  if(!Number.isInteger(port)||port<1||port>65535)throw Error("没有可用的面板端口")
  const all=!address || address==="0.0.0.0" || address==="::"
  const entries=[]
  if(all||ipv4(address)==="127.0.0.1"||address==="::1")
    entries.push({label:"机器人所在电脑",origin:originFor(address==="::1"?"[::1]":"127.0.0.1",port)})
  if(all||privateIP(ipv4(address))){
    const seen=new Set()
    for(const [name,rows] of Object.entries(interfaces())){
      if(/^(docker|veth|virbr|br-|vboxnet|vmnet|vEthernet|tun\d|tap\d)|VMware|VirtualBox|WSL|Hyper-V/i.test(name))continue
      for(const row of rows||[]){
        const ip=row.address
        if(row.internal||!privateIP(ip)||seen.has(ip)||(!all&&ip!==ipv4(address)))continue
        seen.add(ip)
        entries.push({label:"同一局域网",origin:originFor(ip,port),lan:true})
      }
    }
  }
  if(!entries.length)throw Error("请配置面板地址")
  return entries
}

// 不能仅凭 Host 声明自己来自内网。请求必须打到签发的本机网卡和端口。
export function lanOrigin(socket,host){
  const local=ipv4(socket.localAddress)
  if(!privateIP(local)||!privateIP(ipv4(socket.remoteAddress)))return
  const origin=originFor(local,socket.localPort)
  return origin==="http://"+host?origin:undefined
}

function runtimeAddress(){
  const actual=Bot.server?.address?.()
  if(actual?.port)return actual
  const url=new URL(Bot.url)
  return {port:Number(url.port || 80),address:"127.0.0.1"}
}

export async function deliverPanel(e,panel,owner,publicOrigin,addresses=()=>panelAddresses(publicOrigin,runtimeAddress())){
  if(e.isMaster!==true || !e.user_id || !e.self_id)return false
  let path
  try{
    const bot=e.bot
    if(!bot || (bot.uin!=null && String(bot.uin)!==String(e.self_id)))return false
    // QQBot 私聊事件保留原消息 ID，pickFriend 会剥离用户 ID 前缀。
    const c2c=bot.adapter?.id==="QQBot" && !e.isGroup && !e.group_id && !e.group &&
      !e.guild_id && !e.channel_id && (!e.message_type||e.message_type==="private") &&
      (e.platform==="QQ-private"||e.isPrivate===true||e.message_type==="private") && typeof e.reply==="function"
    const friend=c2c?{sendMsg:msg=>e.reply(msg)}:bot.pickFriend?.(e.user_id)
    if(!friend?.sendMsg || friend.group_id || (friend.user_id!=null && String(friend.user_id)!==String(e.user_id)))return false
    const douyin=bot.adapter?.id==="douyin"
    if(douyin && friend.conv_id!==buildConvID(e.self_id,e.user_id))return false
    if(!panel){await friend.sendMsg("面板未挂载，请查看启动日志");return true}
    if(e.msg.endsWith("下线")){
      panel.revoke(owner)
      await friend.sendMsg("已注销由你在当前机器人签发的面板链接和会话，抖音账号保持在线")
      return true
    }
    const entries=addresses()
    const lan=entries.filter(r=>r.lan).map(r=>r.origin)
    path=panel.issue(douyin?String(e.self_id):undefined,owner,lan)
    const lines=[
      `JumpByte 管理面板\n${panel.ticketMinutes} 分钟内有效，登录后可用 ${panel.sessionMinutes} 分钟。所有地址共用一次机会，请勿转发。`+
        (lan.length||publicOrigin.startsWith("http://")?"\nHTTP 未加密，请仅在可信网络打开。":""),
      ...entries.map(r=>r.label+"\n"+r.origin+path)
    ]
    // 抖音的原生卡片要先逐条发给机器人自己。一次性链接只能送到请求者的会话。
    const msg=douyin||c2c?lines.join("\n\n"):{type:"node",data:lines.map(message=>({
      user_id:e.self_id,nickname:"JumpByte",message
    }))}
    const ret=await friend.sendMsg(msg)
    if(ret===false||c2c&&ret==null||ret?.error?.length||ret?.status==="failed"||Number(ret?.retcode)||douyin&&!ret?.server_msg_id)throw Error("私信发送失败")
  }catch{
    if(path)panel.cancelIssue(path,owner)
    Bot.makeLog("warn","面板私信失败，请检查好友关系和面板地址，未向群聊回发",e.self_id)
  }
  return true
}
