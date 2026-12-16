/**
 * 插件自更新（`#jp更新` / `#jp强制更新`）
 *
 * 复用框架的 `plugins/other/update.js`：`#更新jumpbyte-plugin` 本来就能更新本插件，这里做的
 * 只是把那套逻辑绑到 `#jp` 前缀上，免得用户记插件目录叫什么。复用而非自己跑 git 是有意的 ——
 * 那个类已经处理了一堆边角：`Already up to date` 与真更新的区分、`divergent branches` 自动改
 * rebase 重试、合并冲突 / 鉴权失败 / 连不上远端的分类提示、更新日志按 commit 摘出来发合并
 * 转发、动了 `package.json` 就补一次装依赖。自己写一遍只会少掉其中几条。
 *
 * 单独一个文件而不是写在 index.js 里：那边是装配层（加载配置、注册适配器、声明指令），
 * 而且**index.js 不能导出普通函数** —— loader 的插件准入判据是 `if (!p?.prototype) return`
 * （lib/plugins/loader.js#151），函数声明有 prototype，于是会被 `new` 出来当插件用，
 * 随后 `collectTask(init.task…)` 读 `undefined.cron` 直接把整个插件的加载搞挂。
 */
import path from "node:path"
import { fileURLToPath } from "node:url"
import { config } from "./config.js"

/**
 * 本插件的目录名，框架的更新逻辑按 `plugins/<名字>/.git` 定位仓库。
 *
 * 现推而不写死字符串：用户可能把目录改成别的名字。用 `fileURLToPath(import.meta.url)`
 * 而不是 `import.meta.dirname` —— 后者要 Node 21+，而 TRSS 支持的下限更低。
 * 本文件在 `Model/` 下，所以要从它再上跳一层才是插件根目录。
 */
const HERE = path.dirname(fileURLToPath(import.meta.url))
export const PLUGIN_DIR = path.basename(path.join(HERE, ".."))

/**
 * 更新互斥锁。
 *
 * 与 index.js 里的 `deploying` 分开：两件事不冲突（一个动 `plugins/jumpbyte-plugin`，
 * 一个动 `data/jumpbyte`），共用一把锁只会让「正在编译网关」把 `#jp更新` 也挡掉。
 *
 * 挡不住框架的 `#全部更新` 同时 pull 同一个仓库 —— 那把锁在 `plugins/other/update.js` 的
 * 模块作用域里，外部拿不到；真撞上时 git 会因 `index.lock` 报错，由 `gitErr` 归类回显，
 * 不会损坏工作区。
 */
let updating = false

/**
 * 把文本里的 URL 凭证掩掉：`https://<token>@host/…` → `https://host/…`
 *
 * 框架 `update.js` 的 `gitErr` 会把 git 报错原文回显，而 git 在「无法访问」「鉴权失败」
 * 这类错误里会打出完整 remote URL —— 用 `https://<token>@gitee.com/…` 形式 clone 的仓库，
 * 那串凭证就跟着进了聊天记录。更新日志那条框架自己 hide 过（`getRemoteUrl` 的 hide 参数），
 * 这里补的是错误分支与其它一切回显。
 *
 * 只认 `scheme://…@` 这一种形态，所以 `git@github.com:foo/bar` 这类 ssh 地址与正文里的
 * `@` 都不受影响。合并转发（`{type:"node", data}`）要下钻一层 —— 更新日志就是那个形态；
 * 其余对象（Buffer、segment）原样放过，免得把二维码之类的东西改坏。
 *
 * 导出是为了让冒烟测试够得着：漏一种形态不会报错，只会静静把 token 发进聊天记录。
 */
export function maskCred(msg) {
  if (typeof msg === "string") return msg.replace(/(\w+:\/\/)[^/@\s]+@/g, "$1")
  if (Array.isArray(msg)) return msg.map(maskCred)
  if (msg?.type === "node") return { ...msg, data: maskCred(msg.data) }
  if (msg?.message !== undefined) return { ...msg, message: maskCred(msg.message) }
  return msg
}

/**
 * 更新本插件。
 *
 * @param {object} e Yunzai 消息事件（要用它的 reply / isMaster / logFnc）
 * @param {(msg: any) => any} reply 回复函数，由调用方给（`this.reply`，带引用回复）
 * @returns {Promise<boolean>} 一律 true —— 失败已由框架回显给用户，返回 false 会让 loader
 *   认为「本条没处理」而继续拿这句话去试后面的插件
 */
export async function updatePlugin(e, reply) {
  if (updating) {
    await reply("上一次插件更新还在进行中，请等它结束")
    return true
  }
  updating = true
  try {
    // 动态 import 而不是顶层静态导入：`plugins/other/` 属于框架自带插件，用户可能删掉、
    // 或换个 Yunzai 分支后路径不在了。顶层导入失败会让整个模块加载失败 —— 适配器随之
    // 注册不上，抖音号彻底不可用。放在这里，最坏也只是这一条指令报错。
    const { update } = await import("../../other/update.js")

    const force = /强制/.test(e.msg)
    // 借壳而不是自己拼 git 命令：要它的 reply / isMaster / logFnc，但 msg 得换成框架认的写法。
    // 它用 `msg.replace(/#(安?静)?(强制)?更新(日志)?/, "")` 取插件名、用 `includes("强制")`
    // 判要不要 reset —— 喂 `#jp更新` 进去会得到插件名 `jp`，找不到仓库直接 return false，
    // 表现为机器人装死。所以按用户是否说了「强制」重新拼一条。
    const proxy = Object.assign(Object.create(e), {
      msg: `#${force ? "强制" : ""}更新${PLUGIN_DIR}`,
      reply: msg => reply(maskCred(msg)),
    })
    const up = Object.assign(new update(), { e: proxy })

    // 必须先过 getPlugin：它既验 `plugins/<名字>/.git` 存在，也把 typeName 设成插件名 ——
    // 不走这步直接 runUpdate，回复会是「开始更新 TRSS-Yunzai」（typeName 的默认值），
    // 用户会以为在更新整个框架。
    const dir = await up.getPlugin(PLUGIN_DIR)
    if (dir === false) {
      await reply(
        [
          `plugins/${PLUGIN_DIR} 里没有 .git，更新不了 —— 多半是下载压缩包解压装的。`,
          "照 README 用 git clone 重装一次即可：配置在 config/jumpbyte.yaml、",
          "网关与登录状态在 data/jumpbyte，两者都在 plugins 之外，重装不会丢。",
        ].join("\n"),
      )
      return true
    }

    // runUpdate 而不是 update()：后者不给用户任何提示就直接重启。这里要先把「更新了什么、
    // 即将重启」说清楚再动手 —— 重启会断掉这台 Yunzai 上**所有**适配器，用户至少该知道
    // 是哪条指令引发的。
    const ok = await up.runUpdate(dir)
    if (!ok || !up.isUp) return true

    // 依赖变了要补装。本插件目前零依赖，但 package.json 以后可能加东西
    if (up.isPkgUp) await up.updatePackage()

    if (config.update_restart === false) {
      await reply(
        [
          "插件已更新。本插件目录含 index.js，按框架规则不注册热重载，需要重启才生效。",
          "发 #重启 即可（会重连所有适配器，抖音号断开重连一次，网关进程不受影响）。",
          "（想让 #jp更新 自动重启：把 config/jumpbyte.yaml 的 update_restart 改成 true）",
        ].join("\n"),
      )
      return true
    }

    await reply("插件已更新，正在重启 Yunzai 使其生效…")
    await restartBot(e)
    return true
  } catch (err) {
    Bot.makeLog("error", ["更新插件出错", err], "JumpByte")
    await reply(maskCred(`更新插件出错：${err.message}`))
    return true
  } finally {
    updating = false
  }
}

/**
 * 重启 Yunzai。
 *
 * 复用框架的 `plugins/other/restart.js`：它把「谁发的指令、在哪个会话」写进 redis，起来后
 * 回一句「重启成功，用时 X」到原来那个会话。自己调 `Bot.restart()` 拿不到这个 —— 用户会
 * 看到机器人静默消失几十秒，不知道是重启完了还是崩了。
 *
 * 同样走动态 import（理由见上面 update 那处）。它失败不该让「更新成功」这件事也变成报错，
 * 所以只 warn 并提示手动重启。
 *
 * @param {object} e 原始事件，Restart 要用它的 group_id / user_id / self_id 记回话目标
 */
async function restartBot(e) {
  try {
    const { Restart } = await import("../../other/restart.js")
    // 框架的 restart() 内部会 await set() 写 redis 再换进程，所以这里 await 到位
    await new Restart(e).restart()
  } catch (err) {
    Bot.makeLog("error", ["自动重启失败，请手动 #重启", err], "JumpByte")
  }
}
