// server.mjs 侧边页的后端 —— 页面自己的 origin，不受 magpie 沙盒 CSP 限制。
//
// # 为什么必须有这个进程
//
// magpie 的插件页是**沙盒 iframe**（sandbox="allow-scripts"，CSP connect-src 'none'）：
// 页面里不能 fetch、不能 WebSocket。「读两个账号的任务进度」「点一下领 8 项奖励」
// 这两件事都需要实时数据，画不出来。magpie 官方给的解法是 magpie.page.service：
// 页面只是**带路页**，把自己导航到本服务上；导航之后就是插件自己的 origin。
//
// # 一条贯穿全文件的规则：GET 零上游请求
//
//   GET  /api/accounts  只读 plugin-auth.json + 本机缓存
//   GET  /api/tasks     只读本机缓存文件
//   GET  /api/health    纯内存
//
// 真打上游的动作必须由**用户点击**触发：
//
//   POST /api/refresh      读一次上游任务清单（不写上游）
//   POST /api/claim        领指定 / 全部未完成的任务
//   POST /api/first-login  刷新每日赠送积分
//
// 页面在沙盒里只能走 JSONP（GET + ?cb=），所以三个写入口同时收 POST(JSON body)
// 和 GET(query)。直连 4392 时前端走 POST；插件页里前端走 JSONP。
//
// 这条不是洁癖：面板一打开就打 2 个账号的上游，等于每次看进度都在烧请求预算。

import { createServer } from "node:http"
import { readFileSync, existsSync } from "node:fs"
import { dirname, extname, join, normalize, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { homedir } from "node:os"

import { DEFAULT_PORT, DEFAULT_BASE_URL, PROVIDER, TASK_DEFS, TOTAL_POINTS } from "./src/constants.mjs"
import { readAccounts, resolveAccount, publicAccount } from "./src/accounts.mjs"
import { createStateStore } from "./src/state.mjs"
import { fetchTasks, firstLogin, PointsError } from "./src/points.mjs"
import { claimTasks } from "./src/claim.mjs"
import { claimAllAccounts } from "./src/batch.mjs"
import { refreshAllAccounts } from "./src/batch-refresh.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const PAGE_DIR = join(HERE, "page")

/**
 * 求缓存落盘目录。
 *
 * # 为什么不直接写 magpie 的 configDir
 *
 * configDir 是**只该读**的地方（里面是 plugin-auth.json、plugins.json、
 * 各种 magpie 自己的状态）。往里写文件等于污染别人的配置目录 ——
 * 我一开始就犯过这个错，把 loomywork-state.json 写进了 magpie 的
 * 配置根目录。缓存属于本插件，就该待在本插件自己的目录里。
 *
 * 顺序：显式 LOOMYWORK_DATA_DIR > 本插件目录下的 data/
 */
function resolveDataDir() {
  const explicit = String(process.env.LOOMYWORK_DATA_DIR ?? "").trim()
  if (explicit) return explicit
  return join(HERE, "data")
}

/**
 * 找 magpie 的配置目录（只读）。
 *
 * # 为什么要自己找，而不是只读环境变量
 *
 * 从 magpie 内部加载插件时，宿主会注入 configDir；但**单独跑
 * `node server.mjs` 时没有任何环境变量**（nohup / 前台启动都会丢），
 * 于是账号一个都读不到，而界面只会显示「未配置」—— 这种失败方式
 * 太难排查了。所以按已知位置逐个试探，只认**确实存在
 * plugin-auth.json** 的那个目录。
 *
 * 顺序：显式传入 > 环境变量 > 约定位置。
 */
function resolveConfigDir(explicit) {
  // Termux 的绝对路径先摆上：这是本机实际在用的位置。
  // 不能只靠 homedir() —— 进程用不同身份启动时 homedir() 会变成
  // /root 或 /，于是明明目录在那儿却读不到，界面只显示「未配置」。
  const TERMUX_HOME = "/data/data/com.termux/files/home"

  const candidates = [
    explicit,
    process.env.MAGPIE_CONFIG_DIR,
    process.env.HOME ? join(process.env.HOME, ".config", "magpie") : "",
    join(TERMUX_HOME, ".config", "magpie"),
    join(homedir(), ".config", "magpie"),
    join(homedir(), ".magpie"),
  ].filter((p) => typeof p === "string" && p)

  for (const dir of candidates) {
    try {
      if (existsSync(join(dir, "plugin-auth.json"))) return dir
    } catch {
      // 目录不可读就继续试下一个。
    }
  }
  return candidates[0] ?? ""
}

/**
 * 同端口只 listen 一次。
 *
 * magpie 会**在同一个进程里**多次加载插件（更新、开关、热重载），而
 * LoomyWorkPage 每次都会被调用。重复 listen 同一端口 = EADDRINUSE。
 *
 * @type {Map<number, {port: number, close: () => Promise<void>}>}
 */
const running = new Map()

const MIME = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
})

/** 本地私有服务：别让浏览器把旧版本缓存住。 */
function commonHeaders() {
  return {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  }
}

/**
 * CORS。
 *
 * # 必须允许 `` origin（实测踩过）
 *
 * magpie 把插件页装进 `sandbox="allow-scripts"` 的 iframe，**没有**
 * `allow-same-origin`。于是即便页面已经导航到 127.0.0.1:4392，
 * 浏览器仍把它当成**不透明 origin**，发出的请求 `Origin: null`。
 *
 * 一开始只放行 `127.0.0.1|localhost`，结果 null 被拒，
 * 页面里每个 fetch 都变成 `Failed to fetch` —— 而这个报错跟跨域、
 * 跟服务没起来长得一模一样，极难分辨。
 *
 * 这个服务只监听回环地址、只读本机缓存，放行 null 是安全的。
 */
function corsHeaders(origin) {
  const raw = String(origin == null ? "null" : origin)
  // 沙盒 iframe 没有 allow-same-origin，Origin 是字符串 "null"；
  // 也见过空串。两种都必须回显原值，否则浏览器判 CORS 失败。
  const opaque = raw === "null" || raw === ""
  const loop = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(raw)
  if (!opaque && !loop) return { vary: "origin" }
  return {
    "access-control-allow-origin": opaque ? "null" : raw,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    vary: "origin",
  }
}

/** 允许的 JSONP 回调名：`foo`、`ns.foo`。绝不把任意字符串拼进响应体。 */
const JSONP_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z_$][A-Za-z0-9_$]*)*$/

/** 从请求 URL 里取 JSONP 回调名，不合法就当作没有。 */
function jsonpCallback(res) {
  try {
    const raw = new URL(String(res.req?.url ?? "/"), "http://127.0.0.1").searchParams.get("cb")
    if (raw && JSONP_NAME.test(raw)) return raw
  } catch {}
  return ""
}

/**
 * 回一个 JSON。
 *
 * # 为什么这里要顺手支持 JSONP
 *
 * magpie 给插件页下的 CSP 是（实测响应头原文）：
 *
 *   default-src 'none'; connect-src 'none';
 *   script-src https://127.0.0.1:3430/_magpie/plugin/<token>/ …
 *
 * `connect-src 'none'` 意味着页面里**一行 fetch 都发不出去**，
 * 不管同源还是跨域，都是 `Failed to fetch`。但 `script-src` 放行了
 * 整条插件前缀 —— 而插件后端恰好被代理在
 * `/_magpie/plugin/<token>/_magpie/service/` 之下，就在这个前缀里。
 *
 * 于是唯一能出网的通道是 `<script src>`：页面插一个 script，服务端把
 * JSON 包进 `cb({...})` 吐回来，脚本一执行就拿到数据。这就是 JSONP
 * 在 2026 年还活着的原因 —— 沙盒 CSP 把别的路全堵死了。
 *
 * 名字做了白名单校验，且这里的响应体只可能是「回调名 + 我们自己的
 * JSON」，不存在把用户输入拼进代码的路径。
 */
function sendJson(res, status, body) {
  const cb = jsonpCallback(res)
  if (cb) {
    const text = `${cb}(${JSON.stringify(body)})`
    res.writeHead(status, {
      ...commonHeaders(),
      ...corsHeaders(res.req?.headers?.origin),
      "content-type": "text/javascript; charset=utf-8",
      "content-length": Buffer.byteLength(text),
    })
    res.end(text)
    return
  }
  const text = JSON.stringify(body)
  res.writeHead(status, {
    ...commonHeaders(),
    ...corsHeaders(res.req?.headers?.origin),
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
  })
  res.end(text)
}

/**
 * 取请求参数。
 *
 * POST 走 JSON body；GET 走 query —— 因为 JSONP 只能用 GET。
 * `keys` 允许逗号分隔，省掉一层 JSON 编码。
 */
async function readParams(req, url) {
  if (req.method === "GET") {
    /** @type {Record<string, any>} */
    const out = {}
    for (const [k, v] of url.searchParams) {
      if (k === "cb" || k === "_t") continue
      out[k] = v
    }
    if (typeof out.keys === "string") out.keys = out.keys ? out.keys.split(",").filter(Boolean) : []
    return out
  }
  return readBody(req)
}

/** 读请求体，有上限 —— 别让人往内存里灌东西。 */
function readBody(req, limit = 64 * 1024) {
  return new Promise((resolveBody, rejectBody) => {
    let size = 0
    /** @type {Buffer[]} */
    const chunks = []
    req.on("data", (chunk) => {
      size += chunk.length
      if (size > limit) {
        rejectBody(new Error("请求体过大"))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8").trim()
      if (!text) return resolveBody({})
      try {
        resolveBody(JSON.parse(text))
      } catch {
        rejectBody(new Error("请求体不是合法 JSON"))
      }
    })
    req.on("error", rejectBody)
  })
}

/**
 * 启动侧边页服务。
 *
 * @param {object} [opts]
 * @param {number} [opts.port]       由 magpie 通过 options 注入
 * @param {string} [opts.configDir]  magpie 配置目录（读 plugin-auth.json）
 * @param {string} [opts.baseUrl]    覆盖上游根地址
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {object} [opts.log]
 * @param {boolean} [opts.retry]     端口占用时反复重试（页面服务的语义）
 * @returns {Promise<{port: number, close: () => Promise<void>, url: string}>}
 */
export async function startServer(opts = {}) {
  const wantPort = Number(opts.port ?? process.env.PAGESVC_PORT ?? DEFAULT_PORT) || DEFAULT_PORT
  const existing = running.get(wantPort)
  if (existing) return { ...existing, url: `http://127.0.0.1:${existing.port}/` }

  const baseUrl = String(opts.baseUrl || process.env.LOOMYWORK_BASE_URL || DEFAULT_BASE_URL)
  const configDir = resolveConfigDir(opts.configDir ?? "")
  const doFetch = opts.fetchImpl ?? ((...args) => globalThis.fetch(...args))
  const log = opts.log ?? console
  const store = createStateStore(resolveDataDir())
  const startedAt = Date.now()

  /** 登录失效要记住，避免每次打开面板都去撞同一个 401。 */
  /** @type {Map<string, {at: number, message: string}>} */
  const authFailures = new Map()
  /** 正在跑的领取（防连点）。 */
  /** @type {Map<string, Promise<any>>} */
  const inflight = new Map()

  /**
   * 单账号完整视图。
   *
   * # 为什么 cachedAt 必须单独给出去
   *
   * 界面要能区分「这是 10 分钟前的快照」和「这是刚读的」。合成一个字段
   * 之后，用户会把昨天的进度当今天的。
   */
  function accountView(a) {
    const cached = store.get(a.uid)
    const failure = authFailures.get(a.uid) ?? null
    const snapshot = cached?.tasks ?? null
    return {
      ...publicAccount(a),
      cachedAt: cached?.at ?? 0,
      dailyBalance: snapshot?.dailyBalance ?? null,
      earned: snapshot?.earned ?? 0,
      total: snapshot?.total ?? TOTAL_POINTS,
      unclaimed: snapshot?.unclaimed ?? null,
      settled: snapshot?.settled ?? null,
      tasks: snapshot?.tasks ?? null,
      upstreamEarned: snapshot?.upstreamEarned ?? null,
      // 账本余额：供应商面板显示的「余额」就是它（永久 + 今日）
      balance: snapshot?.balance ?? null,
      lastClaim: cached?.lastClaim ?? null,
      authError: failure?.message ?? null,
      authErrorAt: failure?.at ?? 0,
    }
  }

  function snapshotAll() {
    const accounts = readAccounts(configDir)
    return {
      ok: true,
      provider: PROVIDER,
      configDir: configDir ? "已配置" : "未配置",
      accountCount: accounts.length,
      accounts: accounts.map(accountView),
      definitions: TASK_DEFS,
      totalPoints: TOTAL_POINTS,
      uptimeMs: Date.now() - startedAt,
    }
  }

  /**
   * 取账号 + 打上游。统一在这里把 PointsError 的 auth 语义翻译成
   * 「给这个号标上登录失效」，避免每个调用点各写一遍。
   */
  async function withAccount(ref, fn) {
    const accounts = readAccounts(configDir)
    if (!accounts.length) {
      return { ok: false, status: 409, error: "magpie 里没有已登录的 Loomy 账号" }
    }
    const account = resolveAccount(accounts, ref)
    if (!account) return { ok: false, status: 404, error: `找不到账号：${ref}` }
    try {
      const result = await fn(account)
      authFailures.delete(account.uid)
      return { ok: true, account, result }
    } catch (error) {
      if (error instanceof PointsError && error.auth) {
        authFailures.set(account.uid, { at: Date.now(), message: error.message })
      }
      const message = error instanceof PointsError ? error.message : String(error?.message ?? error)
      return {
        ok: false,
        status: error instanceof PointsError && error.auth ? 401 : 502,
        error: message,
        uid: account.uid,
      }
    }
  }

  // ── 路由 ────────────────────────────────────────────────────────────────

  async function handleApi(req, res, url) {
    const path = url.pathname

    if (path === "/api/health") {
      return sendJson(res, 200, {
        ok: true,
        provider: PROVIDER,
        pid: process.pid,
        startedAt,
        uptimeMs: Date.now() - startedAt,
        cacheFile: store.file || null,
      })
    }

    // —— 只读（零上游请求）——
    if (path === "/api/accounts" && req.method === "GET") {
      return sendJson(res, 200, snapshotAll())
    }

    if (path === "/api/tasks" && req.method === "GET") {
      const uid = url.searchParams.get("uid") ?? ""
      const accounts = readAccounts(configDir)
      const account = resolveAccount(accounts, uid)
      if (!account) {
        return sendJson(res, 200, { ok: true, accounts: accounts.map(accountView), definitions: TASK_DEFS })
      }
      return sendJson(res, 200, { ok: true, account: accountView(account), definitions: TASK_DEFS })
    }

    // —— 写入口：POST 走 JSON body，GET+cb= 走 JSONP（页面 CSP 只有 script 能出网）——

    if (path === "/api/refresh" && (req.method === "POST" || req.method === "GET")) {
      const body = await readParams(req, url)
      const outcome = await withAccount(body.uid, async (account) => {
        const snapshot = await fetchTasks({ baseUrl, session: account.session, fetchImpl: doFetch })
        store.write(account.uid, { at: Date.now(), tasks: snapshot })
        return snapshot
      })
      if (!outcome.ok) return sendJson(res, outcome.status, outcome)
      return sendJson(res, 200, { ok: true, account: accountView(outcome.account) })
    }

    if (path === "/api/first-login" && (req.method === "POST" || req.method === "GET")) {
      const body = await readParams(req, url)
      const outcome = await withAccount(body.uid, async (account) =>
        firstLogin({ baseUrl, session: account.session, fetchImpl: doFetch }),
      )
      if (!outcome.ok) return sendJson(res, outcome.status, outcome)
      // 日额度变了但任务进度没变 —— 只补日额度，不动任务快照。
      const cached = store.get(outcome.account.uid)
      if (cached?.tasks) {
        store.write(outcome.account.uid, {
          tasks: { ...cached.tasks, dailyBalance: outcome.result.dailyBalance },
        })
      }
      return sendJson(res, 200, {
        ok: true,
        dailyBalance: outcome.result.dailyBalance,
        account: accountView(outcome.account),
      })
    }

    if (path === "/api/claim" && (req.method === "POST" || req.method === "GET")) {
      const body = await readParams(req, url)
      const keys = Array.isArray(body.keys) ? body.keys.map((k) => String(k)) : undefined

      // 同账号并发领取会让 before/after 快照互相污染，直接复用进行中的那一次。
      const lockKey = String(body.uid ?? "")
      const busy = inflight.get(lockKey)
      if (busy) return sendJson(res, 200, { ...(await busy), reused: true })

      const task = (async () => {
        const outcome = await withAccount(body.uid, async (account) =>
          claimTasks({
            baseUrl,
            session: account.session,
            fetchImpl: doFetch,
            keys,
            log: (m) => log.info?.(`[loomywork] ${account.uid} ${m}`),
          }),
        )
        if (!outcome.ok) return outcome

        const claim = outcome.result
        const cached = store.get(outcome.account.uid)
        // ⚠ 审计确认项 ③（服务端一侧）：claim.after 现在可能是 null。
        //
        // 回读失败时 claim.mjs 不再用「领取前快照」冒充「领取后观测」，
        // 而是明确返回 after: null。这里绝不能用 `{ ...null }` 去写缓存 ——
        // 那会把整份任务快照抹成只剩 dailyBalance，界面立刻变回「—」。
        // 没有新观测就保留旧快照，只更新 lastClaim 的结论。
        store.write(outcome.account.uid, {
          at: Date.now(),
          ...(claim.after
            ? { tasks: { ...claim.after, dailyBalance: cached?.tasks?.dailyBalance ?? null } }
            : {}),
          lastClaim: {
            at: Date.now(),
            summary: claim.summary,
            earnedDelta: claim.earnedDelta,
            expectedPoints: claim.expectedPoints,
            // 两条异常路径与成功路径现在都带 pointsConfirmed，不再出现 undefined。
            pointsConfirmed: claim.pointsConfirmed === true,
            results: claim.results,
            skipped: Array.isArray(claim.skipped) ? claim.skipped : [],
          },
        })
        return { ok: true, claim, account: accountView(outcome.account) }
      })()

      inflight.set(lockKey, task)
      try {
        const result = await task
        if (!result.ok) return sendJson(res, result.status, result)
        return sendJson(res, 200, result)
      } finally {
        inflight.delete(lockKey)
      }
    }

    // ── 全部账号一键领取 ──────────────────────────────────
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

      const list = readAccounts(configDir)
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
          // ⚠ 真 bug（2026-11-29 审计）：withAccount 的正常失败路径**不抛异常**，
          // 它直接返回 { ok:false, status, error }。原来的包装层无条件写
          // `return { ok: true, result: r }`，于是：
          //   withAccount → { ok:false, status:401, error:"登录失效" }
          //   → 没 throw → 包装层返回 { ok:true, result:{ ok:false,... } }
          //   → batch.mjs:119 `if (!run.ok)` 判 false，当成领取成功
          //   → 取 run.result.confirmed（undefined）→ confirmed=0
          //   → 该号显示「已全部领取」，登录失效被静默吞掉，用户永不重登。
          // 修法：内层的 ok 必须透传，不能无条件写 ok:true。
          withAccount: async (uid, fn) => {
            try {
              const r = await withAccount(uid, fn)
              return typeof r?.ok === "boolean" ? r : { ok: true, result: r }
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
            store.write(account.uid, { at: Date.now(), tasks: read })
            return { ok: true }
          },
          claim: async ({ account }) =>
            claimTasks({
              baseUrl,
              session: account.session,
              fetchImpl: doFetch,
              log: (m) => log.info?.(`[loomywork] ${account.uid} ${m}`),
            }),
          log: (m) => log.info?.(`[loomywork] ${m}`),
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

    // ── 全部账号读取上游进度 ──────────────────────────────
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
                  // ⚠ 余额口径必须一起透出：否则「全部刷新」的结果里只有
                  // 任务分 10000，和账号表的 20000 对不上。
                  balance: snapshot.balance ?? null,
                  tasks: snapshot.tasks ?? null,
                }
              : null
          },
          // ⚠ 同一个真 bug 的第二处（refresh-all）：内层 ok 必须透传。
          // 不然一个登录失效的号在「全部刷新」里会显示成「已全部领取」，
          // 用户以为今天没事了，实际那个号一项都没读到。
          withAccount: async (uid, fn) => {
            try {
              const r = await withAccount(uid, fn)
              return typeof r?.ok === "boolean" ? r : { ok: true, result: r }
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
            store.write(account.uid, { at: Date.now(), tasks: snapshot })
            return { ok: true }
          },
          log: (m) => log.info?.(`[loomywork] ${m}`),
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
  }

  function serveStatic(req, res, url) {
    let rel = decodeURIComponent(url.pathname)
    if (rel === "/" || rel === "") rel = "/index.html"
    // 目录穿越防护：normalize 之后必须仍在 PAGE_DIR 里。
    const target = resolve(PAGE_DIR, "." + normalize(rel))
    if (target !== PAGE_DIR && !target.startsWith(resolve(PAGE_DIR) + "/")) {
      res.writeHead(403, commonHeaders())
      return res.end("forbidden")
    }
    if (!existsSync(target)) {
      res.writeHead(404, { ...commonHeaders(), "content-type": "text/plain; charset=utf-8" })
      return res.end("not found")
    }
    const type = MIME[extname(target).toLowerCase()] ?? "application/octet-stream"
    const data = readFileSync(target)
    res.writeHead(200, { ...commonHeaders(), "content-type": type, "content-length": data.length })
    res.end(data)
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`)

    if (req.method === "OPTIONS") {
      res.writeHead(204, { ...commonHeaders(), ...corsHeaders(req.headers.origin) })
      return res.end()
    }

    if (url.pathname.startsWith("/api/")) {
      handleApi(req, res, url).catch((error) => {
        log.error?.(`[loomywork] ${error?.stack ?? error}`)
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
      })
      return
    }

    serveStatic(req, res, url)
  })

  // ── listen（端口占用时按 retry 语义重试）────────────────────────────────
  const wantRetry = opts.retry === true
  const deadline = Date.now() + 30_000

  await new Promise((resolveListen, rejectListen) => {
    function attempt() {
      server.once("error", (error) => {
        if (error?.code === "EADDRINUSE" && wantRetry && Date.now() < deadline) {
          setTimeout(attempt, 250)
          return
        }
        rejectListen(error)
      })
      server.listen(wantPort, "127.0.0.1", () => {
        server.removeAllListeners("error")
        resolveListen(undefined)
      })
    }
    attempt()
  })

  const actualPort = Number(/** @type {any} */ (server.address())?.port) || wantPort
  const handle = {
    port: actualPort,
    close: () =>
      new Promise((resolveClose) => {
        running.delete(actualPort)
        server.close(() => resolveClose(undefined))
      }),
  }
  running.set(actualPort, handle)
  log.info?.(`[loomywork] 侧边页 http://127.0.0.1:${actualPort}/`)
  return { ...handle, url: `http://127.0.0.1:${actualPort}/` }
}

/** 单独跑 `node server.mjs` 时的入口（调面板用）。 */
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  startServer({ port: Number(process.env.PAGESVC_PORT) || DEFAULT_PORT }).catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}