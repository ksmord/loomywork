// add-claim-all.mjs 给 server.mjs 加 POST/GET /api/claim-all。
//
// # 为什么用脚本改而不是手写
//
// server.mjs 有 558 行，claim 块内部逻辑复杂。手改容易破坏 inflight 锁和
// withAccount 的闭包边界。这里只做两处**精确锚点**插入：
//
//	1) import 区加一行
//	2) /api/claim 块之后、404 之前插入新路由

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../server.mjs", import.meta.url)
let src = readFileSync(FILE, "utf8")

if (src.includes("/api/claim-all")) {
  console.log("已存在 claim-all 路由，跳过")
  process.exit(0)
}

// ── 1) import ────────────────────────────────────────────────
const importAnchor = `import { claimTasks } from "./src/claim.mjs"`
if (!src.includes(importAnchor)) {
  console.error("未找到 claimTasks import 锚点")
  process.exit(1)
}
src = src.replace(
  importAnchor,
  `${importAnchor}\nimport { claimAllAccounts } from "./src/batch.mjs"`,
)

// ── 2) 路由 ──────────────────────────────────────────────────
// 锚点：claim 块的 finally 结束 + 紧随的 404
const routeAnchor = `    return sendJson(res, 404, { ok: false, error: "not found" })
  }`

const routeBlock = `    // ── 全部账号一键领取 ──────────────────────────────────
    //
    // 语义：逐个账号判断，已领完的跳过、没缓存的先读上游。
    // 串行执行，见 src/batch.mjs 顶部说明。
    if (path === "/api/claim-all" && (req.method === "POST" || req.method === "GET")) {
      const busyBefore = inflight.size > 0
      if (busyBefore) {
        return sendJson(res, 200, {
          ok: false,
          error: "有账号正在领取，等它跑完再点",
        })
      }

      const list = readAccounts({ configDir })
      if (!Array.isArray(list) || !list.length) {
        return sendJson(res, 200, { ok: false, error: "没读到账号" })
      }

      const batchKey = "__claim-all__"
      const task = (async () => {
        const outcome = await claimAllAccounts({
          accounts: list,
          labelOf: (a) => String(publicAccount(a).accountId ?? a.uid),
          view: (uid) => {
            const cached = store.get(uid)
            const snapshot = cached?.tasks ?? null
            return snapshot
              ? {
                  unclaimed: snapshot.unclaimed ?? null,
                  total: snapshot.total ?? null,
                  tasks: snapshot.tasks ?? null,
                }
              : null
          },
          isBusy: (uid) => inflight.has(uid),
          withAccount: async (uid, fn) => {
            try {
              const r = await withAccount(uid, fn)
              return { ok: true, result: r }
            } catch (error) {
              return {
                ok: false,
                status: error?.status ?? 0,
                error: String(error?.message ?? error),
              }
            }
          },
          refresh: async ({ account }) => {
            const read = await fetchTasks({
              baseUrl,
              session: account.session,
              fetchImpl: doFetch,
            })
            store.set(account.uid, {
              at: Date.now(),
              dailyBalance: read.dailyBalance ?? null,
              earned: read.earned ?? 0,
              total: read.total ?? TOTAL_POINTS,
              unclaimed: read.unclaimed ?? null,
              settled: read.settled ?? null,
              upstreamEarned: read.upstreamEarned ?? null,
              tasks: read.tasks ?? null,
            })
            return { ok: true }
          },
          claim: async ({ account }) =>
            claimTasks({
              baseUrl,
              session: account.session,
              fetchImpl: doFetch,
              log: (m) => log.info?.(\`[loomywork] \${account.uid} \${m}\`),
            }),
          log: (m) => log.info?.(\`[loomywork] \${m}\`),
        })

        return {
          ok: true,
          batch: outcome.items,
          summary: outcome.summary,
          totals: outcome.totals,
          accounts: readAccounts({ configDir }).map(accountView),
        }
      })()

      inflight.set(batchKey, task)
      try {
        const result = await task
        return sendJson(res, 200, result)
      } finally {
        inflight.delete(batchKey)
      }
    }

    return sendJson(res, 404, { ok: false, error: "not found" })
  }`

if (!src.includes(routeAnchor)) {
  console.error("未找到 404 锚点")
  process.exit(1)
}
src = src.replace(routeAnchor, routeBlock)

writeFileSync(FILE, src)
console.log("已写入 /api/claim-all")
console.log("import:", src.includes('from "./src/batch.mjs"'))
console.log("route:", src.includes('"/api/claim-all"'))