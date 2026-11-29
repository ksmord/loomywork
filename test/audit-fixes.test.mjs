// test/audit-fixes.test.mjs 审计确认项的回归。
//
// # 为什么每条都要单独一条测试
//
// 这七条都不是「跑一遍能看见」的 bug：它们全部是**静默失效**。
//   ① 重复 key      → 界面天天报「积分与分值不一致」，但领取其实成功了
//   ② 契约不一致    → 领取成功却显示「未确认」，配色变成警告色
//   ③ 旧快照冒充    → 回读失败后缓存被前一张快照覆盖，界面回退
//   ④ claimed 判据  → 同一项同时出现在 claimed 与 already_done，两套账
//   ⑤ 会话失效漏项  → 前端数项数比实际少，用户以为插件漏了任务
//   ⑥ alreadyCount  → 界面上出现「本来已完成 -3 项」
//   ⑦ NaN 穿透      → 状态文件里写出 NaN，一致性检查永远 false
//
// 只要有一条被改回去，上面任一现象就无声复活。所以每条都锁死。

import test from "node:test"
import assert from "node:assert/strict"

import { claimTasks } from "../src/claim.mjs"
import { claimAllAccounts } from "../src/batch.mjs"
import { fetchTasks } from "../src/points.mjs"

const PTS = {
  first_message: 500, pick_skill: 1000, generate_ppt: 1500, set_schedule: 1000,
  install_skill: 1500, configure_remote: 1000, create_soul: 1500, share_soul: 2000,
}

const base = { baseUrl: "http://upstream.test", session: "s" }

/** 按 tasks 真算 earned —— 复刻上游「earned 是 tasks 派生值」这一实测结论。 */
function earnedOf(tasks) {
  let sum = 0
  for (const [k, v] of Object.entries(tasks)) if (v === true) sum += PTS[k] ?? 0
  return sum
}

/**
 * 剧本化 fetch：第 n 次 GET 返回第 n 份 tasks，earned 由 tasks 推导。
 * POST /complete 默认回 alreadyCompleted:false，可被 completeOf 覆盖。
 */
function scriptedFetch({ tasksOf, completeOf, earnedOfOverride }) {
  let getStep = 0
  const posts = []
  const fn = async (url, init) => {
    if (String(url).includes("/complete")) {
      const key = JSON.parse(init.body).key
      posts.push(key)
      const reply = completeOf
        ? completeOf(key)
        : { code: "000000", data: { alreadyCompleted: false } }
      return { status: 200, json: async () => reply }
    }
    getStep += 1
    const tasks = tasksOf(getStep) ?? {}
    const earned = earnedOfOverride ? earnedOfOverride(tasks, getStep) : earnedOf(tasks)
    return { status: 200, json: async () => ({ code: "000000", data: { tasks, earned, total: 10000 } }) }
  }
  return { fn, posts }
}

// ── ① opts.keys 去重 ─────────────────────────────────────────────────────
test("① opts.keys 重复时同一项只上报一次", async () => {
  const { fn, posts } = scriptedFetch({
    tasksOf: (step) => (step === 1 ? {} : { pick_skill: true }),
  })
  const out = await claimTasks({
    ...base,
    fetchImpl: fn,
    // 同一个 key 写三遍 —— 前端曾把「全部刷新」的结果拼进 keys，就是这个形状
    keys: ["pick_skill", "pick_skill", "pick_skill"],
  })

  assert.deepEqual(posts, ["pick_skill"], "重复 key 必须只 POST 一次")
  assert.equal(out.results.length, 1)
  assert.equal(out.expectedPoints, PTS.pick_skill, "分值不能重复累加")
  assert.equal(out.earnedMatchesTasks, true, "去重后一致性检查必须成立")
})

// ── ② 三条路径契约一致：都要有 pointsConfirmed ───────────────────────────
test("② 成功路径必须返回 pointsConfirmed=true", async () => {
  const { fn } = scriptedFetch({
    tasksOf: (step) => (step === 1 ? {} : { pick_skill: true }),
  })
  const out = await claimTasks({ ...base, fetchImpl: fn })

  assert.equal(out.pointsConfirmed, true, "成功领取后 pointsConfirmed 不能是 undefined")
  assert.ok("earnedMatchesTasks" in out, "成功路径也要带 earnedMatchesTasks")
  assert.ok("skipped" in out, "三条路径都要有 skipped 字段，形状统一")
})

test("② 空批（8 项已完成）也返回 pointsConfirmed=true", async () => {
  const allDone = Object.fromEntries(Object.keys(PTS).map((k) => [k, true]))
  const { fn, posts } = scriptedFetch({ tasksOf: () => allDone })
  const out = await claimTasks({ ...base, fetchImpl: fn })

  assert.equal(out.pointsConfirmed, true)
  assert.equal(out.earnedMatchesTasks, true)
  assert.deepEqual(out.skipped, [])
  assert.equal(posts.length, 0, "没有可领取项时一个 POST 都不该发")
})

// ── ③ 回读失败：不许拿旧快照冒充新观测 ───────────────────────────────────
test("③ 回读失败时 after 必须是 null，不是领取前快照", async () => {
  let getStep = 0
  const fn = async (url) => {
    if (String(url).includes("/complete")) {
      return { status: 200, json: async () => ({ code: "000000", data: { alreadyCompleted: false } }) }
    }
    getStep += 1
    if (getStep === 1) {
      return { status: 200, json: async () => ({ code: "000000", data: { tasks: {}, earned: 0 } }) }
    }
    // 第二次 GET 直接炸 —— 模拟读回读时的网络故障
    throw new Error("socket hang up")
  }

  const out = await claimTasks({ ...base, fetchImpl: fn, keys: ["pick_skill"] })

  assert.equal(out.after, null, "没有观测就是 null，不能用 before 顶替")
  assert.equal(out.pointsConfirmed, false)
  assert.equal(out.results[0].afterDone, null, "afterDone 是未知，不是「已知为 false」")
  assert.equal(out.results[0].status, "unconfirmed")
})

// ── ④ claimed 与 confirmed 判据对齐 ─────────────────────────────────────
test("④ 上游说 alreadyCompleted 的项不进 claimed", async () => {
  const { fn } = scriptedFetch({
    // 本地快照说没做过（before.doneMap=false），但上游回 alreadyCompleted:true
    tasksOf: (step) => (step === 1 ? {} : { pick_skill: true }),
    completeOf: () => ({ code: "000000", data: { alreadyCompleted: true } }),
  })
  const out = await claimTasks({ ...base, fetchImpl: fn, keys: ["pick_skill"] })

  assert.deepEqual(out.claimed, [], "alreadyCompleted 的项不能被算成本次领取")
  assert.deepEqual(out.confirmed, [])
  assert.equal(out.results[0].status, "already_done")
  assert.equal(out.expectedPoints, 0, "不该把它的分值算进期望增量")
})

// ── ⑤ 会话失效后剩余 key 进 skipped ─────────────────────────────────────
test("⑤ 会话失效中止时，剩余 key 进 skipped 而不是消失", async () => {
  const keys = ["first_message", "pick_skill", "generate_ppt", "set_schedule"]
  const fn = async (url) => {
    if (String(url).includes("/complete")) {
      return { status: 200, json: async () => ({ code: "100002", desc: "缺少 token" }) }
    }
    return { status: 200, json: async () => ({ code: "000000", data: { tasks: {}, earned: 0 } }) }
  }

  const out = await claimTasks({ ...base, fetchImpl: fn, keys })

  assert.equal(out.results.length, 1, "会话失效应立即 break")
  assert.equal(out.skipped.length, 3, "剩余 3 项必须进 skipped")
  assert.deepEqual(out.skipped.map((s) => s.key), keys.slice(1))
  assert.match(out.summary, /未上报/)
  // 项数守恒：上报的 + 跳过的 = 想要的
  assert.equal(out.results.length + out.skipped.length, keys.length)
})

// ── ⑥ alreadyCount 不许是负数 ────────────────────────────────────────────
test("⑥ 缓存视图为空时 alreadyCount 也不为负", async () => {
  const out = await claimAllAccounts({
    accounts: [{ uid: "u1", accountId: "150****0001" }],
    labelOf: (a) => String(a.accountId),
    // 关键：视图永远返回 null —— 模拟缓存没写成功（回读失败路径就长这样）
    view: () => null,
    isBusy: () => false,
    withAccount: async (uid, fn) => {
      try {
        return { ok: true, result: await fn({ uid, session: {} }) }
      } catch (error) {
        return { ok: false, status: error?.status ?? 0, error: String(error?.message ?? error) }
      }
    },
    refresh: async () => ({ ok: true }),
    claim: async () =>
      claimTasks({
        ...base,
        fetchImpl: scriptedFetch({
          tasksOf: (step) => (step === 1 ? {} : { pick_skill: true }),
        }).fn,
        keys: ["pick_skill", "generate_ppt"],
      }),
  })

  assert.ok(out.items.length === 1)
  assert.ok(out.items[0].alreadyCount >= 0, `alreadyCount 不能为负，实际 ${out.items[0].alreadyCount}`)
})

// ── ⑦ NaN 不许穿透 ──────────────────────────────────────────────────────
test("⑦ 上游 earned 是 NaN 时按读不到处理", async () => {
  const fn = async (url) => {
    if (String(url).includes("/balance")) {
      return { status: 200, json: async () => ({ code: "000000", data: { balance: 15000, dailyBalance: 5000 } }) }
    }
    return {
      status: 200,
      // earned 用字符串绕不过 JSON，但 JS 侧可以直接塞 NaN —— 这正是要堵的口子
      json: async () => ({ code: "000000", data: { tasks: { pick_skill: true }, earned: NaN, total: 10000 } }),
    }
  }

  const out = await fetchTasks({ ...base, fetchImpl: fn })

  assert.equal(out.upstreamEarned, null, "NaN 必须被挡在门外")
  assert.equal(out.earned, PTS.pick_skill, "退回本机按任务表算出的值")
  assert.ok(Number.isFinite(out.earned), "对外暴露的 earned 必须是有限数字")
})

test("⑦ 前后两次回读的 earned 读不到时，一致性按「无数据」处理而非报警", async () => {
  const fn = async (url) => {
    if (String(url).includes("/balance")) {
      return { status: 200, json: async () => ({ code: "000000", data: { balance: 0 } }) }
    }
    return {
      status: 200,
      json: async () => ({ code: "000000", data: { tasks: {}, earned: NaN, total: 10000 } }),
    }
  }

  const out = await claimTasks({ ...base, fetchImpl: fn, keys: ["pick_skill"] })

  assert.equal(Number.isFinite(out.earnedDelta), true, "earnedDelta 不能是 NaN")
  assert.equal(out.earnedMatchesTasks, true, "没数据不等于数据不对，不许报成不一致")
  assert.equal(out.summary.includes("NaN"), false, "结论里不许出现 NaN")
})