// upstream.mjs 把上游 Loomy-Daily 的**常量声明**解析成我们的形状。
//
// # 为什么要有这一层
//
// 我们的端点、成功码、任务表、总分全部来自上游脚本 L0NE-6/Loomy-Daily。
// 上游哪天把 `/onboarding/tasks` 改成 `/onboarding/v2/tasks`，或者加了一项
// 任务、改了分值，我们这边就是**静默 404 / 静默少领分** —— 前者至少还会报错，
// 后者连错都不报，只是每天少 2000 分。
//
// 所以不手抄常量，改成「从上游源码里把声明读出来」。上游一改，重新跑一次
// 同步脚本就自动对齐，人不用看。
//
// # 解析策略：只认字面量，绝不执行上游代码
//
// 上游是 Python，我们不可能 import 它。这里只做**受控的文本解析**：
//   BASE / FIRST_LOGIN_PATH / TASKS_PATH / COMPLETE_PATH / SUCCESS_CODE
//   AUTH_ERROR_CODES / TOTAL_POINTS / TASKS
// 每一项都有明确的正则形态，匹配不到就**沿用内置值并报缺**，不会崩。
//
// 这是刻意的保守：上游改写成 `BASE = os.environ.get(...)` 时，正则匹配不到，
// 我们保留旧值 + 出一条告警 —— 比「猜一个」安全得多。

/** 内置兜底值。任何一项解析失败都用它，保证服务永远能起来。 */
export const FALLBACK = Object.freeze({
  baseUrl: "https://loomyad.xunfei.cn",
  firstLoginPath: "/points/first-login",
  tasksPath: "/onboarding/tasks",
  completePath: "/onboarding/tasks/complete",
  okCode: "000000",
  authErrorCodes: ["020002", "100002"],
  totalPoints: 10000,
  tasks: [
    { group: "初识 Loomy", key: "first_message", title: "发送你的第一条消息", points: 500 },
    { group: "初识 Loomy", key: "pick_skill", title: "试试选择一个技能", points: 1000 },
    { group: "初识 Loomy", key: "generate_ppt", title: "生成第一份 PPT", points: 1500 },
    { group: "打造你的专属 Loomy", key: "set_schedule", title: "设置定时任务", points: 1000 },
    { group: "打造你的专属 Loomy", key: "install_skill", title: "在技能广场安装一个技能", points: 1500 },
    { group: "打造你的专属 Loomy", key: "configure_remote", title: "配置远程控制", points: 1000 },
    { group: "遇见你的 AI 搭子", key: "create_soul", title: "创建你的第一个搭子", points: 1500 },
    { group: "遇见你的 AI 搭子", key: "share_soul", title: "把搭子分享给朋友", points: 2000 },
  ],
})

/** 取 Python 里 `NAME = "..."` 或 `NAME = '...'` 的字符串值。 */
function pyString(src, name) {
  const re = new RegExp(`^\\s*${name}\\s*=\\s*(["'])([^"'\\n]+)\\1`, "m")
  const m = src.match(re)
  return m ? m[2] : null
}

/** 取 Python 里 `NAME = 12345` 的整数值。 */
function pyInt(src, name) {
  const re = new RegExp(`^\\s*${name}\\s*=\\s*(\\d+)`, "m")
  const m = src.match(re)
  return m ? Number(m[1]) : null
}

/** 取 `NAME = ("a", "b")` / `["a", "b"]` 的字符串元组。 */
function pyStrTuple(src, name) {
  const re = new RegExp(`^\\s*${name}\\s*=\\s*[([\\[]([^)\\]]*)[)\\]]`, "m")
  const m = src.match(re)
  if (!m) return null
  const out = []
  const itemRe = /["']([^"'\n]+)["']/g
  let mm
  while ((mm = itemRe.exec(m[1])) !== null) out.push(mm[1])
  return out.length ? out : null
}

/**
 * 取 `TASKS = [ (group, key, title, points), ... ]`。
 *
 * 上游用四元组而不是 dict，顺序有意义（就是界面顺序），所以保持数组。
 * 只认「四个位置齐全、第 4 个是数字、前三个是字符串」的行，
 * 别的形态（比如有人改成 dict）一律当解析失败。
 */
function pyTasks(src) {
  const block = src.match(/^\s*TASKS\s*=\s*\[([\s\S]*?)^\s*\]/m)
  if (!block) return null
  const out = []
  const rowRe = /\(\s*(["'])([^"'\n]*)\1\s*,\s*(["'])([^"'\n]*)\3\s*,\s*(["'])([^"'\n]*)\5\s*,\s*(\d+)\s*\)/g
  let m
  while ((m = rowRe.exec(block[1])) !== null) {
    out.push({ group: m[2], key: m[4], title: m[6], points: Number(m[7]) })
  }
  return out.length ? out : null
}

/**
 * 把 `/api/v1/points/first-login` 拆成 `{prefix: "/api/v1", path: "/points/first-login"}`。
 *
 * 上游把完整路径写在一个字符串里，而我们的 `callPoints` 是
 * `baseUrl + POINTS_PREFIX + path` 三段拼接。所以要从整条路径里
 * 反推公共前缀：取第一段（/api）+ 第二段（/v1）作为前缀。
 *
 * 上游哪天从 `/api/v1` 升到 `/api/v2`，这里跟着变，`points.mjs` 不用动。
 */
function splitPrefix(fullPath) {
  if (!fullPath || fullPath[0] !== "/") return null
  const segs = fullPath.split("/").filter(Boolean) // ["api","v1","points","first-login"]
  if (segs.length < 3) return null
  // 版本段：形如 v1 / v2 / v1beta1
  const versionIdx = segs.findIndex((s) => /^v\d/i.test(s))
  if (versionIdx < 1) return { prefix: "/" + segs[0], path: "/" + segs.slice(1).join("/") }
  return {
    prefix: "/" + segs.slice(0, versionIdx + 1).join("/"),
    path: "/" + segs.slice(versionIdx + 1).join("/"),
  }
}

/**
 * 解析上游 Python 源码。
 *
 * @param {string} source 上游 loomy_daily.py 全文
 * @returns {{constants: object, warnings: string[], missing: string[]}}
 */
export function parseUpstream(source) {
  const src = String(source ?? "")
  /** @type {string[]} */
  const warnings = []
  /** @type {string[]} */
  const missing = []

  const pick = (label, value, fallback) => {
    if (value === null || value === undefined) {
      missing.push(label)
      warnings.push(`${label} 没解析到，沿用内置值`)
      return fallback
    }
    return value
  }

  const baseUrl = pick("BASE", pyString(src, "BASE"), FALLBACK.baseUrl)
  const firstLoginFull = pick("FIRST_LOGIN_PATH", pyString(src, "FIRST_LOGIN_PATH"), null)
  const tasksFull = pick("TASKS_PATH", pyString(src, "TASKS_PATH"), null)
  const completeFull = pick("COMPLETE_PATH", pyString(src, "COMPLETE_PATH"), null)

  // 前缀从三条完整路径里取「最长公共段」，避免其中一条写法不同就错位。
  const splitPaths = [firstLoginFull, tasksFull, completeFull].filter(Boolean)
  let prefix = null
  let firstLoginPath = FALLBACK.firstLoginPath
  let tasksPath = FALLBACK.tasksPath
  let completePath = FALLBACK.completePath
  if (splitPaths.length) {
    const splits = splitPaths.map(splitPrefix).filter(Boolean)
    if (splits.length) {
      // 以 first-login 的切法为准（它最稳定），其余用同一 prefix 反算，
      // 保证三条路径共享一份前缀 —— 混用两个前缀一定 404。
      const ref = splits[0]
      prefix = ref.prefix
      const strip = (full) => (full && full.startsWith(prefix) ? full.slice(prefix.length) : null)
      firstLoginPath = strip(firstLoginFull) ?? FALLBACK.firstLoginPath
      tasksPath = strip(tasksFull) ?? FALLBACK.tasksPath
      completePath = strip(completeFull) ?? FALLBACK.completePath
      if (firstLoginFull && !strip(firstLoginFull)) warnings.push("FIRST_LOGIN_PATH 与公共前缀不匹配，用的是内置路径")
      if (tasksFull && !strip(tasksFull)) warnings.push("TASKS_PATH 与公共前缀不匹配，用的是内置路径")
      if (completeFull && !strip(completeFull)) warnings.push("COMPLETE_PATH 与公共前缀不匹配，用的是内置路径")
    }
  } else {
    warnings.push("一条端点路径都没解析到，端点全用内置值")
  }

  const okCode = pick("SUCCESS_CODE", pyString(src, "SUCCESS_CODE"), FALLBACK.okCode)
  const authCodes = pick("AUTH_ERROR_CODES", pyStrTuple(src, "AUTH_ERROR_CODES"), FALLBACK.authErrorCodes.slice())
  const totalPointsRaw = pyInt(src, "TOTAL_POINTS")
  const tasks = pick("TASKS", pyTasks(src), FALLBACK.tasks.map((t) => ({ ...t })))

  // 总分优先信上游的 TOTAL_POINTS；没有就按任务表求和 —— 这比写死 10000 强，
  // 上游加一项任务而忘了改 TOTAL_POINTS 时，界面上也不会出现「超额」。
  const sumPoints = tasks.reduce((sum, t) => sum + (Number(t.points) || 0), 0)
  let totalPoints = totalPointsRaw ?? sumPoints
  if (totalPointsRaw !== null && totalPointsRaw !== sumPoints) {
    warnings.push(`TOTAL_POINTS=${totalPointsRaw} 与任务表合计 ${sumPoints} 不一致，以任务表为准`)
    totalPoints = sumPoints
  }

  return {
    constants: {
      baseUrl,
      prefix: prefix ?? "/api/v1",
      firstLoginPath,
      tasksPath,
      completePath,
      okCode,
      authErrorCodes: authCodes,
      totalPoints,
      // 上游原文声明的总分（可能 null）。与 totalPoints 分开保留：
      // totalPoints 是「以任务表为准」的可用值，declaredTotalPoints 是
      // 上游自己写的那个数 —— lock 里两个都存，才能看出上游漏改。
      declaredTotalPoints: totalPointsRaw ?? sumPoints,
      tasks,
    },
    warnings,
    missing,
  }
}

