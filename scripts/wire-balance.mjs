// wire-balance.mjs 把真实余额并进 fetchTasks 的返回值。
//
// # 语义分离
//
//   余额（balance.total）  账本上的钱，供应商面板显示的就是这个 —— 20000
//   任务分（tasks 的合计）  8 项新手任务的进度，上限 10000
//   今日赠送（balance.daily）每日额度，5000
//   永久积分（balance.permanent）已到账的永久分，15000
//
// 之前界面把「任务分合计」当成「已领取积分」展示，于是显示 10000，
// 而供应商面板显示 20000（= 永久 15000 + 今日 5000）。两个数都对，
// 但表示的是不同的东西 —— 用户看到对不上。
//
// # 为什么并发读
//
// balance 与 tasks 是两个独立端点，互不依赖。串行会让「全部刷新」
// 慢一倍（5 个号 × 2 次请求 × ~150ms）。这里并发，任一侧失败都不影响另一侧。

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../src/points.mjs", import.meta.url)
let src = readFileSync(FILE, "utf8")

if (src.includes("balance,") && src.includes("Promise.all")) {
  console.log("已接入余额，跳过")
  process.exit(0)
}

const OLD = `export async function fetchTasks(opts) {
  const data = await callPoints({ ...opts, path: TASKS_PATH, method: "GET" })
  const rawMap = data?.tasks && typeof data.tasks === "object" ? data.tasks : {}`

const NEW = `export async function fetchTasks(opts) {
  // 账本余额与任务清单互不依赖，并发取。
  // balance 失败不能拖垮任务读取 —— 余额读不到就返回 null，界面显示「—」。
  const [data, balance] = await Promise.all([
    callPoints({ ...opts, path: TASKS_PATH, method: "GET" }),
    fetchBalance(opts).catch(() => null),
  ])
  const rawMap = data?.tasks && typeof data.tasks === "object" ? data.tasks : {}`

if (!src.includes(OLD)) {
  console.error("未找到 fetchTasks 开头")
  process.exit(1)
}
src = src.replace(OLD, NEW)

// 返回值里带上 balance
const OLD_RETURN = `    total: upstreamTotal ?? TOTAL_POINTS,
    unclaimed,
    settled: unclaimed === 0,
  }
}`

const NEW_RETURN = `    total: upstreamTotal ?? TOTAL_POINTS,
    unclaimed,
    settled: unclaimed === 0,
    // 账本余额：与供应商面板同口径。读不到就是 null，界面显示「—」。
    balance: balance
      ? {
          permanent: balance.permanent,
          daily: balance.daily,
          total: balance.total,
        }
      : null,
  }
}`

if (!src.includes(OLD_RETURN)) {
  console.error("未找到 fetchTasks 返回块")
  process.exit(1)
}
src = src.replace(OLD_RETURN, NEW_RETURN)

writeFileSync(FILE, src)
console.log("已接入余额")
console.log("Promise.all:", src.includes("Promise.all"))
console.log("返回 balance:", src.includes("balance: balance"))