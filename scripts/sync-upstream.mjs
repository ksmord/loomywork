// scripts/sync-upstream.mjs 把上游 Loomy-Daily 的常量解析成我们的形状。
//
// # 用法
//
//   node scripts/sync-upstream.mjs                 生成 src/upstream.generated.mjs 与 upstream.lock.json
//   node scripts/sync-upstream.mjs --check         只探测，不写文件
//   node scripts/sync-upstream.mjs --file <path>   指定上游文件（默认 _ref/Loomy-Daily/loomy_daily.py）
//   node scripts/sync-upstream.mjs --url <url>     从网上取上游（CI 用，默认上游 raw 地址）
//
// # 退出码（CI 依赖，改这里等于改 CI 的语义）
//
//   0  已最新，无需动作
//   3  上游变了，需要重新生成
//   2  上游形状不符 —— 解析器认不出（常量被重构/改名/改成动态取值）
//   1  其它错误（文件取不到、网络失败、写盘失败）
//
// # 为什么 --check 要区分 2 和 3
//
// 「变了」和「认不出了」是两件完全不同的事：
//   3 = 上游正常演进，重生成就能对齐，CI 自动提 PR
//   2 = 上游重构，正则失效，**必须人改解析器**，自动提 PR 只会提出一版错的
// 混成一个退出码会让第 2 种情况悄悄提一版「常量没变」的空 PR。

import { readFileSync, writeFileSync, existsSync } from "node:fs"
import { createHash } from "node:crypto"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseUpstream } from "../src/upstream.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const OUT = join(ROOT, "src", "upstream.generated.mjs")
const LOCK = join(ROOT, "upstream.lock.json")

/** 上游默认位置。CI 里没有 _ref/，所以从 GitHub 取。 */
const DEFAULT_LOCAL = join(ROOT, "_ref", "Loomy-Daily", "loomy_daily.py")
const UPSTREAM_REPO = "L0NE-6/Loomy-Daily"
const UPSTREAM_BRANCH = "main"
const UPSTREAM_FILE = "loomy_daily.py"
const DEFAULT_URL = `https://raw.githubusercontent.com/${UPSTREAM_REPO}/${UPSTREAM_BRANCH}/${UPSTREAM_FILE}`

/** 解析命令行。只认长参数，不引入依赖。 */
function parseArgs(argv) {
  const out = { check: false, file: "", url: "" }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === "--check") out.check = true
    else if (a === "--file") out.file = argv[++i] ?? ""
    else if (a === "--url") out.url = argv[++i] ?? ""
    else if (!a.startsWith("--")) out.file = a // 兼容位置参数
  }
  return out
}

/** 取上游源码。显式 --url > 显式 --file > 本地默认 > 网络默认。 */
async function loadSource(args) {
  // ⚠ 优先级必须是「显式 > 隐式」。
  //
  // 之前写反过：`args.url || (existsSync(本地) ? "" : 网络默认)` —— 于是在
  // 没有 _ref/ 的沙盒/CI 里，即便调用方明明传了 --file，也会被拉去联网，
  // 一旦网络不通就整个挂死（实测：测试卡在 spawnSync 不返回）。
  if (args.url) {
    return { text: await fetchText(args.url), source: args.url }
  }
  if (args.file) {
    if (!existsSync(args.file)) throw new Error(`上游文件不存在：${args.file}`)
    return { text: readFileSync(args.file, "utf8"), source: args.file }
  }
  if (existsSync(DEFAULT_LOCAL)) {
    return { text: readFileSync(DEFAULT_LOCAL, "utf8"), source: DEFAULT_LOCAL }
  }
  return { text: await fetchText(DEFAULT_URL), source: DEFAULT_URL }
}

async function fetchText(url) {
  const res = await fetch(url, { headers: { "user-agent": "loomywork-sync" } })
  if (!res.ok) throw new Error(`取上游失败 HTTP ${res.status}：${url}`)
  return res.text()
}

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

/** 生成 upstream.generated.mjs 的完整文本。 */
function renderGenerated(constants, meta) {
  const lines = [
    "// ⚠ 自动生成，由 scripts/sync-upstream.mjs 从上游 Loomy-Daily 解析，手动编辑会被覆盖",
    `// source: ${meta.source}`,
    `// sha256: ${meta.sha256}`,
    `// fetchedAt: ${meta.fetchedAt}`,
    ...meta.warnings.map((w) => `// warning: ${w}`),
    ...meta.missing.map((m) => `// missing: ${m}`),
    "",
    `export const BASE_URL = ${JSON.stringify(constants.baseUrl)}`,
    `export const POINTS_PREFIX = ${JSON.stringify(constants.prefix)}`,
    `export const FIRST_LOGIN_PATH = ${JSON.stringify(constants.firstLoginPath)}`,
    `export const TASKS_PATH = ${JSON.stringify(constants.tasksPath)}`,
    `export const COMPLETE_PATH = ${JSON.stringify(constants.completePath)}`,
    `export const OK_CODE = ${JSON.stringify(constants.okCode)}`,
    `export const AUTH_ERROR_CODES = ${JSON.stringify(constants.authErrorCodes)}`,
    `export const TOTAL_POINTS = ${constants.totalPoints}`,
    `export const TASK_DEFS = Object.freeze(${JSON.stringify(constants.tasks)})`,
    `export const UPSTREAM_META = Object.freeze(${JSON.stringify(meta)})`,
    "",
  ]
  return lines.join("\n")
}

/** 生成 upstream.lock.json 的完整文本（供 summary.mjs 与 PR diff 使用）。 */
function renderLock(constants, meta) {
  const lock = {
    meta: {
      repo: UPSTREAM_REPO,
      branch: UPSTREAM_BRANCH,
      file: UPSTREAM_FILE,
      source: meta.source,
      fetchedAt: meta.fetchedAt,
      sha256: meta.sha256,
    },
    spec: {
      baseUrl: constants.baseUrl,
      pointsPrefix: constants.prefix,
      firstLoginPath: constants.firstLoginPath,
      tasksPath: constants.tasksPath,
      completePath: constants.completePath,
      okCode: constants.okCode,
      authErrorCodes: constants.authErrorCodes,
      totalPoints: constants.totalPoints,
      declaredTotalPoints: constants.declaredTotalPoints,
      taskDefs: constants.tasks,
      warnings: meta.warnings,
    },
  }
  return JSON.stringify(lock, null, 2) + "\n"
}

async function main() {
  const args = parseArgs(process.argv.slice(2))

  let source
  try {
    source = await loadSource(args)
  } catch (error) {
    console.error(String(error?.message ?? error))
    process.exit(1)
  }

  const { constants, warnings, missing } = parseUpstream(source.text)
  const digest = sha256(source.text)

  // 解析器认不出任何一项 —— 这是「上游重构了」，不是「上游变了」。
  // 只有 TASKS 和端点全丢才算形状不符；少一两项是有兜底的正常情况。
  const shapeBroken = missing.includes("TASKS_PATH") && missing.includes("FIRST_LOGIN_PATH")
  if (typeof constants.declaredTotalPoints === "undefined") {
    // parseUpstream 没给这个字段时，用它自己算出来的总分顶上，
    // 免得 lock 里少一个 key 让 summary.mjs 报 undefined。
    constants.declaredTotalPoints = constants.totalPoints
  }

  const meta = {
    source: source.source,
    fetchedAt: new Date().toISOString(),
    sha256: digest,
    warnings,
    missing,
  }

  const nextGenerated = renderGenerated(constants, meta)
  const nextLock = renderLock(constants, meta)

  const oldGenerated = existsSync(OUT) ? readFileSync(OUT, "utf8") : ""
  const oldLock = existsSync(LOCK) ? readFileSync(LOCK, "utf8") : ""

  if (shapeBroken) {
    console.error("上游形状不符：TASKS_PATH 与 FIRST_LOGIN_PATH 都没解析到，解析器需要跟着改。")
    if (missing.length) console.error(`缺失项：${missing.join(", ")}`)
    process.exit(2)
  }

  // 判据只认「协议内容变了没有」。
  //
  // ⚠ 绝不能拿全文比：`fetchedAt` 每次运行都不同，全文比会让 --check
  // 永远返回 3，CI 于是每 6 小时提一个「只改了一行时间」的空 PR。
  // 实测踩过：第一次跑 --check 就报「上游有变化」，但 diff 里只有时间。
  const protocolChanged = !oldLock ? true : (() => {
    try {
      const before = JSON.parse(oldLock).spec
      const after = JSON.parse(nextLock).spec
      return JSON.stringify(before) !== JSON.stringify(after)
    } catch {
      return true // 旧 lock 坏了，当作有变化，重生成是安全的
    }
  })()

  if (args.check) {
    if (!protocolChanged) {
      console.log("上游无变化")
      process.exit(0)
    }
    console.log("上游有变化，需要重新生成")
    process.exit(3)
  }

  // 写盘同样只按**协议内容**判断。
  //
  // 上面已经证明「全文比对」会被时间戳带偏；这里再挡一次，
  // 免得本地跑一次 sync 就把 generated 与 lock 的 fetchedAt 全刷掉，
  // 让真正的协议 diff 淹没在时间戳噪声里。
  if (!protocolChanged) {
    console.log("上游无变化，未写文件")
    process.exit(0)
  }

  writeFileSync(OUT, nextGenerated)
  writeFileSync(LOCK, nextLock)
  console.log(`已生成 ${OUT}`)
  console.log(`已生成 ${LOCK}`)
  if (warnings.length) console.log(`告警 ${warnings.length} 条：${warnings.join("；")}`)
  if (missing.length) console.log(`缺失 ${missing.length} 项：${missing.join(", ")}`)
  process.exit(0)
}

main().catch((error) => {
  console.error(String(error?.stack ?? error))
  process.exit(1)
})