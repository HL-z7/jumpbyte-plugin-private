import { readFile } from "node:fs/promises"
import path from "node:path"
import { ensure } from "./spark.js"
import { buildConvID } from "./media.js"

const numberID = v => typeof v==="string" && /^[1-9]\d{0,19}$/.test(v)
const queryPath="/aweme/v1/im_communication/flame_achieve/get/"

const relations=new Map(Object.entries({
  normal:"默认",couple:"伴侣",bosom:"姐妹",mate:"兄弟",family:"家人",soulmate:"死党",hihi_exclusive:"多闪专属"
}))

export async function flameInfo(spark,{id,peer}){
  const bot=spark.account(id)
  const contact=bot.fl.get(peer)
  const short=contact?.conv_short_id
  ensure(numberID(peer)&&id!==peer&&contact?.conv_id===buildConvID(id,peer)&&numberID(short),"请先同步有效的私信会话")
  const current=()=>spark.accounts.get(id)===bot&&spark.online(bot)&&bot.fl.get(peer)?.conv_short_id===short
  ensure(current(),"请检查当前账号连接")
  const dir=bot.adapter.uploadDir?.({bot})
  ensure(dir,"查询标识需要同机网关")
  const raw=JSON.parse(await readFile(path.join(dir,"cookie.json"),"utf8"))
  const login=Array.isArray(raw)?raw[0]:raw
  ensure(login?.uid===bot.uin && login.cookie,"无法核对网关登录账号")
  const url=new URL(queryPath,"https://api.amemv.com")
  url.search=new URLSearchParams({aid:"1128",version_code:"410401",conversation_short_id:short,
    need_pet_elf:"false",need_pet_space:"false"})
  ensure(current(),"会话已变更")
  const response=await fetch(url,{method:"GET",redirect:"error",signal:AbortSignal.timeout(12000),
    headers:{Cookie:login.cookie}})
  ensure(response.ok,"查询火花标识失败")
  const res=await response.json()
  ensure(current(),"会话已变更")
  if((res?.status_code??res?.BaseResp?.StatusCode??0)!==0)return {unavailable:true,reason:"无法核对火花标识"}
  const key=res.relation_cfg_v2?.relation_flame_info?.relation_key||res.relation_cfg?.relation_flame_info?.relation_key
  return {badge:relations.get(key)||""}
}
