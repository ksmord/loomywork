// fix-store-api.mjs 修正批量路由里的 store 调用。
//
// # 错在哪
//
// 我照着 REST 的直觉写了 store.set(uid, {...})，但 state.mjs 暴露的是：
//
//   store.write(uid, patch)   // patch 会合并进已有快照
//   store.get(uid)            // 读
//
// 更关键的一点：store.write 存的是 { at, tasks }, 其中 tasks 是**整个
// fetchTasks 快照**（含 unclaimed/earned/total 等），不是单独的 tasks 数组。
// 我写成了扁平结构 + 用 set，于是缓存里 unclaimed 永远是 undefined。
//
// 证据：单号 /api/refresh 明明读到 unclaimed:0，批量读完之后 accounts 里
// 还是 null —— 写进 store 的形状不对，accountView 取不到。

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../server.mjs", import.meta.url)
let src = readFileSync(FILE, "utf8")

// claim-all 与 refresh-all 里各有一处写缓存，形状统一成 store.write(uid, {at, tasks})
const BAD_CLAIM = `            store.set(account.uid, {
              at: Date.now(),
              dailyBalance: read.dailyBalance ?? null,
              earned: read.earned ?? 0,
              total: read.total ?? TOTAL_POINTS,
              unclaimed: read.unclaimed ?? null,
              settled: read.settled ?? null,
              upstreamEarned: read.upstreamEarned ?? null,
              tasks: read.tasks ?? null,
            })`

const GOOD = `            store.write(account.uid, { at: Date.now(), tasks: read })`

const BAD_REFRESH = `            store.set(account.uid, {
              at: Date.now(),
              dailyBalance: snapshot.dailyBalance ?? null,
              earned: snapshot.earned ?? 0,
              total: snapshot.total ?? TOTAL_POINTS,
              unclaimed: snapshot.unclaimed ?? null,
              settled: snapshot.settled ?? null,
              upstreamEarned: snapshot.upstreamEarned ?? null,
              tasks: snapshot.tasks ?? null,
            })`

const GOOD_REFRESH = `            store.write(account.uid, { at: Date.now(), tasks: snapshot })`

let fixed = 0

if (src.includes(BAD_CLAIM)) {
  src = src.replace(BAD_CLAIM, GOOD)
  fixed += 1
  console.log("已修 claim-all 的写缓存")
}

if (src.includes(BAD_REFRESH)) {
  src = src.replace(BAD_REFRESH, GOOD_REFRESH)
  fixed += 1
  console.log("已修 refresh-all 的写缓存")
}

if (fixed === 0) {
  console.log("未匹配到目标片段，请人工核对")
  process.exit(1)
}

// 兜底：任何残留的 store.set 都要报出来
const leftover = src.split("store.set(").length - 1
writeFileSync(FILE, src)
console.log(`共修 ${fixed} 处；残留 store.set = ${leftover}`)
console.log("store.write 出现次数:", src.split("store.write(").length - 1)