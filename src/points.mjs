// points.mjs 与 Loomy 积分网关对话的全部知识（移植自 L0NE-6/Loomy-Daily）。
//
// # 为什么这里自己发 fetch
//
// magpie 的 loader 只接管**模型请求**（chat / images）。积分网关
// （`/api/v1/points|onboarding`）走另一条路，宿主永远不替我们调它。
// 所以这里是最朴素的 fetch：不建客户端类、不做连接复用、不读流式 ——
// 这些接口都是「一来一回的短 JSON」，重试策略由调用点（job）决定。
//
// # 三条判据（全是实测，不是风格）
//
//  ① 鉴权头用 `token: <session>`。用 Authorization 会拿到 200 +
//     `{"code":"100002","desc":"缺少 token"}`。
//  ② **业务错误也是 HTTP 200**。判据必须看 `code === "000000"`，
//     不能看 status。看 status 的代码会把「登录失效」当成功。
//  ③ 任务清单是 `data.tasks` 的 **key → bool** 扁平映射，
//     不是 `[{key, done}]` 数组。这是最容易猜错的一个字段形态。

import {
  DEFAULT_BASE_URL,
  POINTS_PREFIX,
  FIRST_LOGIN_PATH,
  TASKS_PATH,
  COMPLETE_PATH,
  OK_CODE,
  AUTH_ERROR_CODES,
  TASK_DEFS,
  TOTAL_POINTS,
  REQUEST_TIMEOUT_MS,
} from "./constants.mjs"

export class PointsError extends Error {
  /**
   * @param {string} message
   * @param {{auth?: boolean, code?: string}} [meta]
   */
  constructor(message, meta = {}) {
    super(message)
    this.name = "PointsError"
    /** 会话失效 —— 调用点据此提示「重新登录」，而不是「重试」。 */
    this.auth = meta.auth === true
    this.code = meta.code ?? ""
  }
}

/** 上游要求的唯一一个头。 */
export function pointsHeaders(session) {
  return { token: String(session ?? ""), "content-type": "application/json" }
}

/**
 * 发一次请求并解出 `data`。
 *
 * @param {object} opts
 * @param {string} opts.baseUrl
 * @param {string} opts.session
 * @param {string} opts.path       不含 /api/v1 前缀
 * @param {"GET"|"POST"} opts.method
 * @param {object} [opts.body]
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<any>} 上游 `data` 字段
 */
export async function callPoints(opts) {
  const baseUrl = String(opts.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "")
  const url = `${baseUrl}${POINTS_PREFIX}${opts.path}`
  const doFetch = opts.fetchImpl ?? globalThis.fetch
  const timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS

  /** @type {any} */
  let res
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    res = await doFetch(url, {
      method: opts.method,
      headers: pointsHeaders(opts.session),
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: controller.signal,
    })
  } catch (error) {
    const reason = error?.name === "AbortError" ? `超时 ${timeoutMs}ms` : String(error?.message ?? error)
    throw new PointsError(`请求 ${opts.path} 失败：${reason}`)
  } finally {
    clearTimeout(timer)
  }

  /** @type {any} */
  let env = {}
  try {
    env = await res.json()
  } catch {
    throw new PointsError(`请求 ${opts.path} 返回的不是 JSON（HTTP ${res.status}）`)
  }

  const code = String(env?.code ?? "")
  const desc = String(env?.desc ?? env?.message ?? "").trim()

  if (res.status === 401 || res.status === 403 || AUTH_ERROR_CODES.includes(code)) {
    throw new PointsError(`登录已失效${desc ? "：" + desc : ""}`, { auth: true, code })
  }
  if (code !== OK_CODE) {
    throw new PointsError(`上游返回 ${code || "(空 code)"}${desc ? "：" + desc : ""}`, { code })
  }
  return env?.data
}

/**
 * 刷新每日赠送积分。
 *
 * 按自然日幂等：同一天重复调不会多发。所以「已经领过」不是错误，
 * 返回值里的 `dailyBalance` 才是要展示的东西。
 *
 * @returns {Promise<{dailyBalance: number|null, raw: any}>}
 */
export async function firstLogin(opts) {
  const data = await callPoints({ ...opts, path: FIRST_LOGIN_PATH, method: "POST", body: {} })
  // 实测有两层嵌套的形态（data.dailyBalance 或 data.data.dailyBalance），都认。
  const inner = data?.data && typeof data.data === "object" ? data.data : data
  const raw = inner?.dailyBalance
  const dailyBalance = typeof raw === "number" ? raw : null
  return { dailyBalance, raw: data ?? null }
}

/**
 * 读任务清单与进度。
 *
 * **只读**：不发领取请求，不写任何状态。所以它可以被「打开面板」直接调用。
 *
 * @returns {Promise<{tasks: Array<any>, doneMap: Record<string, boolean>,
 *   earned: number, total: number, unclaimed: number, settled: boolean,
 *   claimedPoints: number}>}
 */
export async function fetchTasks(opts) {
  const data = await callPoints({ ...opts, path: TASKS_PATH, method: "GET" })
  const rawMap = data?.tasks && typeof data.tasks === "object" ? data.tasks : {}

  /** @type {Record<string, boolean>} */
  const doneMap = {}
  /** @type {Array<any>} */
  const tasks = TASK_DEFS.map((def) => {
    // 严格 `=== true`：上游偶尔给 1 / "true" / null，一律不当已完成。
    const done = rawMap[def.key] === true
    doneMap[def.key] = done
    return { ...def, done }
  })

  const earned = tasks.reduce((sum, t) => sum + (t.done ? t.points : 0), 0)
  const unclaimed = tasks.filter((t) => !t.done).length
  const upstreamEarned = typeof data?.earned === "number" ? data.earned : null
  const upstreamTotal = typeof data?.total === "number" ? data.total : null

  // ⚠ 实测（2026-11-28）：上游 `earned` 是 tasks 的**派生值**，
  // 即 ∑ 已完成任务分值，和 `total` 一起给出，不是账本余额。
  // 所以它只能用于展示与交叉核对，不能当「积分到账」的证据。
  // 这里同时保留 upstreamEarned，让上层能发现「上游改了算法」。
  return {
    tasks,
    doneMap,
    earned: upstreamEarned === null ? earned : upstreamEarned,
    derivedEarned: earned,
    upstreamEarned,
    total: upstreamTotal ?? TOTAL_POINTS,
    unclaimed,
    settled: unclaimed === 0,
  }
}

/**
 * 上报单个任务完成。
 *
 * # 为什么返回值不叫「成功」
 *
 * 上游对「本来就完成了」也回 000000。这两个语义必须分开，
 * 否则界面会把「重复领取」显示成「刚领到 500 分」。
 *
 * @returns {Promise<{alreadyCompleted: boolean, raw: any}>}
 */
export async function completeTask(opts, key) {
  const data = await callPoints({ ...opts, path: COMPLETE_PATH, method: "POST", body: { key } })
  return { alreadyCompleted: data?.alreadyCompleted === true, raw: data ?? null }
}