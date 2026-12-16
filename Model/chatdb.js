import { createRequire } from "node:module"
import fs from "node:fs"
import path from "node:path"

// 消息表只存私信、群聊正文及展示所需字段，原始 PB、网关参数和登录信息不入库。
export class ChatDB {
  constructor(file) {
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite")
    fs.mkdirSync(path.dirname(file), { recursive:true, mode:0o700 })
    this.db = new DatabaseSync(file)
    if (process.platform !== "win32") fs.chmodSync(file,0o600)
    this.db.exec(`
      PRAGMA busy_timeout=3000;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS messages(
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        account TEXT NOT NULL, peer TEXT NOT NULL, mid TEXT, mine INTEGER NOT NULL,
        text TEXT NOT NULL, media TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL,
        UNIQUE(account,peer,mid)
      );
      CREATE INDEX IF NOT EXISTS conversation ON messages(account,peer,seq DESC);
    `)
    // 旧库的数字 peer 原样保留。群聊使用 g:群号，避免与相同数字的个人 UID 串线。
    if (!this.db.prepare("PRAGMA table_info(messages)").all().some(c => c.name === "sender"))
      this.db.exec("ALTER TABLE messages ADD COLUMN sender TEXT")
    this.insert = this.db.prepare(`INSERT INTO messages(account,peer,mid,mine,text,media,kind,at,sender)
      VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(account,peer,mid) DO NOTHING`)
    this.recent = this.db.prepare(`SELECT seq, mine, text, media, kind, at, sender FROM messages
      WHERE account=? AND peer=? AND seq<? ORDER BY seq DESC LIMIT 51`)
    this.asset = this.db.prepare("SELECT mid,kind,sender FROM messages WHERE account=? AND peer=? AND seq=?")
    this.contacts = this.db.prepare("SELECT DISTINCT peer FROM messages WHERE account=?")
    this.latest = this.db.prepare(`SELECT substr(text,1,60) AS text, at FROM messages
      WHERE account=? AND peer=? ORDER BY seq DESC LIMIT 1`)
  }
  record(id, peer, item) {
    const text = String(item.text || "")
    if (/^#?jp(?:副号验证码|验证码|设置|目录|登录|登陆|二维码|面板|续火面板)/i.test(text.trim()) ||
        /\/jumpbyte\/#|JumpByte 管理面板|[?&](?:access_token|token)=/i.test(text)) return
    this.insert.run(id,peer,item.mid ? String(item.mid) : null,Number(!!item.mine),
      text.slice(0,65536),item.media || "",item.kind || "text",Date.now(),item.sender || null)
  }
  list(id, peer, before) {
    const rows = this.recent.all(id,peer,Number.isSafeInteger(before) && before>0 ? before : Number.MAX_SAFE_INTEGER)
    return { messages:rows.slice(0,50).reverse(), more:rows.length>50 }
  }
  close() { this.db.close() }
}
