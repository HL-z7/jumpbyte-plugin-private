// 只选已注册的具体 Bot，不使用框架随机账号或广播回退。
const validID = id => typeof id==="string" && /^[A-Za-z0-9_-]{1,80}$/.test(id) && id!=="stdin"
// QQBot 的私聊 OpenID 只在对应应用内有效。兼容适配器分隔符和跨系统复制的 ID。
export function qqRecipient(bot,id,value){
  if(typeof value!=="string"||!validID(id)||bot?.adapter?.id!=="QQBot")return ""
  if(bot.uin!=null&&String(bot.uin)!==id)return ""
  for(const sep of [bot.adapter.sep,":","\uf03a"]){
    if(sep&&value.startsWith(id+sep)){value=value.slice(id.length+sep.length);break}
  }
  return validID(value)&&!value.startsWith("qg_")?value:""
}

export function bindQQ(spark,e,wanted){
  if(e.isMaster!==true||e.isGroup||e.group_id||e.group||e.guild_id||e.channel_id||
    (e.message_type!=="private"&&!(e.message_type==="direct"&&e.platform==="QQ-private"))||e.bot?.adapter?.id!=="QQBot")return false
  const bot=String(e.self_id)
  if(!senders().some(s=>s.id===bot&&s.platform==="QQBot")||Bot.bots[bot]!==e.bot)return "当前 QQBot 未注册，无法绑定"
  const user=qqRecipient(e.bot,bot,e.sender?.raw_user_id||e.sender?.openid||e.user_id)
  if(!user)return "无法确认私聊 OpenID，请使用 QQBot 好友私聊"
  const ids=[...spark.accounts.keys()]
  if(!ids.length)return "暂无抖音账号"
  if(!wanted&&ids.length>1)return "请指定要绑定的抖音账号，发送其中一条指令：\n"+ids.map(id=>"#jp绑定推送 "+id).join("\n")
  const id=wanted||ids[0]
  if(!ids.includes(id))return "未找到该抖音账号"
  if(spark.busy.has(id))return "正在续火，请执行完成后再绑定"
  const old=spark.db.plans[id],plan=spark.plan(id),halt=spark.db.halted?.[id]
  const push={bot,user,enabled:true,onlyIssues:plan.push?.onlyIssues===true}
  const rev=plan.rev+1
  spark.db.plans[id]={...plan,push,rev}
  // 修改收件人不能解除既有定时任务的停发保护。
  const keep=halt?.rev===plan.rev
  if(keep)halt.rev=rev
  try{spark.save()}catch{
    if(old)spark.db.plans[id]=old
    else delete spark.db.plans[id]
    if(keep)halt.rev=plan.rev
    return "保存失败，原推送设置已保留"
  }
  return "已绑定抖音账号 "+id+" 的续火结果到当前私聊"+(push.onlyIssues?"（仅异常）":"")+"。可在自动续火面板测试推送。"
}

export function senders() {
  return Object.entries(globalThis.Bot?.bots || {}).flatMap(([id,bot])=>{
    if (!validID(id) || typeof bot?.pickFriend!=="function" || bot.adapter?.id==="stdin") return []
    return [{id,name:String(bot.nickname || bot.name || id).slice(0,60),platform:String(bot.adapter?.id||"其他")}]
  })
}

export function pushOptions(input,old,ensure) {
  if (input===undefined) return old
  ensure(input && typeof input.enabled==="boolean" && typeof input.onlyIssues==="boolean")
  const {enabled,onlyIssues,bot}=input
  let {user}=input
  const sender=senders().find(s=>s.id===bot)
  if(sender?.platform==="QQBot"&&user){
    user=qqRecipient(Bot.bots[bot],bot,user)
    ensure(user,"请填写当前 QQBot 的私聊 OpenID，或私聊发送 #jp绑定推送")
  }
  ensure(typeof bot==="string" && typeof user==="string" && (!bot || validID(bot)) && (!user || validID(user)), "请填写有效的推送账号和用户 ID")
  if(enabled){
    ensure(bot && user,"请选择推送 Bot 并填写接收用户 ID")
    ensure(sender || old?.bot===bot && old.enabled && old.user===user,"推送 Bot 未接入，请重新选择")
    if(sender?.platform==="douyin")ensure(/^[1-9]\d{0,19}$/.test(user),"抖音接收人请填写数字 UID")
  }
  return {enabled,onlyIssues,bot,user}
}

export function resultText(id,r) {
  return [
    "抖音续火 · "+(r.manual?"手动":"定时")+" · "+(r.error?"中断":"完成"),
    r.day+"  "+r.time+"  /  UID "+id,
    "名单 "+r.total+" 人 · 本次已发 "+r.sent+" 人",
    "今日已发跳过 "+r.done+" · 关系未确认 "+r.skipped,
    "待确认 "+r.pending+" · 未处理 "+r.left,
    r.error || "发送回执不代表已点亮火花"
  ].join("\n")
}

function failure(err){
  const code=err?.response?.data?.code??err?.data?.code??err?.code??err?.status
  return /^-?\d{1,10}$/.test(String(code))?"推送失败 · 平台错误码 "+code:"推送失败 · 请检查主动私信权限和接收人"
}

export async function notifyResult(id,r,push,test=false) {
  if(!push?.enabled)return "未开启"
  if(!test && push.onlyIssues && !r.error && !r.skipped && !r.pending && !r.left)return "无异常"
  const bots=globalThis.Bot?.bots
  const bot=bots && Object.hasOwn(bots,push.bot) && bots[push.bot]
  if(!bot || typeof bot.pickFriend!=="function" || bot.adapter?.id==="douyin" && bot.state!=="online")return "推送账号不可用"
  let timer
  try{
    const qq=bot.adapter?.id==="QQBot"
    const user=qq?qqRecipient(bot,push.bot,push.user):push.user
    if(!user)return "接收人无效，请重新绑定"
    const friend=bot.pickFriend(user)
    if(!friend?.sendMsg||friend.group_id)return "无法建立私聊"
    if(qq&&(!friend.user_id||qqRecipient(bot,push.bot,String(friend.user_id))!==user))
      return "QQBot 私聊 ID 不匹配，请重新绑定"
    const text=test?"JumpByte 续火结果推送测试 · 无需回复。":resultText(id,r)
    // 主动消息没有触发事件。提供模板插件需要的调用标识，使用单条普通文本。
    const send=()=>qq&&typeof bot.adapter.sendFriendMsg==="function"
      ?bot.adapter.sendFriendMsg({bot,self_id:push.bot,user_id:user,platform:"QQ-private",
          logFnc:"[JumpByte(SparkReport)]",toQQBotMD:false,stream:false},text)
      :friend.sendMsg(text)
    const ret=await Promise.race([
      send(),
      new Promise(resolve=>{timer=setTimeout(()=>resolve(null),15000)})
    ])
    if(ret===null)return "推送超时 · 请先核对私信"
    if(ret?.error?.length)return failure(ret.error[0])
    if(Number(ret?.retcode)||ret?.status==="failed")return failure({code:ret.retcode})
    if(qq){
      const ids=Array.isArray(ret?.message_id)?ret.message_id:[ret?.message_id||ret?.id]
      if(!ids.some(Boolean))return "QQBot 未返回消息 ID，请检查主动私信权限"
    }
    if(!ret||bot.adapter?.id==="douyin"&&!ret.server_msg_id)return "推送未确认"
    return "已推送"
  }catch(err){return failure(err)}
  finally{clearTimeout(timer)}
}
