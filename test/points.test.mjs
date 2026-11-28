// test/points.test.mjs 协议层的判据。
//
// 这里全部用 fetchImpl 桩，不打真实上游。测的是**判据**，不是网络：
// 业务错误也是 200、任务清单是扁平 bool 映射、回读失败不能被判成功。

import test from "node:test"
import assert from "node:assert/strict"

import { fetchTasks, completeTask, firstLogin, PointsError } from "../src/points.mjs"

/** 造一个只回固定 JSON 的 fetch 桩。 */
function stubFetch(reply, status = 200) {
  const calls = []
  const fn = async (url, init) => {
    calls.push({ url, init })
    return {
      status,
      json: async () => reply,
    }
  }
  fn.calls = calls
  return fn
}

const base = { baseUrl: "https://example.test", session: "SESS", fetchImpl: null }

test("鉴权头是 token，不是 Authorization", async () => {
  const f = stubFetch({ code: "000000", data: { tasks: {} } })
  await fetchTasks({ ...base, fetchImpl: f })
  // fetchTasks 并发读 tasks 与 balance 两个端点，所以不止 1 次请求。
  // 要守的是语义：每个请求都必须带 token，且都不带 Authorization。
  assert.ok(f.calls.length >= 1)
  for (const c of f.calls) {
    assert.equal(c.init.headers.token, "SESS")
    assert.equal(c.init.headers.Authorization, undefined)
  }
})

test("业务错误即使 HTTP 200 也必须抛", async () => {
  const f = stubFetch({ code: "999999", desc: "上游炸了" })
  await assert.rejects(
    () => fetchTasks({ ...base, fetchImpl: f }),
    (error) => {
      assert.ok(error instanceof PointsError)
      assert.equal(error.auth, false)
      assert.match(error.message, /999999/)
      return true
    },
  )
})

test("会话失效码要标成 auth", async () => {
  const f = stubFetch({ code: "100002", desc: "缺少 token" })
  await assert.rejects(
    () => fetchTasks({ ...base, fetchImpl: f }),
    (error) => {
      assert.equal(error.auth, true)
      return true
    },
  )
})

test("任务清单是扁平 key→bool 映射，不是数组", async () => {
  const f = stubFetch({
    code: "000000",
    data: { tasks: { first_message: true, pick_skill: false, generate_ppt: true } },
  })
  const out = await fetchTasks({ ...base, fetchImpl: f })
  assert.equal(out.tasks.length, 8)
  assert.equal(out.doneMap.first_message, true)
  assert.equal(out.doneMap.pick_skill, false)
  // 500 + 1500
  assert.equal(out.earned, 2000)
  assert.equal(out.derivedEarned, 2000)
  assert.equal(out.unclaimed, 6)
  assert.equal(out.total, 10000)
})

test("上游给了 earned 时以它为准，并单独留 derivedEarned 做核对", async () => {
  // 实测上游 earned 恒等于 ∑已完成任务分；这里故意造不一致，
  // 确认两个字段各自独立保留，上层才能发现算法被改。
  const f = stubFetch({
    code: "000000",
    data: { tasks: { first_message: true }, earned: 4396, total: 10000 },
  })
  const out = await fetchTasks({ ...base, fetchImpl: f })
  assert.equal(out.earned, 4396)
  assert.equal(out.derivedEarned, 500)
})

test("上游没给 earned 时回退到本地累加", async () => {
  const f = stubFetch({ code: "000000", data: { tasks: { first_message: true } } })
  const out = await fetchTasks({ ...base, fetchImpl: f })
  assert.equal(out.upstreamEarned, null)
  assert.equal(out.earned, 500)
})

test("非 true 的假值一律不算完成", async () => {
  const f = stubFetch({
    code: "000000",
    data: { tasks: { first_message: 1, pick_skill: "true", generate_ppt: null } },
  })
  const out = await fetchTasks({ ...base, fetchImpl: f })
  assert.equal(out.doneMap.first_message, false)
  assert.equal(out.doneMap.pick_skill, false)
  assert.equal(out.doneMap.generate_ppt, false)
  assert.equal(out.earned, 0)
})

test("全部完成时 settled=true", async () => {
  const all = {}
  for (const k of [
    "first_message", "pick_skill", "generate_ppt", "set_schedule",
    "install_skill", "configure_remote", "create_soul", "share_soul",
  ]) all[k] = true
  const f = stubFetch({ code: "000000", data: { tasks: all } })
  const out = await fetchTasks({ ...base, fetchImpl: f })
  assert.equal(out.settled, true)
  assert.equal(out.unclaimed, 0)
  assert.equal(out.earned, 10000)
})

test("completeTask 的请求体是 {key}", async () => {
  const f = stubFetch({ code: "000000", data: { alreadyCompleted: false } })
  const out = await completeTask({ ...base, fetchImpl: f }, "share_soul")
  assert.equal(f.calls[0].init.method, "POST")
  assert.deepEqual(JSON.parse(f.calls[0].init.body), { key: "share_soul" })
  assert.equal(out.alreadyCompleted, false)
})

test("alreadyCompleted 要如实透出", async () => {
  const f = stubFetch({ code: "000000", data: { alreadyCompleted: true } })
  const out = await completeTask({ ...base, fetchImpl: f }, "first_message")
  assert.equal(out.alreadyCompleted, true)
})

test("firstLogin 认两层嵌套的 dailyBalance", async () => {
  const a = stubFetch({ code: "000000", data: { dailyBalance: 1434 } })
  assert.equal((await firstLogin({ ...base, fetchImpl: a })).dailyBalance, 1434)

  const b = stubFetch({ code: "000000", data: { data: { dailyBalance: 902 } } })
  assert.equal((await firstLogin({ ...base, fetchImpl: b })).dailyBalance, 902)

  const c = stubFetch({ code: "000000", data: {} })
  assert.equal((await firstLogin({ ...base, fetchImpl: c })).dailyBalance, null)
})