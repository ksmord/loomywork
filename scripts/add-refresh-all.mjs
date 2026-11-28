// add-refresh-all.mjs 给 server.mjs 加 POST/GET /api/refresh-all。
//
// 语义：逐个账号读一次上游任务清单，**每个号都读**（不像 claim-all 会跳过已领完的）。
// 读到的结果落 store，前端直接拿刷新后的 accountView。

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../server.mjs", import.meta.url)
let src = readFileSync(FILE, "utf8")

if (src.includes("/api/refresh-all")) {
  console.log("已存在 refresh-all 路由，跳过")
  process.exit(0)
}

// ── 1) import ────────────────────────────────────────────────
const importAnchor = `import { claimAllAccounts } from "./src/batch.mjs"`
if (!src.includes(importAnchor)) {
  console.error("未找到 batch import 锚点")
  process.exit(1)
}
src = src.replace(
  importAnchor,
  `${importAnchor}\nimport { refreshAllAccounts } from "./src/batch-refresh.mjs"`,
)

// ── 2) 路由：插在 claim-all 块之后、404 之前 ───────────────────
const routeAnchor = `    return sendJson(res, 404, { ok: false, error: "not found" })
  }`

const routeBlock = `    // ── 全部账号读取上游进度 ──────────────────────────────
    //
    // 每个账号都读一次，不管 unclaimed 是不是 0 —— 用户点这个按钮
    // 就是要「确认今天到底领完没有」，跳过已领完的号反而违背意图。
    if (path === "/api/refresh-all" && (req.method === "POST" || req.method === "GET")) {
      if (inflight.size > 0) {
        return sendJson(res, 200, {
          ok: false,
          error: "有账号正在处理，等它跑完再点",
        })
      }

      const list = readAccounts(configDir)
      if (!Array.isArray(list) || !list.length) {
        return sendJson(res, 200, { ok: false, error: "没读到账号" })
      }

      const batchKey = "__refresh-all__"
      const task = (async () => {
        const outcome = await refreshAllAccounts({
          accounts: list,
          labelOf: (a) => String(publicAccount(a).accountId ?? a.uid),
          view: (uid) => {
            const cached = store.get(uid)
            const snapshot = cached?.tasks ?? null
            return snapshot
              ? {
                  unclaimed: snapshot.unclaimed ?? null,
                  earned: snapshot.earned ?? 0,
                  total: snapshot.total ?? null,
                  tasks: snapshot.tasks ?? null,
                }
              : null
          },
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
          read: async ({ account }) => {
            const snapshot = await fetchTasks({
              baseUrl,
              session: account.session,
              fetchImpl: doFetch,
            })
            store.set(account.uid, {
              at: Date.now(),
              dailyBalance: snapshot.dailyBalance ?? null,
              earned: snapshot.earned ?? 0,
              total: snapshot.total ?? TOTAL_POINTS,
              unclaimed: snapshot.unclaimed ?? null,
              settled: snapshot.settled ?? null,
              upstreamEarned: snapshot.upstreamEarned ?? null,
              tasks: snapshot.tasks ?? null,
            })
            return { ok: true }
          },
          log: (m) => log.info?.(\`[loomywork] \${m}\`),
        })

        return {
          ok: true,
          batch: outcome.items,
          summary: outcome.summary,
          totals: outcome.totals,
          accounts: readAccounts(configDir).map(accountView),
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
console.log("已写入 /api/refresh-all")
console.log("import:", src.includes('from "./src/batch-refresh.mjs"'))
console.log("route:", src.includes('"/api/refresh-all"'))