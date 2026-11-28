// constants.mjs 全项目唯一的常量来源。
//
// # 这里只做转发，不含协议值
//
// 端点、成功码、会话失效码、任务表、积分合计 —— 这些**全部来自上游**，
// 一律由 `scripts/sync-upstream.mjs` 解析 Loomy-Daily 后写进
// `upstream.generated.mjs`，本文件只把它们换个名字再导出。
//
// 这条纪律的代价是「改个分值要跑脚本」，收益是「上游改分值我们不会漏」。
// 手抄踩过两次坑：一份常量里 8 项任务对 7 个、成功码抄成 "00000"（少一位），
// 两次都表现为「页面正常、结论全错」。
//
// # 本地常量仍留在本文件
//
// PROVIDER、端口、超时、缓存文件名是我们自己的决定，上游管不着。

export {
  BASE_URL as DEFAULT_BASE_URL,
  POINTS_PREFIX,
  FIRST_LOGIN_PATH,
  TASKS_PATH,
  COMPLETE_PATH,
  OK_CODE,
  AUTH_ERROR_CODES,
  TOTAL_POINTS,
  TASK_DEFS,
  UPSTREAM_META,
} from "./upstream.generated.mjs"

export const PROVIDER = "loomy"

/**
 * 账本余额端点（不在上游 Loomy-Daily 的常量区，是我们额外用的）。
 *
 * 上游脚本只关心「任务」和「每日首登」，从没读过账本；但对用户来说
 * 「余额」才是他在供应商面板看到的那个数。magpie-plugin-loomy-auth
 * 用的是同一条：GET /api/v1/points/balance
 */
export const BALANCE_PATH = "/points/balance"

/** 单个上游请求的超时（毫秒）。积分网关是「一来一回的短 JSON」。 */
export const REQUEST_TIMEOUT_MS = 20000

/** 侧边页服务默认端口。与 magpie-loomy 的 4391 错开。 */
export const DEFAULT_PORT = 4392

/** 状态缓存文件名（落在本插件自己的 data/ 下）。 */
export const STATE_FILE = "loomywork-state.json"
