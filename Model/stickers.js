import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { cdn, ensure, InputError } from "./spark.js"

const MB=1024*1024
const digest=value=>createHash("sha256").update(value).digest("hex")
const label=s=>Array.from(String(s||"表情").replace(/^\[表情:(.*)\]$/u,"$1").replace(/\p{Cc}/gu," ")).slice(0,40).join("")
const expired=url=>{
  if(!url)return true
  const t=Number(new URL(url).searchParams.get("x-expires"))
  return t>0 && t*1000<Date.now()+30000
}
async function readBody(res,limit){
  ensure(res.ok && res.body,"资源暂时不可用")
  const chunks=[]
  let n=0
  for await(const chunk of res.body){
    n+=chunk.length
    ensure(n<=limit,"资源过大，收藏图片最大 5 MiB")
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

// 只读取当前账号自己的自定义表情页，绝不把推荐页或空的拒绝响应当作收藏。
export async function cloudPages(get){
  const items=new Map()
  const cursors=new Set()
  let cursor="0"
  for(let i=0;i<20;i++){
    ensure(!cursors.has(cursor),"抖音收藏分页重复，保留上次结果")
    cursors.add(cursor)
    const data=await get(cursor)
    const page=data?.custom_sticker_page_list
    ensure(data?.status_code===0 && Array.isArray(page?.resources),
      "抖音未返回收藏列表，已保留上次结果。可用面板收藏或最近表情。")
    for(const r of page.resources){
      const urls=[r?.animate_url,r?.static_url].flatMap(u=>Array.isArray(u?.url_list)?u.url_list:[])
      const url=urls.map(cdn).find(Boolean)
      if(!url)continue
      const key="c"+digest(String(r.id_str||new URL(url).pathname))
      items.set(key,{key,url,name:label(r.display_name),width:r.width,height:r.height,type:r.animate_type||r.static_type})
    }
    const next=String(page.next_cursor??"")
    if(page.is_completed===true || page.is_completed===1 ||
       (page.is_completed==null && (!next||next==="0"))){
      ensure(items.size||(!page.resources.length&&!Number(page.total_counts)),"抖音没有返回可用的表情图片")
      ensure(!Number(page.total_counts)||items.size>=Number(page.total_counts),"抖音未返回完整收藏，保留上次结果")
      return [...items.values()]
    }
    ensure(/^\d{1,20}$/.test(next)&&next!==cursor,"抖音收藏分页不完整，保留上次结果")
    cursor=next
  }
  throw new InputError("抖音收藏分页过多，保留上次结果")
}
async function readCloud(bot,id){
  const dir=bot.adapter.uploadDir?.({bot})
  ensure(dir,"读取抖音收藏需要同机网关")
  const raw=JSON.parse(await fs.readFile(path.join(dir,"cookie.json"),"utf8"))
  const account=Array.isArray(raw)?raw[0]:raw
  ensure(account?.uid===id && account.cookie,"无法核对当前账号的网关登录信息")
  return cloudPages(async cursor=>{
    const url=new URL("https://www-hj.douyin.com/aweme/v1/web/im/resource/list/aggregation/")
    url.search=new URLSearchParams({aid:"6383",device_platform:"webapp",scenes:"CUSTOM_STICKER_PAGE",custom_cursor:cursor,custom_limit:"50"})
    const res=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(10000),
      headers:{Cookie:account.cookie,Referer:"https://www.douyin.com/","User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"}})
    const text=(await readBody(res,4*MB)).toString()
    try{return JSON.parse(text)}catch{return null}
  })
}

export class Stickers {
  constructor(spark,cloud=readCloud){
    this.spark=spark
    this.cloud=cloud
    this.db=spark.chat.db
    this.jobs=new Set()
    this.db.exec(`CREATE TABLE IF NOT EXISTS panel_stickers(
      account TEXT NOT NULL, key TEXT NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL,
      image BLOB, thumb BLOB, meta TEXT NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY(account,key))`)
  }
  list(id){
    const rows=this.db.prepare("SELECT key,name,url,at FROM panel_stickers WHERE account=? ORDER BY at DESC").all(id)
    const saved=[],cloud=[]
    for(const r of rows){
      const local=r.key.startsWith("l")
      ;(local?saved:cloud).push({key:r.key,name:r.name,native:!expired(r.url),url:local?"":r.url})
    }
    const recent=[]
    const seen=new Set()
    for(const m of this.db.prepare(`SELECT seq,text,media FROM messages WHERE account=? AND kind='image' AND media<>'' ORDER BY seq DESC LIMIT 300`).all(id)){
      const url=cdn(m.media)
      if(!url||expired(url))continue
      const key=new URL(url).pathname
      if(seen.has(key))continue
      seen.add(key)
      recent.push({key:"r"+m.seq,name:label(m.text),url,native:true})
      if(recent.length>=60)break
    }
    return {saved,cloud,recent}
  }
  async sync(id){
    const bot=this.spark.account(id)
    ensure(this.spark.online(bot),"请先连接当前账号")
    ensure(!this.jobs.has(id),"收藏同步中")
    this.jobs.add(id)
    try{
      const items=await this.cloud(bot,id)
      ensure(bot===this.spark.account(id),"账号已切换")
      this.db.exec("BEGIN IMMEDIATE")
      try{
        this.db.prepare("DELETE FROM panel_stickers WHERE account=? AND image IS NULL").run(id)
        const add=this.db.prepare("INSERT INTO panel_stickers(account,key,name,url,meta,at) VALUES(?,?,?,?,?,?)")
        const now=Date.now()
        items.forEach((s,i)=>add.run(id,s.key,s.name,s.url,JSON.stringify({width:s.width,height:s.height,type:s.type}),now-i))
        this.db.exec("COMMIT")
      }catch(err){this.db.exec("ROLLBACK");throw err}
      return this.list(id)
    }catch(err){
      if(err instanceof InputError)throw err
      throw new InputError("暂时无法读取抖音收藏，已保留上次结果")
    }finally{this.jobs.delete(id)}
  }
  get(id,key){
    ensure(typeof key==="string"&&/^(?:[lc][a-f0-9]{64}|r\d{1,16})$/.test(key))
    if(key.startsWith("r")){
      const row=this.list(id).recent.find(s=>s.key===key)
      ensure(row,"最近表情已变化，请重新打开")
      return row
    }
    const row=this.db.prepare("SELECT name,url,image,meta FROM panel_stickers WHERE account=? AND key=?").get(id,key)
    ensure(row,"表情不存在，请刷新")
    return {...row,...JSON.parse(row.meta)}
  }
  thumb(id,key){
    ensure(typeof key==="string"&&key.startsWith("l"))
    const row=this.db.prepare("SELECT thumb FROM panel_stickers WHERE account=? AND key=?").get(id,key)
    ensure(row?.thumb,"找不到图片")
    return Buffer.from(row.thumb)
  }
  remove(id,key){
    ensure(typeof key==="string"&&key.startsWith("l"),"只能移除面板收藏")
    this.db.prepare("DELETE FROM panel_stickers WHERE account=? AND key=?").run(id,key)
    return this.list(id)
  }
  async save(id,{peer,seq,key},bytes){
    let url="",name="图片"
    if(!bytes && key){
      const row=this.get(id,key)
      ensure(!row.image,"已在面板收藏中")
      url=cdn(row.url);name=row.name
    }else if(!bytes){
      ensure(typeof peer==="string" && Number.isSafeInteger(seq))
      const row=this.db.prepare("SELECT media,text FROM messages WHERE account=? AND peer=? AND seq=? AND kind='image'").get(id,peer,seq)
      ensure(row,"当前会话没有这张图片")
      url=cdn(row.media)
      if(url)name=label(row.text)
      else bytes=(await this.spark.media(id,peer,seq)).body
    }
    if(url){
      ensure(!expired(url),"原表情链接已过期")
      try{
        const res=await fetch(url,{signal:AbortSignal.timeout(12000),redirect:"error"})
        bytes=await readBody(res,5*MB)
      }catch{throw new InputError("原表情下载失败或超过 5 MiB")}
    }
    ensure(bytes?.length && bytes.length<=5*MB,"收藏图片最大 5 MiB")
    const local="l"+digest(bytes)
    const sharp=(await import("sharp")).default
    const img=sharp(bytes,{limitInputPixels:16000000})
    const meta=await img.metadata().catch(()=>{throw new InputError("无法识别图片，请选择 PNG、JPEG、GIF 或 WebP")})
    ensure(["png","jpeg","gif","webp"].includes(meta.format),"仅支持 PNG、JPEG、GIF 或 WebP")
    const thumb=await img.resize(144,144,{fit:"inside",withoutEnlargement:true}).webp({quality:78}).toBuffer()
    const usage=this.db.prepare("SELECT count(*) AS n,coalesce(sum(length(image)),0) AS used FROM panel_stickers WHERE account=? AND image IS NOT NULL AND key<>?").get(id,local)
    ensure(usage.n<200 && usage.used+bytes.length<=64*MB,"每个账号最多收藏 200 张、共 64 MiB，请先移除部分图片")
    const info=JSON.stringify({width:meta.width,height:meta.pageHeight||meta.height,type:meta.format})
    this.db.prepare(`INSERT INTO panel_stickers VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(account,key) DO UPDATE SET
      at=excluded.at, url=coalesce(nullif(excluded.url,''),panel_stickers.url),
      name=CASE WHEN excluded.url='' THEN panel_stickers.name ELSE excluded.name END`)
      .run(id,local,name,url,bytes,thumb,info,Date.now())
    return this.list(id)
  }
  payload(id,key){
    const s=this.get(id,key)
    if(s.url && cdn(s.url) && !expired(s.url)){
      const dim=x=>Number.isInteger(x)&&x>0&&x<=8192?x:100
      const type=["png","gif","jpeg","jpg","webp"].includes(s.type)?s.type:"png"
      return {mode:"sticker",file:{url:s.url,name:s.name,options:{width:dim(s.width),height:dim(s.height),image_type:type}}}
    }
    ensure(s.image,"链接已过期，请重新同步")
    return {mode:"image",file:Buffer.from(s.image)}
  }
}
