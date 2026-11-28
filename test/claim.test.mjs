// test/claim.test.mjs 领取判据。
//
// # 这组测试的依据是**实测响应**，不是猜的
//
// 2026-11-28 打真号拿到的原始响应：
//   {"code":"000000","desc":"成功","data":{
//     "tasks":{"configure_remote":true,...8项...},
//     "earned":10000,"total":10000}}
//
// 关键结论：`earned` 是 tasks 的**派生值**（∑ 已完成任务分值），
// 不是账本余额。所以「积分增量」不能当第二证据用 —— 它和状态迁移
// 是同一份数据。Loomy-Daily 里的双回读在这条上游上无法成立。
//
// 判据因此是单条：before.done=false → after.done=true 即成功。

import test from "node:test"
import assert from "node:assert/strict"

import { claimTasks } from "../src/claim.mjs"

const ALL_KEYS = [
  "first_message", "pick_skill", "generate_ppt", "set_schedule",
  "install_skill", "configure_remote", "create_soul", "share_soul",
]

const PTS = {
  first_message: 500, pick_skill: 1000, generate_ppt: 1500, set_schedule: 1000,
  install_skill: 1500, configure_remote: 1000, create_soul: 1500, share_soul: 2000,
}

/** 按 tasks 真算 earned —— 复刻上游的真实算法。 */
function earnedOf(tasks) {
  let sum = 0
  for (const [k, v] of Object.entries(tasks)) if (v === true) sum += PTS[k] ?? 0
  return sum
}

/** 剧本化 fetch 桩：第 n 次 GET 返回第 n 份 tasks。earned 由 tasks 推导。 */
function scriptedFetch(opts = {}) {
  let getStep = 0
  const calls = []
  const fn = async (url, init) => {
    const isComplete = String(url).includes("/complete")
    calls.push({ url, init })
    if (isComplete) {
      const key = JSON.parse(init.body).key
      const status = opts.completeStatus ? opts.completeStatus(key, getStep) : 200
      const reply = opts.completeOf
        ? opts.completeOf(key, getStep)
        : { code: "000000", data: { alreadyCompleted: false } }
      return { status, json: async () => reply }
    }
    getStep += 1
    const tasks = opts.tasksOf(getStep) ?? {}
    const data = opts.omitEarned ? { tasks } : { tasks, earned: earnedOf(tasks), total: 10000 }
    return { status: 200, json: async () => ({ code: "000000", data }) }
  }
  fn.calls = calls
  return fn
}

const base = { baseUrl: "https://example.test", session: "SESS" }

test("状态从 false 变 true → confirmed", async () => {
  const f = scriptedFetch({ tasksOf: (s) => (s === 1 ? {} : { share_soul: true }) })
  const out = await claimTasks({ ...base, fetchImpl: f, keys: ["share_soul"] })
  assert.equal(out.confirmed.length, 1)
  assert.equal(out.results[0].status, "confirmed")
  assert.equal(out.expectedPoints, 2000)
  assert.equal(out.earnedDelta, 2000)
  assert.equal(out.earnedMatchesTasks, true)
})

test("受理了但状态没变 → unconfirmed", async () => {
  const f = scriptedFetch({ tasksOf: () => ({}) })
  const out = await claimTasks({ ...base, fetchImpl: f, keys: ["share_soul"] })
  assert.equal(out.results[0].status, "unconfirmed")
  assert.equal(out.confirmed.length, 0)
  assert.match(out.summary, /状态未变/)
})

test("本来就完成的项 → already_done，不算新领取", async () => {
  const f = scriptedFetch({
    tasksOf: () => ({ share_soul: true }),
    completeOf: () => ({ code: "000000", data: { alreadyCompleted: true } }),
  })
  const out = await claimTasks({ ...base, fetchImpl: f, keys: ["share_soul"] })
  assert.equal(out.results[0].status, "already_done")
  assert.equal(out.expectedPoints, 0)
  assert.equal(out.confirmed.length, 0)
})

test("没有可领项时不发任何 POST", async () => {
  const all = {}
  for (const k of ALL_KEYS) all[k] = true
  const f = scriptedFetch({ tasksOf: () => all })
  const out = await claimTasks({ ...base, fetchImpl: f })
  assert.equal(out.results.length, 0)
  assert.equal(f.calls.filter((c) => c.init.method === "POST").length, 0)
  assert.match(out.summary, /全部完成/)
})

test("回读失败 → 整批 unconfirmed，绝不判成功", async () => {
  let getStep = 0
  const f = async (url) => {
    if (String(url).includes("/complete")) {
      return { status: 200, json: async () => ({ code: "000000", data: {} }) }
    }
    getStep += 1
    if (getStep === 1) {
      return { status: 200, json: async () => ({ code: "000000", data: { tasks: {}, earned: 0 } }) }
    }
    return { status: 502, json: async () => ({ code: "999999", desc: "回读挂" }) }
  }
  const out = await claimTasks({ ...base, fetchImpl: f, keys: ["share_soul"] })
  assert.equal(out.results[0].status, "unconfirmed")
  assert.equal(out.confirmed.length, 0)
  assert.match(out.summary, /回读失败/)
})

test("单项失败不中断整批", async () => {
  const f = scriptedFetch({
    tasksOf: (s) => (s === 1 ? {} : { pick_skill: true }),
    completeOf: (key) =>
      key === "first_message"
        ? { code: "999999", desc: "这一项炸了" }
        : { code: "000000", data: { alreadyCompleted: false } },
  })
  const out = await claimTasks({ ...base, fetchImpl: f, keys: ["first_message", "pick_skill"] })
  const byKey = Object.fromEntries(out.results.map((r) => [r.key, r]))
  assert.equal(byKey.first_message.status, "failed")
  assert.match(byKey.first_message.error, /999999/)
  assert.equal(byKey.pick_skill.status, "confirmed")
})

test("会话失效时立即中止本批，不再打其余 key", async () => {
  let completeCalls = 0
  const f = async (url) => {
    if (String(url).includes("/complete")) {
      completeCalls += 1
      return { status: 200, json: async () => ({ code: "100002", desc: "缺少 token" }) }
    }
    return { status: 200, json: async () => ({ code: "000000", data: { tasks: {}, earned: 0 } }) }
  }
  const out = await claimTasks({
    ...base,
    fetchImpl: f,
    keys: ["first_message", "pick_skill", "generate_ppt"],
  })
  assert.equal(completeCalls, 1)
  assert.equal(out.results.length, 1)
  assert.equal(out.results[0].status, "failed")
})

test("未知 key 被过滤，不会发给上游", async () => {
  const f = scriptedFetch({ tasksOf: () => ({}) })
  await claimTasks({ ...base, fetchImpl: f, keys: ["not_a_real_task"] })
  assert.equal(f.calls.filter((c) => c.init.method === "POST").length, 0)
})

test("上游不给 earned 也能判成功 —— 因为判据只看状态", async () => {
  const f = scriptedFetch({
    tasksOf: (s) => (s === 1 ? {} : { share_soul: true }),
    omitEarned: true,
  })
  const out = await claimTasks({ ...base, fetchImpl: f, keys: ["share_soul"] })
  assert.equal(out.results[0].status, "confirmed")
  assert.equal(out.confirmed.length, 1)
})

test("earned 与任务分值对不上时要显式提示", async () => {
  let getStep = 0
  const f = async (url) => {
    if (String(url).includes("/complete")) {
      return { status: 200, json: async () => ({ code: "000000", data: { alreadyCompleted: false } }) }
    }
    getStep += 1
    if (getStep === 1) {
      return { status: 200, json: async () => ({ code: "000000", data: { tasks: {}, earned: 0 } }) }
    }
    return {
      status: 200,
      json: async () => ({ code: "000000", data: { tasks: { share_soul: true }, earned: 1 } }),
    }
  }
  const out = await claimTasks({ ...base, fetchImpl: f, keys: ["share_soul"] })
  assert.equal(out.results[0].status, "confirmed")
  assert.equal(out.earnedMatchesTasks, false)
  assert.match(out.summary, /不一致/)
})