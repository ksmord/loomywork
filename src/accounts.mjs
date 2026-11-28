// accounts.mjs 读 magpie 已经登录好的 Loomy 账号。
//
// # 为什么不自己登录
//
// 这个插件**刻意不实现登录**：登录已经在 magpie 的 loomy provider 插件里
// 做过了，账号也已经在 `plugin-auth.json` 里。再写一套短信登录等于把同一
// 件事做两遍，还会让「哪个号是哪个号」在两处说法不一致。
//
// # ⚠ 这是钻实现细节
//
// `plugin-auth.json` 的格式**不在 magpie 的插件契约里**。所以这里的
// 全部读取都遵循一条规则：**读不懂就当没有账号**，绝不让侧边页整页报错。
// 一个坏掉的 JSON 不应该让人看不到自己的任务进度。
//
// # 键形态
//
//	loomy            单账号
//	loomy#ab12cd34   多账号（后缀是 session 的短指纹）
//
// 凭证有两种写法，都要认：`oauth` 的 `access`，以及早期写法的 `api` + `key`。

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { PROVIDER } from "./constants.mjs"

/**
 * 从 session 推一个稳定短 id。
 *
 * 用途只有一个：界面上区分两个账号。**不参与鉴权、不参与路由**，
 * 所以用非加密哈希（FNV-1a）足够，也不必担心泄漏。
 */
export function deriveUID(session) {
  let hash = 0x811c9dc5
  for (let i = 0; i < session.length; i += 1) {
    hash ^= session.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, "0")
}

/** 手机号打码：138****8000。已经打码过的原样返回，绝不打第二次。 */
export function maskPhone(phone) {
  const text = String(phone ?? "").trim()
  if (!text) return ""
  // 已经是 138****8000 这种形态：原样返回。
  if (text.includes("*")) return text
  if (!/^\d{11}$/.test(text)) return text
  return `${text.slice(0, 3)}****${text.slice(7)}`
}

/**
 * @typedef {object} LoomyAccount
 * @property {string} key        plugin-auth.json 里的原始键（loomy / loomy#xxx）
 * @property {string} session    上游 session（**不要**下发到页面）
 * @property {string} uid
 * @property {string} accountId
 * @property {string} nickname
 * @property {string} phone      已打码
 * @property {boolean|null} firstLogin
 */

/**
 * 读全部 Loomy 账号。
 *
 * @param {string} configDir
 * @returns {LoomyAccount[]}
 */
export function readAccounts(configDir) {
  if (!configDir) return []
  const file = join(configDir, "plugin-auth.json")
  if (!existsSync(file)) return []

  /** @type {any} */
  let all
  try {
    all = JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return []
  }
  if (!all || typeof all !== "object") return []

  /** @type {LoomyAccount[]} */
  const out = []
  for (const [key, value] of Object.entries(all)) {
    if (key !== PROVIDER && !key.startsWith(`${PROVIDER}#`)) continue
    const v = /** @type {any} */ (value)
    const session = String(v?.access ?? v?.key ?? "").trim()
    if (!session) continue

    // ⚠ 字段位置实测（2026-11-28）：magpie 写的是**顶层**，
    // 不是 `metadata` 里面：
    //   { type, refresh, access, expires, accountId, uid, phone,
    //     dailyQuota, dailyCycleDate }
    // 早期版本/别的插件可能塞进 metadata，所以两处都认。
    const meta = v?.metadata ?? {}
    const accountId = String(v?.accountId ?? meta.accountId ?? "").trim()
    const uidRaw = String(v?.uid ?? meta.uid ?? "").trim()
    const phoneRaw = String(v?.phone ?? meta.phone ?? "").trim()

    out.push({
      key,
      session,
      uid: uidRaw || deriveUID(session),
      accountId,
      // nickname 上游没给，就用打码账号本身 —— 界面总要有个能读的名字。
      nickname: String(v?.nickname ?? meta.nickname ?? accountId ?? "").trim(),
      phone: maskPhone(phoneRaw || accountId),
      firstLogin: typeof (v?.firstLogin ?? meta.firstLogin) === "boolean"
        ? (v.firstLogin ?? meta.firstLogin)
        : null,
    })
  }

  // 稳定排序：多账号时刷新按钮的顺序不该每次都变。
  out.sort((a, b) => a.key.localeCompare(b.key))
  return out
}

/**
 * 把页面/接口传来的账号指代（uid / accountId / 手机号 / 键名）解析成账号。
 *
 * # 为什么要认这么多种指代
 *
 * 界面上人看到的是昵称和打码手机号，接口里传的可能是 uid，
 * 排障时人又会直接说「那个 138 的号」。全部认掉，比要求调用方
 * 知道内部 id 要合理。
 *
 * @param {LoomyAccount[]} accounts
 * @param {string} [ref]
 * @returns {LoomyAccount|null}
 */
export function resolveAccount(accounts, ref) {
  const want = String(ref ?? "").trim()
  if (!accounts.length) return null
  if (!want) return accounts[0]
  return (
    accounts.find((a) => a.uid === want) ??
    accounts.find((a) => a.accountId === want) ??
    accounts.find((a) => a.key === want) ??
    accounts.find((a) => a.phone === want || a.nickname === want) ??
    null
  )
}

/**
 * 下发给页面的形态 —— **不含 session**。
 *
 * 页面在自己的 origin 里跑，但没有任何理由让它拿到能直接打上游的凭证；
 * 需要请求上游时一律走服务端接口。
 */
export function publicAccount(a) {
  return {
    uid: a.uid,
    accountId: a.accountId,
    nickname: a.nickname,
    phone: a.phone,
    firstLogin: a.firstLogin,
  }
}