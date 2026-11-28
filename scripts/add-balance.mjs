// add-balance.mjs 加「真实余额」读取，与供应商口径对齐。
//
// # 为什么
//
// 供应商面板显示「余额 20000 = 永久 15000 + 今日 5000」，
// 我们的页面却显示「已领取 10000」—— 那是 8 项任务的**分值总和**，
// 不是账本余额。两者语义完全不同，用户看到两个数字对不上必然困惑。
//
// # 供应商的计算（magpie-plugin-loomy-auth/src/api.mjs:155）
//
//   GET /api/v1/points/balance
//   permanent = data.balance            ← 永久积分（核心字段，读不到就返回 null，不编造 0）
//   daily     = data.dailyBalance ?? 0
//   total     = data.availableBalance ?? permanent + daily
//
// 这里照抄同一套口径，一个字段都不改 —— 两边必须显示同一个数。

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../src/points.mjs", import.meta.url)
let src = readFileSync(FILE, "utf8")

if (src.includes("fetchBalance")) {
  console.log("已存在 fetchBalance，跳过")
  process.exit(0)
}

const fn = `
/**
 * 读**真实账本余额**（与供应商面板同口径）。
 *
 * # 与 fetchTasks 的 earned 不是一回事
 *
 *   fetchTasks.earned   8 项任务分值的合计，上限 10000，是「进度」
 *   fetchBalance.total  账本余额，含每日赠送与消费，
 *                       是供应商面板上「余额」那个数
 *
 * 界面要把「余额」显示成后者，否则和 magpie 供应商页面对不上。
 *
 * # 字段口径（照抄 magpie-plugin-loomy-auth/src/api.mjs）
 *
 *   permanent = data.balance             永久积分；读不到返回 null，绝不编造 0
 *   daily     = data.dailyBalance ?? 0   今日赠送额度
 *   total     = data.availableBalance ?? permanent + daily
 *
 * @returns {Promise<{permanent: number, daily: number, total: number}|>}
 *   读不到核心字段时返回 null —— 让上层显示「—」，不要显示 0
 */
export async function fetchBalance(opts) {
  const data = await callPoints({ ...opts, path: BALANCE_PATH, method: "GET" })

  const readNum = (v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined)

  const permanent = readNum(data?.balance)
  // balance 是核心字段：读不到说明上游形状变了，不编造成 0
  if (permanent === undefined) return null

  const daily = readNum(data?.dailyBalance) ?? 0
  const total = readNum(data?.availableBalance) ?? permanent + daily

  return { permanent, daily, total }
}

`

// 插在 fetchTasks 定义之前
const anchor = `/**\n * 读任务清单与进度。`
if (!src.includes(anchor)) {
  console.error("未找到 fetchTasks 锚点")
  process.exit(1)
}
src = src.replace(anchor, fn + anchor)

writeFileSync(FILE, src)
console.log("已加 fetchBalance")
console.log("需要常量 BALANCE_PATH，下一步补")
console.log("fetchBalance:", src.includes("export async function fetchBalance"))