// batch.test.mjs 批量领取的判据测试。
//
// # 测什么
//
// 只测「判断」不测「网络」：claimAllAccounts 的所有外部依赖都是注入的，
// 所以每个用例都能给出确定的输入，不必碰真实上游。
//
// 三条必须守住的判断：
//
//	① 无缓存 → 先读上游，不能当成「0 项待领」
//	② unclaimed === 0 → 直接跳过，一个上游请求都不发
//	③ 单号失败 → 不中断整批，其余继续

import { test } from "node:test"
import assert from "node:assert/strict"
import { claimAllAccounts } from "../src/batch.mjs"

/** 造一个最小账号。 */
const acc = (uid, label = uid) => ({ uid, accountId: label })

/**
 * 造一套受控依赖。
 *
 * @param {object} spec
 * @param {Record<string, any>} spec.views        uid → 缓存视图（ = 无缓存）
 * @param {Record<string, any>} spec.refreshOut   uid → refresh 结果
 * @param {Record<string, any>} spec.claimOut     uid → claim 结果
 */
function harness(spec) {
  const views = { ...spec.views }
  const calls = { refresh: [], claim: [] }

  return {
    calls,
    opts: {
      view: (uid) => views[uid] ?? null,
      isBusy: () => false,
      withAccount: async (uid, fn) => {
        try {
          return { ok: true, result: await fn({ uid, session: {} }) }
        } catch (error) {
          return { ok: false, status: error?.status ?? 0, error: String(error?.message ?? error) }
        }
      },
      refresh: async ({ account }) => {
        calls.refresh.push(account.uid)
        const out = spec.refreshOut?.[account.uid]
        if (out instanceof Error) throw out
        if (typeof out === "function") return out(account, views)
        // 默认：读到之后写进视图
        if (out) views[account.uid] = out
        return { ok: true }
      },
      claim: async ({ account }) => {
        calls.claim.push(account.uid)
        const out = spec.claimOut?.[account.uid]
        if (out instanceof Error) throw out
        if (typeof out === "function") return out(account, views)
        if (out) views[account.uid] = out.view ?? views[account.uid]
        return out?.claim ?? { confirmed: ["a"], results: [], earnedDelta: 100, summary: "ok" }
      },
      log: () => {},
    },
  }
}

test("已领完的账号一个上游请求都不发", async () => {
  const h = harness({
    views: {
      u1: { unclaimed: 0, total: 10000, tasks: Array(8).fill({ done: true }) },
    },
  })
  const r = await claimAllAccounts({ ...h.opts, accounts: [acc("u1")] })

  assert.equal(h.calls.refresh.length, 0, "不该 refresh")
  assert.equal(h.calls.claim.length, 0, "不该 claim")
  assert.equal(r.items[0].outcome, "already")
  assert.match(r.summary, /已领完/)
})

test("无缓存的账号先读上游，再决定领不领", async () => {
  const h = harness({
    views: { u1: null },
    refreshOut: { u1: { unclaimed: 3, total: 10000, tasks: [] } },
  })
  const r = await claimAllAccounts({ ...h.opts, accounts: [acc("u1")] })

  assert.deepEqual(h.calls.refresh, ["u1"], "必须先 refresh")
  assert.deepEqual(h.calls.claim, ["u1"], "有未完成项才 claim")
  assert.equal(r.items[0].outcome, "claimed")
})

test("无缓存且读完发现已领完，跳过不 claim", async () => {
  const h = harness({
    views: { u1: null },
    refreshOut: { u1: { unclaimed: 0, total: 10000, tasks: Array(8).fill({ done: true }) } },
  })
  const r = await claimAllAccounts({ ...h.opts, accounts: [acc("u1")] })

  assert.deepEqual(h.calls.refresh, ["u1"])
  assert.deepEqual(h.calls.claim, [], "读完后已领完，不该 claim")
  assert.equal(r.items[0].outcome, "already")
})

test("一个号登录失效不中断整批", async () => {
  const h = harness({
    views: {
      u1: { unclaimed: 0, total: 10000, tasks: Array(8).fill({ done: true }) },
      u2: null,
      u3: { unclaimed: 2, total: 10000, tasks: [] },
    },
    refreshOut: {
      u2: Object.assign(new Error("登录已失效"), { status: 401 }),
    },
  })
  const r = await claimAllAccounts({
    ...h.opts,
    accounts: [acc("u1"), acc("u2"), acc("u3")],
  })

  assert.equal(r.items.length, 3)
  assert.equal(r.items[0].outcome, "already")
  assert.equal(r.items[1].outcome, "failed")
  assert.equal(r.items[1].detail, "登录失效")
  assert.equal(r.items[2].outcome, "claimed", "第三个号必须照常领取")
  assert.deepEqual(h.calls.claim, ["u3"])
})

test("正在领取的号标成 skipped，不排队", async () => {
  const h = harness({ views: { u1: { unclaimed: 3, total: 10000, tasks: [] } } })
  const r = await claimAllAccounts({
    ...h.opts,
    isBusy: (uid) => uid === "u1",
    accounts: [acc("u1")],
  })

  assert.equal(r.items[0].outcome, "skipped")
  assert.equal(h.calls.claim.length, 0)
})

test("部分成功记成 partial", async () => {
  const h = harness({
    views: { u1: { unclaimed: 2, total: 10000, tasks: [] } },
    claimOut: {
      u1: {
        claim: {
          confirmed: ["a"],
          results: [{ key: "a", status: "confirmed" }, { key: "b", status: "pending" }],
          earnedDelta: 500,
          summary: "1 项待确认",
        },
        view: { unclaimed: 1, total: 10500, tasks: [] },
      },
    },
  })
  const r = await claimAllAccounts({ ...h.opts, accounts: [acc("u1")] })

  assert.equal(r.items[0].outcome, "partial")
  assert.equal(r.items[0].claimedCount, 1)
  assert.equal(r.items[0].earnedDelta, 500)
})

test("totals 口径：touched 只算真正打上游的号", async () => {
  const h = harness({
    views: {
      u1: { unclaimed: 0, total: 10000, tasks: Array(8).fill({ done: true }) },
      u2: { unclaimed: 2, total: 10000, tasks: [] },
    },
  })
  const r = await claimAllAccounts({ ...h.opts, accounts: [acc("u1"), acc("u2")] })

  assert.equal(r.totals.total, 2)
  assert.equal(r.totals.already, 1)
  assert.equal(r.totals.touched, 1)
  assert.equal(r.totals.failed, 0)
})