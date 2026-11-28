// route-parity.test.mjs 前端 ROUTE 表与后端路由必须一一对应。
//
// # 为什么需要这条
//
// 「全部刷新」「全部领取」点了报「连不上本机服务」的真因：
// 前端 ROUTE 表里只有 accounts / refresh / first-login / claim 四项，
// 没有 claim-all 和 refresh-all。于是 endpoint("refresh-all") 拼出
// `undefined`，`<script src="undefined">` 加载失败 → onerror →
// 界面报「连不上本机服务」。
//
// 这个错在后端单元测试里抓不到（服务端路由是好的），只有真点才炸。
//
// # 两个白名单
//
// ALIAS  前端键名与路径不一致的例外：firstLogin → api/first-login
// SERVER_ONLY  后端有、前端不必调的路由：health（探活）、tasks（全量任务）

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const APP = new URL("../page/assets/app.js", import.meta.url)
const SERVER = new URL("../server.mjs", import.meta.url)

/** 键名 → 路径片段 允许不同的已知例外。 */
const ALIAS = { firstLogin: "first-login" }

/** 后端有、前端刻意不用的路由。 */
const SERVER_ONLY = new Set(["health", "tasks"])

/** 从 app.js 取出 ROUTE 表的键和原文。 */
function frontendRoutes() {
  const src = readFileSync(APP, "utf8")
  const m = src.match(/const ROUTE = \{([\s\S]*?)\n\};/)
  assert.ok(m, "未找到 ROUTE 表")

  /** @type {string[]} */
  const keys = []
  for (const line of m[1].split("\n")) {
    const t = line.trim()
    if (!t || t.startsWith("//")) continue
    const km = t.match(/^(?:"([^"]+)"|([A-Za-z0-9_]+))\s*:/)
    if (km) keys.push(km[1] ?? km[2])
  }
  return { keys, body: m[1] }
}

/** 取某个键映射到的路径片段。 */
function pathOf(body, key) {
  const re = new RegExp(`(?:"${key}"|\\b${key})\\s*:\\s*"api/([^"]+)"`)
  const m = body.match(re)
  return m ? m[1] : null
}

/** 从 server.mjs 取出所有 /api/xxx 路由名。 */
function backendRoutes() {
  const src = readFileSync(SERVER, "utf8")
  const out = new Set()
  for (const m of src.matchAll(/path === "\/api\/([a-z0-9-]+)"/g)) out.add(m[1])
  return out
}

test("前端 ROUTE 覆盖后端所有可调路由", () => {
  const { keys, body } = frontendRoutes()
  const back = backendRoutes()

  assert.ok(back.size > 0, "后端没解析出路由，正则可能失效")

  const reachable = new Set()
  for (const k of keys) {
    const p = pathOf(body, k)
    if (p) reachable.add(p)
  }

  const missing = [...back]
    .filter((name) => !SERVER_ONLY.has(name))
    .filter((name) => !reachable.has(name))
    .sort()

  assert.deepEqual(
    missing,
    [],
    `前端 ROUTE 打不到：${missing.join(", ")} —— 点了会报「连不上本机服务」`,
  )
})

test("前端 ROUTE 每一项都有对应后端路由", () => {
  const { keys, body } = frontendRoutes()
  const back = backendRoutes()

  const orphan = keys.filter((k) => {
    const p = pathOf(body, k)
    return !p || !back.has(p)
  })
  assert.deepEqual(orphan, [], `前端有、后端没有：${orphan.join(", ")}`)
})

test("关键路由必须在表里（claim-all / refresh-all 曾经漏过）", () => {
  const { keys } = frontendRoutes()
  for (const name of ["accounts", "refresh", "claim", "claim-all", "refresh-all"]) {
    assert.ok(keys.includes(name), `ROUTE 缺 ${name}`)
  }
})

test("键名与路径一致，已知例外按白名单放行", () => {
  const { keys, body } = frontendRoutes()
  for (const key of keys) {
    const p = pathOf(body, key)
    assert.ok(p, `未找到 ${key} 的路径`)
    const expected = ALIAS[key] ?? key
    assert.equal(p, expected, `${key} 映射到 api/${p}，期望 api/${expected}`)
  }
})

test("路径不能以 / 开头，也不能是绝对地址（要靠 bridge 相对取）", () => {
  const { keys, body } = frontendRoutes()
  for (const key of keys) {
    const m = body.match(new RegExp(`(?:"${key}"|\\b${key})\\s*:\\s*"([^"]+)"`))
    assert.ok(m)
    assert.ok(!m[1].startsWith("/"), `${key} 不能以 / 开头：${m[1]}`)
    assert.ok(!/^https?:/.test(m[1]), `${key} 不能是绝对地址：${m[1]}`)
  }
})
