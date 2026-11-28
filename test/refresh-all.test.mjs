// refresh-all.test.mjs 「全部刷新」的判据。
//
// # 与 batch.test.mjs 的本质区别
//
// claim-all 会**跳过**已领完的号；refresh-all 必须**每个号都读**。
// 这条差异是这次 bug 的核心：如果两者共用一套逻辑，「全部刷新」
// 就会漏掉用户最想确认的那批（已领完的号）。

import { test } from "node:test"
import assert from "node:assert/strict"
import { refreshAllAccounts } from "../src/batch-refresh.mjs"

const acc = (uid, label = uid) => ({ uid, accountId: label })

function harness(spec) {
  const views = { ...spec.views }
  const calls = { read: [] }

  return {
    calls,
    opts: {
      view: (uid) => views[uid] ?? null,
      withAccount: async (uid, fn) => {
        try {
          return { ok: true, result: await fn({ uid, session: {} }) }
        } catch (error) {
          return { ok: false, status: error?.status ?? 0, error: String(error?.message ?? error) }
        }
      },
      read: async ({ account }) => {
        calls.read.push(account.uid)
        const out = spec.readOut?.[account.uid]
        if (out instanceof Error) throw out
        if (out) views[account.uid] = out
        return { ok: true }
      },
      log: () => {},
    },
  }
}

test("已领完的账号也必须读 —— 这正是与 claim-all 的区别", async () => {
  const h = harness({
    views: { u1: { unclaimed: 0, earned: 10000, total: 10000, tasks: Array(8).fill({ done: true }) } },
  })
  const r = await refreshAllAccounts({ ...h.opts, accounts: [acc("u1")] })

  assert.deepEqual(h.calls.read, ["u1"], "已领完也要读")
  assert.equal(r.items[0].outcome, "read")
  assert.equal(r.items[0].unclaimed, 0)
  assert.equal(r.items[0].detail, "已全部领取")
})

test("全部账号都被读到，一个不落", async () => {
  const h = harness({
    views: {
      u1: { unclaimed: 0, earned: 10000, total: 10000, tasks: [] },
      u2: { unclaimed: 3, earned: 5000, total: 10000, tasks: [] },
      u3: { unclaimed: 8, earned: 0, total: 10000, tasks: [] },
    },
  })
  const r = await refreshAllAccounts({
    ...h.opts,
    accounts: [acc("u1"), acc("u2"), acc("u3")],
  })

  assert.deepEqual(h.calls.read, ["u1", "u2", "u3"], "三个号按顺序全读")
  assert.equal(r.totals.read, 3)
  assert.equal(r.totals.pending, 2)
  assert.equal(r.totals.total, 3)
})

test("单个号失败不影响其他号", async () => {
  const h = harness({
    views: {
      u1: { unclaimed: 0, earned: 10000, total: 10000, tasks: [] },
      u2: { unclaimed: 0, earned: 0, total: 10000, tasks: [] },
    },
    readOut: { u1: Object.assign(new Error("登录失效"), { status: 401 }) },
  })
  const r = await refreshAllAccounts({ ...h.opts, accounts: [acc("u1"), acc("u2")] })

  assert.equal(r.items[0].outcome, "failed")
  assert.equal(r.items[0].detail, "登录失效")
  assert.equal(r.items[1].outcome, "read", "第二个号照常读")
  assert.deepEqual(h.calls.read, ["u1", "u2"])
})

test("summary 讲清读了多少、几个待领", async () => {
  const h = harness({
    views: {
      u1: { unclaimed: 0, earned: 10000, total: 10000, tasks: [] },
      u2: { unclaimed: 2, earned: 8000, total: 10000, tasks: [] },
    },
  })
  const r = await refreshAllAccounts({ ...h.opts, accounts: [acc("u1"), acc("u2")] })

  assert.match(r.summary, /已读 2 个账号/)
  assert.match(r.summary, /1 个号有未完成项/)
})