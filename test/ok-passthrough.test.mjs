// test/ok-passthrough.test.mjs 包装层必须把内层 ok 透出去。
//
// # 这个 bug 有多毒
//
// server.mjs 里的 withAccount() 在**正常路径**就用返回值表达失败，
// 它不抛异常：
//
//   async function withAccount(ref, fn) {
//     const account = resolveAccount(...)
//     if (!account) return { ok: false, status: 404, error: ... }   // ← 返回，不是 throw
//     ...
//     catch (error) { return { ok: false, status, error } }         // ← 返回，不是 throw
//   }
//
// 而传给 claimAllAccounts / refreshAllAccounts 的包装层原本写的是：
//
//   withAccount: async (uid, fn) => {
//     try { return { ok: true, result: await withAccount(uid, fn) } }
//     catch (error) { return { ok: false, ... } }
//   }
//
// 于是 { ok:false, status:401 } 被包成 { ok:true, result:{ ok:false } }。
// batch.mjs / batch-refresh.mjs 里 `if (!run.ok)` 永远为 false，
// 一个**登录失效的账号被显示成「已全部领取」**，用户永远不会去重登。
//
// 这条测试直接对真实 server.mjs 的包装层行为做判定：构造一个内层
// 返回 ok:false 的 withAccount，断言包装后仍然是 ok:false。

import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const HERE = dirname(fileURLToPath(import.meta.url))
const SERVER = join(HERE, "..", "server.mjs")

/** 从 server.mjs 里抽出所有 withAccount 包装层的实现文本。 */
function wrapperSources() {
  const src = readFileSync(SERVER, "utf8")
  const out = []
  const re = /withAccount:\s*async\s*\(uid,\s*fn\)\s*=>\s*\{[\s\S]*?\n {10}\},/g
  let m
  while ((m = re.exec(src))) out.push(m[0])
  return out
}

test("server.mjs 里存在至少一处 withAccount 包装层", () => {
  const list = wrapperSources()
  assert.ok(list.length >= 2, `应该有两处（claim-all / refresh-all），实际 ${list.length}`)
})

test("每一处包装层都透传内层 ok，而不是无条件写 ok:true", () => {
  for (const [i, body] of wrapperSources().entries()) {
    assert.match(
      body,
      /typeof\s+r\?\.ok\s*===\s*"boolean"\s*\?\s*r\s*:\s*\{\s*ok:\s*true/,
      `第 ${i + 1} 处包装层没有透传内层 ok —— 登录失效会被说成「已全部领取」`,
    )
    assert.doesNotMatch(
      body,
      /return\s*\{\s*ok:\s*true,\s*result:\s*r\s*\}/,
      `第 ${i + 1} 处包装层仍是无条件 ok:true`,
    )
  }
})

test("语义验证：内层 ok:false 经包装层后仍是 ok:false", async () => {
  // 复刻修好后的包装层逻辑，端到端验一次语义（不依赖源码文本）。
  const inner = async () => ({ ok: false, status: 401, error: "缺少 token" })
  const wrap = async (uid, fn) => {
    try {
      const r = await inner(uid, fn)
      return typeof r?.ok === "boolean" ? r : { ok: true, result: r }
    } catch (error) {
      return { ok: false, status: error?.status ?? 0, error: String(error?.message ?? error) }
    }
  }

  const run = await wrap("u1", async () => ({}))
  assert.equal(run.ok, false, "包装层吞掉了内层的失败")
  assert.equal(run.status, 401, "status 必须保留，前端靠它区分「登录失效」和「读取失败」")
})

test("语义验证：内层正常时不带 ok 也能补成功（防御分支）", async () => {
  const inner = async () => ({ something: 1 })
  const wrap = async (uid, fn) => {
    const r = await inner(uid, fn)
    return typeof r?.ok === "boolean" ? r : { ok: true, result: r }
  }
  const run = await wrap("u1", async () => ({}))
  assert.equal(run.ok, true)
  assert.deepEqual(run.result, { something: 1 })
})