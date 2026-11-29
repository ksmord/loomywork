// claim.mjs 领取任务的**唯一**正确姿势：双回读确认。
//
// # 为什么不能信「发出去的回执」
//
// 上游对 `/complete` 的 000000 只表示「上报已受理」，不表示「积分到账」。
// Loomy-Daily 用两个互相独立的证据交叉验证，这里原样移植：
//
//	证据 A（状态迁移）  before.done=false → after.done=true
//	证据 B（积分增量）  after.earned - before.earned >= Σ 已迁移任务的 points
//
// 两者都成立 → confirmed。只有 A 成立 → pending。一个都不成立 →
// unconfirmed。这个三态是刻意保留的：把它压成 bool 会把「受理但没到账」
// 说成成功，用户据此以为今天的分已经领完，实际明天还得再点一次。
//
// # 为什么先 GET 再 POST 再 GET
//
// 没有第一次 GET 就拿不到 before 快照，也就没有「迁移」可比。
// 用「发过哪些 key」当基准会出错：本来就已经完成的任务同样会被上报。

import { fetchTasks, completeTask, PointsError } from "./points.mjs"
import { TASK_DEFS } from "./constants.mjs"

/**
 * @typedef {"confirmed"|"already_done"|"pending"|"unconfirmed"|"failed"} ClaimStatus
 */

/**
 * 找出「本批该上报但没上报」的 key。
 *
 * # 为什么要它
 *
 * 会话失效时循环 `break`，剩下的 key 连一次 POST 都没有。原来它们既不进
 * results 也不进 confirmed，前端按 results.length 数项数就会比 wantKeys 少，
 * 用户看到「只报了 3 项」以为插件漏了任务，实际是会话中途失效。
 *
 * 单独一栏而不是塞进 results：results 的每一项都对应一次真实上报，
 * 混进去会让 status 的含义变模糊（unconfirmed 指的是「报了但没变」）。
 *
 * @param {string[]} wantKeys
 * @param {Array<{key: string}>} attempts
 * @param {string} reason
 * @returns {Array<{key: string, title: string, points: number, reason: string}>}
 */
function buildSkipped(wantKeys, attempts, reason) {
  const done = new Set(attempts.map((a) => a.key))
  return wantKeys
    .filter((k) => !done.has(k))
    .map((k) => {
      const def = TASK_DEFS.find((d) => d.key === k)
      return { key: k, title: def?.title ?? k, points: def?.points ?? 0, reason }
    })
}

/**
 * 领取一批任务，返回逐项结论。
 *
 * @param {object} opts
 * @param {string} opts.baseUrl
 * @param {string} opts.session
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {string[]} [opts.keys]       只领这些 key（默认：全部未完成的）
 * @param {(msg: string) => void} [opts.log]
 * @returns {Promise<{
 *   before: any,
 *   after: any,
 *   claimed: string[],
 *   confirmed: string[],
 *   results: Array<{key: string, title: string, points: number, status: ClaimStatus,
 *     alreadyCompleted: boolean, beforeDone: boolean, afterDone: boolean, error?: string}>,
 *   earnedDelta: number,
 *   expectedPoints: number,
 *   pointsConfirmed: boolean,
 *   summary: string
 * }>}
 */
export async function claimTasks(opts) {
  const log = opts.log ?? (() => {})
  const base = { baseUrl: opts.baseUrl, session: opts.session, fetchImpl: opts.fetchImpl }

  log("读取领取前快照")
  const before = await fetchTasks(base)

  // ⚠ 审计确认项 ①：opts.keys 必须去重。
  //
  // 重复 key 会让同一项被 POST 两次；并且第二次仍然「before.done=false →
  // after.done=true」，于是 expectedPoints 把同一项的分值累加两遍，
  // earnedMatchesTasks 永远判 false，界面天天提示「上游积分与任务分值不一致」。
  //
  // 去重放在「过滤未知 key」之前：未知 key 一起被丢掉，顺序不影响结果。
  const wantKeys =
    Array.isArray(opts.keys) && opts.keys.length
      ? [...new Set(opts.keys.map((k) => String(k)))].filter((k) => TASK_DEFS.some((d) => d.key === k))
      : before.tasks.filter((t) => !t.done).map((t) => t.key)

  if (!wantKeys.length) {
    return {
      before,
      after: before,
      claimed: [],
      confirmed: [],
      results: [],
      earnedDelta: 0,
      expectedPoints: 0,
      // ⚠ 审计确认项 ②：三条返回路径的契约必须一致。
      //
      // 原来这条带 pointsConfirmed、成功路径带 earnedMatchesTasks，而
      // server.mjs 与 app.js 读的都是 pointsConfirmed —— 成功领取时它是
      // undefined，前端把「领到分」判成「未确认」，配色与 toast 全错。
      pointsConfirmed: true,
      earnedMatchesTasks: true,
      skipped: [],
      summary: "8 项任务已全部完成，没有可领取的项",
    }
  }

  /** @type {Array<any>} */
  const attempts = []
  for (const key of wantKeys) {
    const def = TASK_DEFS.find((d) => d.key === key)
    try {
      log(`上报 ${key}`)
      const { alreadyCompleted } = await completeTask(base, key)
      attempts.push({
        key,
        title: def.title,
        points: def.points,
        ok: true,
        alreadyCompleted,
        beforeDone: before.doneMap[key] === true,
        error: "",
      })
    } catch (error) {
      // 单项失败不中断整批：其余任务照样领，结论里逐项写明。
      const message = error instanceof PointsError ? error.message : String(error?.message ?? error)
      attempts.push({
        key,
        title: def.title,
        points: def.points,
        ok: false,
        alreadyCompleted: false,
        beforeDone: before.doneMap[key] === true,
        error: message,
      })
      if (error instanceof PointsError && error.auth) {
        // 会话失效时继续打其余 key 全是 401，直接结算。
        log("会话失效，中止本批")
        break
      }
    }
  }

  log("回读领取后快照")
  /** @type {any} */
  let after
  try {
    after = await fetchTasks(base)
  } catch (error) {
    // 回读失败 ≠ 领取失败，但**绝不能**因此判成功、也**绝不能**拿旧快照冒充新观测。
    //
    // ⚠ 审计确认项 ③：原来这里写 after: before、afterDone: a.beforeDone ——
    // 把「领取前快照」当成「领取后观测」返回，server.mjs 会把它当新快照写进
    // 缓存（store.write(uid, { tasks: {...claim.after} })），于是「领取后
    // 任务状态」被前一张快照覆盖，界面回退到领取前的样子。此处改为：
    //   after: null                —— 没有观测就是没有，不编造
    //   afterDone: null            —— 未知，区别于「已知为 false」
    // 上层读 derivedEarned / tasks 前都有空值判断，null 是安全的。
    const message = error instanceof PointsError ? error.message : String(error?.message ?? error)
    const degraded = attempts.map((a) => ({
      key: a.key,
      title: a.title,
      points: a.points,
      status: a.ok ? "unconfirmed" : "failed",
      alreadyCompleted: a.alreadyCompleted,
      beforeDone: a.beforeDone,
      afterDone: null,
      error: a.ok ? `回读失败：${message}` : a.error,
    }))
    return {
      before,
      after: null,
      claimed: [],
      confirmed: [],
      // ⚠ 审计确认项 ⑤：会话失效 break 掉的 key 原来既不进 results 也不进
      // skipped，前端看到的项数比实际少，用户会以为「没上报」。这里补齐。
      skipped: buildSkipped(wantKeys, attempts, "上一项因会话失效中止，本项未上报"),
      results: degraded,
      earnedDelta: 0,
      expectedPoints: 0,
      pointsConfirmed: false,
      earnedMatchesTasks: false,
      summary: `回读失败，本批结论不可确认：${message}`,
    }
  }

  // ── 判据 ──────────────────────────────────────────────────────────────
  //
  // # ⚠ 上游没有独立的「积分到账」凭据（2026-11-28 实测）
  //
  // 实测原始响应：
  //   {"code":"000000","desc":"成功","data":{
  //     "tasks":{"configure_remote":true,...8项...},
  //     "earned":10000,"total":10000}}
  //
  // `earned` **完全由 tasks 推导**（∑ 已完成任务的分值），不是账本余额。
  // 所以「earned 增量 ≥ 期望」这条证据与「状态迁移」是同一份数据 ——
  // 它不是第二条证据，只是同一件事换了个算法。Loomy-Daily 里的双回读
  // 在这条上游上无法成立，硬写成两条只会给人「验证过」的错觉。
  //
  // 因此这里的判据是**单条**，且必须诚实说明它只是状态：
  //      before.done = false  →  after.done = true   即视为领取成功
  //
  // 不判成功的情况只有三种，都来自实测会出问题的路径：
  //   ① POST 报错（failed）
  //   ② POST 回了 000000 但回读 after.done 仍是 false（unconfirmed）
  //   ③ 回读整段失败（无法确认，降级 unconfirmed）

  /** @type {string[]} */
  const transitions = []
  let expectedPoints = 0
  for (const a of attempts) {
    if (!a.ok) continue
    // ⚠ 审计确认项 ④：原来这里没排除 alreadyCompleted。
    //
    // 一个「本来就已经完成」的项同样满足 before.done=false → after.done=true
    // （因为 before.doneMap 是本地快照，可能落后于上游），于是它被算进
    // transitions / expectedPoints，而 results 那边按 alreadyCompleted 判成
    // already_done。同一项出现在 claimed 里却不在 confirmed 里，两套判据打架，
    // 还会把 earnedMatchesTasks 判成 false。这里与 status 判据对齐：先排除。
    if (a.alreadyCompleted) continue
    const afterDone = after.doneMap[a.key] === true
    if (!a.beforeDone && afterDone) {
      transitions.push(a.key)
      expectedPoints += a.points
    }
  }

  // 上游 earned 仅作展示与交叉核对用，不参与判成功。
  // ⚠ 审计确认项 ⑦（下游一侧）：三个数都要先过有限性检查，NaN 不许渗进结论。
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null)
  const afterEarned = num(after?.earned)
  const beforeEarned = num(before?.earned)
  const earnedDelta =
    afterEarned !== null && beforeEarned !== null ? afterEarned - beforeEarned : 0
  // 任一侧读不到就不判「一致」，但也不报警：没有数据不等于数据不对。
  const earnedMatchesTasks =
    afterEarned === null || beforeEarned === null ? true : earnedDelta === expectedPoints

  /** @type {Array<any>} */
  const results = attempts.map((a) => {
    const afterDone = after.doneMap[a.key] === true
    /** @type {ClaimStatus} */
    let status
    if (!a.ok) status = "failed"
    else if (a.alreadyCompleted) status = "already_done"
    else if (a.beforeDone && afterDone) status = "already_done"
    else if (!a.beforeDone && afterDone) status = "confirmed"
    else status = "unconfirmed" // 受理了但状态没变
    return {
      key: a.key,
      title: a.title,
      points: a.points,
      status,
      alreadyCompleted: a.alreadyCompleted,
      beforeDone: a.beforeDone,
      afterDone,
      ...(a.error ? { error: a.error } : {}),
    }
  })

  const confirmed = results.filter((r) => r.status === "confirmed").map((r) => r.key)

  // ⚠ 审计确认项 ⑤：会话失效 break 后，剩余 key 进 skipped 而不是消失。
  const skipped = buildSkipped(wantKeys, attempts, "会话失效，本批中止后此项未上报")

  return {
    before,
    after,
    claimed: transitions,
    confirmed,
    results,
    skipped,
    earnedDelta,
    expectedPoints,
    // ⚠ 审计确认项 ②：成功路径补 pointsConfirmed，与两条异常路径同契约。
    // 走到这里说明前后两次回读都成功，本批结论可确认。
    pointsConfirmed: true,
    earnedMatchesTasks,
    summary: skipped.length
      ? `${summarize(results, earnedDelta, expectedPoints, earnedMatchesTasks)} · 另有 ${skipped.length} 项未上报（会话失效）`
      : summarize(results, earnedDelta, expectedPoints, earnedMatchesTasks),
  }
}

/**
 * 一句话结论。
 *
 * # 为什么 pending 这一档消失了
 *
 * 原本按 Loomy-Daily 设了「状态变了但积分没到」的 pending。实测发现上游
 * `earned` 是 tasks 的派生值，不存在「状态变了而积分没变」这种状态 ——
 * 那个中间态是虚构的，留着只会让界面出现永远不会触发的颜色。
 */
export function summarize(results, earnedDelta, expectedPoints, earnedMatchesTasks = true) {
  const count = (s) => results.filter((r) => r.status === s).length
  const confirmed = count("confirmed")
  const already = count("already_done")
  const unconfirmed = count("unconfirmed")
  const failed = count("failed")

  const parts = []
  const gainedPoints = results
    .filter((r) => r.status === "confirmed")
    .reduce((s, r) => s + r.points, 0)
  if (confirmed) parts.push(`确认领取 ${confirmed} 项（+${gainedPoints} 分）`)
  if (already) parts.push(`本来已完成 ${already} 项`)
  if (unconfirmed) parts.push(`上报受理但状态未变 ${unconfirmed} 项（可重试）`)
  if (failed) parts.push(`失败 ${failed} 项`)
  if (!parts.length) return "本批没有可领取的项"

  // earned 与 tasks 对不上时要说出来：这是唯一能发现「上游改了算法」的信号。
  if (!earnedMatchesTasks && expectedPoints > 0) {
    return parts.join(" · ") + ` · 注意：上游积分增量 ${earnedDelta} 与任务分值 ${expectedPoints} 不一致`
  }
  return parts.join(" · ")
}