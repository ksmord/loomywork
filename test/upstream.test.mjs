// 用真实上游文件验证解析器，再故意改坏几处看它会不会静默出错。
import { readFileSync } from "node:fs"
import { parseUpstream, FALLBACK } from "../src/upstream.mjs"

const SRC = "/sdcard/M/loomywork/_ref/Loomy-Daily/loomy_daily.py"
let pass = 0
let fail = 0

function check(name, cond, detail) {
  if (cond) {
    pass += 1
    console.log(`✔ ${name}`)
  } else {
    fail += 1
    console.log(`✘ ${name}${detail ? "  → " + detail : ""}`)
  }
}

// ── 1. 真实文件的解析结果 ──────────────────────────────────────────────
const real = readFileSync(SRC, "utf8")
const r = parseUpstream(real)

check("BASE", r.constants.baseUrl === "https://loomyad.xunfei.cn", r.constants.baseUrl)
check("prefix", r.constants.prefix === "/api/v1", r.constants.prefix)
check("firstLoginPath", r.constants.firstLoginPath === "/points/first-login", r.constants.firstLoginPath)
check("tasksPath", r.constants.tasksPath === "/onboarding/tasks", r.constants.tasksPath)
check("completePath", r.constants.completePath === "/onboarding/tasks/complete", r.constants.completePath)
check("okCode", r.constants.okCode === "000000", r.constants.okCode)
check("authErrorCodes", JSON.stringify(r.constants.authErrorCodes) === JSON.stringify(["020002", "100002"]), JSON.stringify(r.constants.authErrorCodes))
check("任务 8 项", r.constants.tasks.length === 8, String(r.constants.tasks.length))
check("总分 = 10000", r.constants.totalPoints === 10000, String(r.constants.totalPoints))
check("首项 key", r.constants.tasks[0].key === "first_message", r.constants.tasks[0]?.key)
check("末项 key", r.constants.tasks[7].key === "share_soul", r.constants.tasks[7]?.key)
check("末项分值 2000", r.constants.tasks[7].points === 2000, String(r.constants.tasks[7]?.points))
check("分组名保留原文", r.constants.tasks[0].group === "初识 Loomy", r.constants.tasks[0]?.group)
check("真实文件零告警", r.warnings.length === 0, JSON.stringify(r.warnings))

// 与内置兜底完全一致 —— 说明兜底值没写错
check("与 FALLBACK 一致", JSON.stringify(r.constants) === JSON.stringify({
  baseUrl: FALLBACK.baseUrl,
  prefix: "/api/v1",
  firstLoginPath: FALLBACK.firstLoginPath,
  tasksPath: FALLBACK.tasksPath,
  completePath: FALLBACK.completePath,
  okCode: FALLBACK.okCode,
  authErrorCodes: FALLBACK.authErrorCodes,
  totalPoints: FALLBACK.totalPoints,
  declaredTotalPoints: FALLBACK.totalPoints,
  tasks: FALLBACK.tasks,
}))

// ── 2. 上游升级：/api/v1 → /api/v2 ─────────────────────────────────────
const v2 = real
  .replace('"/api/v1/points/first-login"', '"/api/v2/points/first-login"')
  .replace('"/api/v1/onboarding/tasks"', '"/api/v2/onboarding/tasks"')
  .replace('"/api/v1/onboarding/tasks/complete"', '"/api/v2/onboarding/tasks/complete"')
const r2 = parseUpstream(v2)
check("v2 前缀跟着走", r2.constants.prefix === "/api/v2", r2.constants.prefix)
check("v2 端点仍正确", r2.constants.tasksPath === "/onboarding/tasks", r2.constants.tasksPath)

// ── 3. 上游加一项任务、改分值 ──────────────────────────────────────────
const grown = real.replace(
  '    ("遇见你的 AI 搭子", "share_soul", "把搭子分享给朋友", 2000),\n]',
  '    ("遇见你的 AI 搭子", "share_soul", "把搭子分享给朋友", 2000),\n    ("新板块", "new_task", "新任务", 3000),\n]',
)
const r3 = parseUpstream(grown)
check("新增任务被识别", r3.constants.tasks.length === 9, String(r3.constants.tasks.length))
check("新增任务 key", r3.constants.tasks[8].key === "new_task", r3.constants.tasks[8]?.key)
check("总分按任务表重算", r3.constants.totalPoints === 13000, String(r3.constants.totalPoints))
// 上游没改 TOTAL_POINTS（还是 10000），但任务表合计已 13000。
// 两个字段必须分开：totalPoints 用任务表的，declaredTotalPoints 留上游原文。
// 合成一个字段的话，就再也看不出「上游漏改 TOTAL_POINTS」这件事了。
check("declaredTotalPoints 保留上游原文", r3.constants.declaredTotalPoints === 10000, String(r3.constants.declaredTotalPoints))
check("分值不一致有告警", r3.warnings.some((w) => w.includes("不一致")), JSON.stringify(r3.warnings))

// ── 4. 上游改成动态取值 → 必须退回兜底而不是崩 ─────────────────────────
const dynamic = real.replace(
  'BASE = "https://loomyad.xunfei.cn"',
  'BASE = os.environ.get("LOOMY_BASE", "https://x.cn")',
)
const r4 = parseUpstream(dynamic)
check("BASE 动态时用兜底", r4.constants.baseUrl === FALLBACK.baseUrl, r4.constants.baseUrl)
check("BASE 缺失被记录", r4.missing.includes("BASE"), JSON.stringify(r4.missing))
check("其余项仍能解析", r4.constants.tasks.length === 8, String(r4.constants.tasks.length))

// ── 5. 空输入 / 垃圾输入 ───────────────────────────────────────────────
const r5 = parseUpstream("")
check("空输入不崩", r5.constants.tasks.length === 8, String(r5.constants.tasks.length))
check("空输入全走兜底", r5.constants.baseUrl === FALLBACK.baseUrl && r5.constants.okCode === FALLBACK.okCode)
check("空输入缺项 ≥ 7", r5.missing.length >= 7, JSON.stringify(r5.missing))

// ── 6. 任务表改成 dict 形态 → 解析失败但保留兜底 ────────────────────────
const asDict = real.replace(/TASKS = \[[\s\S]*?\n\]/, 'TASKS = {"first_message": 500}')
const r6 = parseUpstream(asDict)
check("dict 形态退回兜底任务表", r6.constants.tasks.length === 8 && r6.constants.tasks[0].key === "first_message")
check("dict 形态有告警", r6.warnings.some((w) => w.includes("TASKS")), JSON.stringify(r6.warnings))

// ── 7. 单引号写法 ──────────────────────────────────────────────────────
const singleQuote = real
  .replace('BASE = "https://loomyad.xunfei.cn"', "BASE = 'https://loomyad.xunfei.cn'")
  .replace('SUCCESS_CODE = "000000"', "SUCCESS_CODE = '000000'")
const r7 = parseUpstream(singleQuote)
check("单引号 BASE 可解析", r7.constants.baseUrl === "https://loomyad.xunfei.cn", r7.constants.baseUrl)
check("单引号 SUCCESS_CODE 可解析", r7.constants.okCode === "000000", r7.constants.okCode)

console.log(`\n# tests ${pass + fail}\n# pass ${pass}\n# fail ${fail}`)
process.exit(fail === 0 ? 0 : 1)