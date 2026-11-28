// app.js 侧边页的全部前端逻辑。
//
// # 一条铁律：打开页面只发一个请求
//
// 首屏只打 GET /api/accounts（本机缓存 + plugin-auth.json）。
// 「读上游进度」「刷新每日积分」「领取」全部是用户点击才发的 POST。
// 这不是性能优化，是配额纪律：两个账号 × 每次开面板 = 白烧上游请求。
//
// # 状态都在这一个对象里
//
// 没有框架、没有虚拟 DOM。所有渲染都是「把 state 画成 DOM」的纯函数，
// 事件处理只改 state 再调 render。这样两个账号切换时不会出现
// 「按钮还是上一个号的」这类鬼问题。

// ── 接口基址 ────────────────────────────────────────────────────────────
//
// 这里有一个**静默 404** 的坑，实测数据（curl 打本机 3430 拿到的）：
//
//   页面真实地址  /_magpie/plugin/9b63f2…/index.html
//   "api/accounts"                        → 404
//   "_magpie/service/api/accounts"         → 200  ← 宿主真正的代理口
//
  // magpie 把插件后端挂成页面同级的 `_magpie/service/`，并把完整地址通过
  // hello 的 `service` 字段交给页面（bridge.js 里：`api.service = new
  // URL(service, location.href).href`）。所以基址要分三种情形取：
  //
  //   1. 宿主桥已就绪且给了 service → 直接用（最准，含 host+端口）
  //   2. 在插件页里但没拿到 service → 拼同级相对路径 `_magpie/service/`
  //   3. 直接用 4392 开独立面板 → 就是根路径，接口在 `/api/*`
  //
  // 写死 http://127.0.0.1:4392 会让沙盒 iframe 变跨域 —— 那是第一个
  // `Failed to fetch` 的来源，所以这里一律不算绝对地址。
//   3. 直接用 4392 开独立面板 → 就是根路径，接口在 `/api/*`
//
// 写死 http://127.0.0.1:4392 会让沙盒 iframe 变跨域 —— 那是第一个
// `Failed to fetch` 的来源，所以这里一律不算绝对地址。
const IS_PLUGIN_PAGE = location.pathname.includes("/_magpie/plugin/");

function serviceBase() {
  // 插件页里**只用同源相对路径**，不能用绝对地址。
  //
  // 判据来自宿主 bridge.js 的这段拦截（原文）：
  //
  //   if (node instanceof HTMLScriptElement && node.hasAttribute("src")
  //       && !node.__magpieDone
  //       && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(node.getAttribute("src"))) {
  //     ...
  //     if (put(node, ref)) return node;
  //   }
  //
  // 它只接管**相对路径**的 script：把请求转给宿主的 `asset` 通道，
  // 由父窗口带上 cookie 去取，再用 data: 地址塞回来。一旦我写绝对
  // `http://…`，正则命中、拦截跳过，脚本就由沙盒帧自己发 ——
  // 而沙盒帧是 `sandbox="allow-scripts"`，**没有 allow-same-origin**，
  // 所以不带 cookie；magpie 的 service 代理按 cookie 鉴权，直接 307，
  // 最后落到 script.onerror，界面报「连不上本机服务」。
  //
  // 实测对照（不带 cookie 直打代理）：
  //   no cookie → 307  <a href="/_magpie/plugin/_magpie/service/api/accounts">
  //
//  所以这里返回**相对前缀**，由 jsonp() 拼成相对 src，交给 bridge 接管。
  //
  // ⚠ 前缀是 `_magpie/service/` **再加上 `api/`** —— 实测两条：
  //     /_magpie/service/accounts       → 404
  //     /_magpie/service/api/accounts   → 200
  //   宿主的 service 代理是整段透传，不会替我补 `api/`。
  if (IS_PLUGIN_PAGE) return "_magpie/service/";
  const fromHost = HOST.mp && typeof HOST.mp.service === "string" ? HOST.mp.service : "";
  if (fromHost) return fromHost.endsWith("/") ? fromHost : fromHost + "/";
  // 独立面板（直接开 4392）：页面就在服务根上，接口就是 `/api/*`。
  // 返回空串，让 ROUTE 里的 `api/xxx` 自己成相对路径。
  // 注意别在这里再返回 "api/"，否则会拼成 `api/api/accounts`。
  return "";
}

/** 四个接口的方法名到路径片段的映射。基址在发请求时才解析。 */
const ROUTE = {
  accounts: "api/accounts",
  refresh: "api/refresh",
  firstLogin: "api/first-login",
  claim: "api/claim",
  "claim-all": "api/claim-all",
  "refresh-all": "api/refresh-all",
};

function endpoint(name) {
  return serviceBase() + ROUTE[name];
}

/** @typedef {"confirmed"|"already_done"|"pending"|"unconfirmed"|"failed"} ClaimStatus */

// ── 与 magpie 宿主握手 ─────────────────────────────────────────────────
//
// 这一步不做，宿主 10 秒内收不到任何页面消息，会把整张卡标成
// 「此页面已停止工作」——不是崩溃，是超时判定。判据来自宿主自带的
// magpie-workbuddy-tasks：它的 index.html 用 `<script src="_magpie/bridge.js">`
// 先挂桥，app.js 再消费 `window.magpie`。
//
// 三个必须踩准的点：
//   1. bridge 用**相对路径** `_magpie/bridge.js`。插件页挂在
//      `/_magpie/plugin/<token>/`，相对取到的就是同源的 `/_magpie/bridge.js`。
//      写死绝对路径会 404。
//   2. 桥是异步出现的（宿主先注 script，再注本体），所以要轮询等待，
//      约 120ms × 40 = 4.8s 内拿到就够用。
//   3. `magpie.ready` 是 **Promise**，不是回调。await 它才算完成握手。
//
// 全部 try/catch 包起来：桥不在（例如直接开 4392 的独立面板）也要能正常跑，
// 因为本页面走的是同源相对路径 /api/*，不依赖宿主 API 就能工作。
const HOST = {
  ok: false,
  mp: null,
  options: {},
};

function consumeHost(mp) {
  HOST.mp = mp;
  HOST.ok = true;
  try {
    if (typeof mp.onAction === "function") mp.onAction(() => {});
  } catch {}
  try {
    if (mp.options && typeof mp.options.get === "function") {
      Promise.resolve(mp.options.get())
        .then((opts) => {
          HOST.options = opts && typeof opts === "object" ? opts : {};
        })
        .catch(() => {});
    }
  } catch {}
}

async function handshake() {
  // 独立面板（直接开 4392）没有桥，别白等 5 秒再取数。
  if (!IS_PLUGIN_PAGE) {
    const mp = window.magpie;
    if (mp) consumeHost(mp);
    return Boolean(mp);
  }
  let mp = window.magpie;
  let tries = 40; // 120ms × 40 ≈ 4.8s，宿主自带的判死线是 10s，留足余量
  while (!mp && tries-- > 0) {
    await new Promise((r) => setTimeout(r, 120));
    mp = window.magpie;
  }
  if (!mp) return false; // 桥没出现也要照常工作：取数走同源相对路径，不依赖宿主 API
  try {
    if (mp.ready && typeof mp.ready.then === "function") await mp.ready;
  } catch {}
  consumeHost(mp);
  return true;
}

const hostReady = handshake();

const STATUS_TEXT = {
  confirmed: "已确认",
  already_done: "本就完成",
  pending: "积分未到",
  unconfirmed: "无变化",
  failed: "失败",
};

const state = {
  loaded: false,
  accounts: [],
  definitions: [],
  totalPoints: 10000,
  activeUid: "",
  busy: new Set(),       // 正在跑的按钮 key
  summary: null,         // {text, kind}
  claimResult: null,     // 上一次 claim 的完整结论
  uptimeMs: 0,
};

// ── DOM ────────────────────────────────────────────────────────────────

const $ = (id) => document.getElementById(id);

const el = {
  conn: $("conn"),
  tabs: $("account-tabs"),
  main: $("main"),
  empty: $("empty"),
  emptyTitle: $("empty-title"),
  emptyBody: $("empty-body"),
  content: $("content"),
  subtitle: $("subtitle"),
  statEarned: $("stat-earned"),
  statTotal: $("stat-total"),
  statUnclaimed: $("stat-unclaimed"),
  statDaily: $("stat-daily"),
  statCached: $("stat-cached"),
  statSource: $("stat-source"),
  authBanner: $("auth-banner"),
  authBannerText: $("auth-banner-text"),
  claimAll: $("claim-all"),
  refreshOne: $("refresh-one"),
  firstLoginBtn: $("first-login"),
  summary: $("claim-summary"),
  groups: $("groups"),
  lastClaim: $("last-claim"),
  lastClaimHead: $("last-claim-head"),
  lastClaimList: $("last-claim-list"),
  footUptime: $("foot-uptime"),
  toast: $("toast"),
  refreshAll: $("refresh-all"),
  batchBar: $("batch-bar"),
  batchSum: $("batch-sum"),
  batchHint: $("batch-hint"),
  claimAllAccounts: $("claim-all-accounts"),
  batchResult: $("batch-result"),
  batchResultHead: $("batch-result-head"),
  batchResultList: $("batch-result-list"),
  scoreBody: $("score-body"),
  scoreNote: $("score-note"),
};

// ── 小工具 ──────────────────────────────────────────────────────────────

function fmtPoints(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return "–";
  return n.toLocaleString("zh-CN");
}

/** 时间显示成「刚刚 / 3 分钟前 / 昨天 14:20」。侧边栏里绝对时间没人读。 */
function fmtAgo(ts) {
  if (!ts) return "从未";
  const diff = Date.now() - ts;
  if (diff < 0) return "刚刚";
  const min = Math.floor(diff / 60000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const day = Math.floor(hour / 24);
  if (day === 1) return "昨天";
  if (day < 7) return `${day} 天前`;
  return new Date(ts).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

function fmtClock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h > 0) return `服务已运行 ${h}h${m}m`;
  if (m > 0) return `服务已运行 ${m}m`;
  return `服务已运行 ${total}s`;
}

let toastTimer = 0;
/**
 * @param {string} text
 * @param {"ok"|"err"|""} [kind]
 */
function toast(text, kind = "") {
  el.toast.textContent = text;
  el.toast.className = `toast is-show${kind ? ` is-${kind}` : ""}`;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.className = "toast";
    setTimeout(() => { el.toast.hidden = true; }, 200);
  }, 3200);
}

function setConn(kind, text) {
  el.conn.className = `pill${kind ? ` pill-${kind}` : ""}`;
  el.conn.textContent = text;
}

/** 按钮忙碌态。同一个 key 重复进入不会叠加。 */
function setBusy(key, busy) {
  if (busy) state.busy.add(key);
  else state.busy.delete(key);
  renderButtons();
}
// ── 网络 ────────────────────────────────────────────────────────────────
//
// # 两条硬约束叠在一起，只剩一条路
//
// ① 页面 CSP（实测响应头原文）：
//
//      default-src 'none'; connect-src 'none';
//      script-src https://127.0.0.1:3430/_magpie/plugin/<token>/ …
//
//    `connect-src 'none'` → fetch / XHR / WebSocket / EventSource 全被拒，
//    同源也一样，报错永远是 `Failed to fetch`，跟「服务没起来」长得一样。
//    `script-src` 放行整条插件前缀 → `<script src>` 能过。
//
// ② 沙盒帧没有 allow-same-origin → 它自己发的请求**不带 cookie**。
//    magpie 的 service 代理按 cookie 鉴权，没 cookie 直接 307。
//
// 合起来：必须用 `<script>`，且必须让**父窗口**替我去取（父窗口有 cookie）。
// 宿主 bridge.js 正好做了这件事：它把相对路径的 script src 拦下来，
// 通过 `asset` 通道让父窗口取回，再用 `data:text/javascript;base64,…`
// 塞回节点。所以 src 必须是**相对路径** —— 写成 `http://…` 会被正则
// `/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i` 判成绝对地址、跳过拦截，
// 那就退回沙盒帧自己发、被 307，最后落到 onerror。
//
// 这就是为什么下面拼 URL 时**不许**经过 `new URL(...).href`。

let jsonpSeq = 0;

/** 用 <script src> 取一次 JSONP；base 必须保持相对形态。 */
function jsonp(name, params) {
  return new Promise((resolve, reject) => {
    const cb = `__loomywork_cb_${Date.now().toString(36)}_${++jsonpSeq}`;
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params ?? {})) {
      if (v === undefined || v === null || v === "") continue;
      qs.set(k, Array.isArray(v) ? v.join(",") : String(v));
    }
    qs.set("cb", cb);
    qs.set("_t", String(Date.now()));
    const src = `${endpoint(name)}?${qs.toString()}`;

    const script = document.createElement("script");
    let settled = false;

    function finish(err, data) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { delete window[cb]; } catch { window[cb] = undefined; }
      script.remove();
      if (err) reject(err);
      else resolve(data);
    }


    // 领取要连打多次上游（before 快照 → N 次 complete → after 快照），
    // 单次超时 90 秒才够；读取用的接口通常 3 秒内就回。
    const timer = setTimeout(() => finish(new Error("请求超时")), 90_000);

    window[cb] = (data) => {
      if (data && data.ok === false) finish(new Error(data.error || "上游返回失败"));
      else finish(null, data);
    };
    script.onerror = () => finish(new Error("连不上本机服务"));

    // ⚠ 这里**先 appendChild、不设 src**，让 bridge 的拦截器看到 src 属性。
    // 它读的是 node.getAttribute("src")，然后用宿主的 asset 通道取回内容、
    // 设成 data: 地址再真正插入。绝对地址会被正则判成"自己发"，必须相对。
    script.setAttribute("src", src);
    document.head.appendChild(script);
  });
}

async function apiGet(name) {
  if (!IS_PLUGIN_PAGE) {
    const res = await fetch(endpoint(name), { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }
  return jsonp(name, {});
}

async function apiPost(name, body) {
  if (!IS_PLUGIN_PAGE) {
    const res = await fetch(endpoint(name), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    /** @type {any} */
    let data = {};
    try { data = await res.json(); } catch { data = { ok: false, error: `HTTP ${res.status}` }; }
    if (!res.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${res.status}`);
    return data;
  }
  return jsonp(name, body ?? {});
}

// ── 活动账号 ────────────────────────────────────────────────────────────

function activeAccount() {
  return state.accounts.find((a) => a.uid === state.activeUid) ?? state.accounts[0] ?? null;
}

// ── 渲染 ────────────────────────────────────────────────────────────────

/**
 * 逐段渲染：某一段炸了不影响其他段。
 *
 * # 为什么
 *
 * render() 里任何一处 null 访问都会抛 TypeError，被最外层 catch 兜成
 * 「连不上本机服务」—— 用户看到的原因和真实原因完全无关。分段容错后，
 * 坏掉的那一段在控制台留痕，其余照常画出来。
 */
function safeRender(name, fn) {
  try {
    fn();
  } catch (error) {
    console.error(`[loomywork] 渲染 ${name} 失败:`, error?.message ?? error);
  }
}

function render() {
  safeRender("tabs", renderTabs);
  safeRender("batch", renderBatchBar);
  safeRender("score", renderScoreboard);
  safeRender("body", renderBody);
  safeRender("buttons", renderButtons);
  safeRender("footer", renderFooter);
}

function renderTabs() {
  el.tabs.textContent = "";
  if (state.accounts.length < 2) {
    // 只有一个号时不占位置 —— 侧边栏的每一行都贵。
    el.tabs.hidden = state.accounts.length === 0;
    return;
  }
  el.tabs.hidden = false;
  for (const acc of state.accounts) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tab";
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", String(acc.uid === activeAccount()?.uid));

    const name = document.createElement("span");
    name.className = "tab-name";
    name.textContent = acc.nickname || acc.phone || acc.uid.slice(0, 8);

    const meta = document.createElement("span");
    meta.className = "tab-meta";
    // 未读和「真的 0 分」必须分开：否则次号会显示 0 / 10000，
    // 让人以为任务一项没做，实际只是没读过缓存。
    if (!acc.cachedAt) {
      meta.textContent = "未读";
    } else {
      const earned = typeof acc.earned === "number" ? acc.earned : 0;
      const total = typeof acc.total === "number" ? acc.total : state.totalPoints;
      meta.textContent = `${earned} / ${total}`;
    }

    // 状态徽标：能一眼扫出「哪个号还需要点」。
    const badge = document.createElement("span");
    badge.className = "tab-badge";
    if (acc.authError) {
      badge.classList.add("is-err");
      badge.textContent = "失效";
    } else if (!acc.cachedAt) {
      badge.classList.add("is-unread");
      badge.textContent = "未读";
    } else if (acc.unclaimed === 0) {
      badge.classList.add("is-done");
      badge.textContent = "已领完";
    } else if (typeof acc.unclaimed === "number") {
      badge.classList.add("is-todo");
      badge.textContent = `待领 ${acc.unclaimed}`;
    } else {
      badge.textContent = "";
    }
    if (!badge.textContent) badge.hidden = true;

    btn.append(name, meta, badge);
    btn.addEventListener("click", () => {
      state.activeUid = acc.uid;
      // 切号时清掉上一个号的结论，避免张冠李戴。
      state.summary = null;
      state.claimResult = null;
      render();
    });
    el.tabs.append(btn);
  }
}

function renderBody() {
  const acc = activeAccount();
  if (!acc) {
    el.empty.hidden = false;
    el.content.hidden = true;
    return;
  }
  el.empty.hidden = true;
  el.content.hidden = false;

  el.subtitle.textContent = acc.nickname
    ? `${acc.nickname} · ${acc.phone || acc.uid.slice(0, 8)}`
    : (acc.phone || `账号 ${acc.uid.slice(0, 8)}`);

  // ⚠ `earned === 0` 有两种可能：真的一分没领，或者**从来没读过**。
  // 一律显示 0 会让用户以为任务没做，而其实只是缓存空 —— 这是误导。
  // 判据：cachedAt 为 0 就是没读过。
  const unread = !acc.cachedAt;
  const earned = typeof acc.earned === "number" ? acc.earned : null;
  const total = typeof acc.total === "number" ? acc.total : state.totalPoints;

  // ⚠ 「余额」与「任务分」是两个不同的数，不能混用同一个位置。
  //
  //   余额   = acc.balance.total   供应商面板显示的那个数（永久 + 今日）
  //   任务分 = acc.earned          8 项新手任务的分值合计，上限 10000
  //
  // 之前把任务分当成「已领取」显示，和供应商面板对不上（10000 vs 20000）。
  const bal = acc.balance;
  el.statEarned.textContent = unread
    ? "—"
    : bal && typeof bal.total === "number"
      ? fmtPoints(bal.total)
      : earned === null
        ? "–"
        : fmtPoints(earned);
  el.statTotal.textContent = unread
    ? "还没读过"
    : bal && typeof bal.permanent === "number"
      ? `永久 ${fmtPoints(bal.permanent)}`
      : `任务分 ${fmtPoints(earned ?? 0)} / ${fmtPoints(total)}`;
  el.statUnclaimed.textContent = unread || typeof acc.unclaimed !== "number"
    ? "—"
    : String(acc.unclaimed);
  // 今日赠送：balance.daily 与 dailyBalance 是同一件事，
  // 前者来自 /points/balance（供应商同源），后者来自首登接口的返回值。
  const dailyNum =
    acc.balance && typeof acc.balance.daily === "number"
      ? acc.balance.daily
      : typeof acc.dailyBalance === "number"
        ? acc.dailyBalance
        : null;
  el.statDaily.textContent = dailyNum === null ? "—" : fmtPoints(dailyNum);
  el.statCached.textContent = fmtAgo(acc.cachedAt);
  el.statSource.textContent = unread ? "点「读上游进度」" : "本机缓存";

  // 登录失效提示
  if (acc.authError) {
    el.authBanner.hidden = false;
    el.authBannerText.textContent = `${acc.authError}（${fmtAgo(acc.authErrorAt)}）· 去 magpie 的讯飞 Loomy 插件里重新登录`;
  } else {
    el.authBanner.hidden = true;
  }

  // 一句结论
  if (state.summary) {
    el.summary.hidden = false;
    el.summary.textContent = state.summary.text;
    el.summary.className = `summary${state.summary.kind ? ` is-${state.summary.kind}` : ""}`;
  } else {
    el.summary.hidden = true;
  }

  renderGroups(acc);
  renderLastClaim(acc);
}

function renderGroups(acc) {
  el.groups.textContent = "";

  // ⚠ 未读的账号**不能**画成「8 项全部未勾选」。
  //
  // 那是把「不知道」显示成「都没做」—— 用户会立刻去点「一键领取」，
  // 而实际这些任务可能早就完成了。宁可显示占位提示，也不猜。
  if (!acc.cachedAt) {
    const note = document.createElement("p");
    note.className = "group-hint";
    note.textContent = "还没读过这个账号的进度。点「读上游进度」看真实状态。";
    el.groups.append(note);
    return;
  }

  /** @type {any[]} */
  const tasks = Array.isArray(acc.tasks) && acc.tasks.length
    ? acc.tasks
    : state.definitions.map((d) => ({ ...d, done: false }));

  /** @type {Map<string, any[]>} */
  const groups = new Map();
  for (const t of tasks) {
    const g = String(t.group || "任务");
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(t);
  }

  for (const [groupName, rows] of groups) {
    const doneCount = rows.filter((r) => r.done).length;

    const box = document.createElement("section");
    box.className = "group";

    const head = document.createElement("div");
    head.className = "group-head";
    const title = document.createElement("span");
    title.className = "group-title";
    title.textContent = groupName;
    const count = document.createElement("span");
    count.className = "group-count";
    count.textContent = `${doneCount}/${rows.length}`;
    head.append(title, count);
    box.append(head);

    for (const row of rows) {
      box.append(renderTask(row, acc));
    }
    el.groups.append(box);
  }
}

function renderTask(row, acc) {
  const wrap = document.createElement("div");
  wrap.className = "task";
  if (row.done) wrap.classList.add("is-done");

  const dot = document.createElement("span");
  dot.className = "task-dot";
  dot.setAttribute("aria-hidden", "true");

  const body = document.createElement("div");
  body.className = "task-body";
  const title = document.createElement("div");
  title.className = "task-title";
  title.textContent = row.title || row.key;
  title.title = `${row.key} · ${row.points} 分`;
  body.append(title);

  const points = document.createElement("span");
  points.className = "task-points";
  points.textContent = `+${row.points}`;

  wrap.append(dot, body, points);

  // 上次领取里这一项是什么结论 —— 直接标在行上，省一次点击。
  const lastResult = findLastResult(acc, row.key);
  if (lastResult && lastResult.status !== "confirmed") {
    const badge = document.createElement("span");
    badge.className = `task-state state-${lastResult.status}`;
    badge.textContent = STATUS_TEXT[lastResult.status] || lastResult.status;
    wrap.append(badge);
    if (lastResult.status === "pending") wrap.classList.add("is-pending");
  }

  if (!row.done) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "task-claim";
    btn.textContent = "领取";
    btn.disabled = state.busy.has("claim") || acc.authError !== null;
    btn.addEventListener("click", () => doClaim([row.key]));
    wrap.append(btn);
  }

  return wrap;
}

function findLastResult(acc, key) {
  const results = acc?.lastClaim?.results;
  if (!Array.isArray(results)) return null;
  return results.find((r) => r.key === key) ?? null;
}

function renderLastClaim(acc) {
  const claim = acc?.lastClaim;
  if (!claim || !Array.isArray(claim.results) || !claim.results.length) {
    el.lastClaim.hidden = true;
    return;
  }
  el.lastClaim.hidden = false;
  el.lastClaimHead.textContent = `${fmtAgo(claim.at)} · ${claim.summary || ""}`;
  el.lastClaimList.textContent = "";
  for (const r of claim.results) {
    const li = document.createElement("li");

    const key = document.createElement("span");
    key.className = "key";
    key.textContent = r.key;

    const text = document.createElement("span");
    text.textContent = `${STATUS_TEXT[r.status] || r.status} · +${r.points}`;

    li.append(key, text);

    if (r.error) {
      const err = document.createElement("span");
      err.className = "err";
      err.textContent = r.error;
      li.append(err);
    }
    el.lastClaimList.append(li);
  }
}

/**
 * 按钮态设置：元素不在页面上就跳过。
 *
 * 页面删掉某个按钮后，el.xxx 会是 null。直接赋 .disabled 会抛 TypeError，
 * 而那个异常会被最外层 catch 兜成「连不上本机服务」，误导排查方向。
 *
 * @param {HTMLElement|null} node
 * @param {boolean} disabled
 * @param {boolean} [busy]
 */
function setBtn(node, disabled, busy) {
  if (!node) return;
  node.disabled = Boolean(disabled);
  if (typeof busy === "boolean") node.classList.toggle("is-busy", busy);
}

function renderButtons() {
  const acc = activeAccount();
  const busyClaim = state.busy.has("claim");
  const busyRefresh = state.busy.has("refresh");
  const busyLogin = state.busy.has("first-login");
  const authBroken = Boolean(acc?.authError);

  // ⚠ 用 setBtn() 而不是直接点属性。
  //
  // 「读上游进度」「刷新每日积分」两个按钮已经从页面移除，el 引用是 null。
  // 直接写 el.refreshOne.disabled 会抛 TypeError，把整个 render() 打断，
  // 最后落到最外层 catch 报成「连不上本机服务」—— 错因和真实原因完全无关。
  setBtn(el.claimAll, !acc || busyClaim || authBroken, busyClaim);
  setBtn(el.refreshOne, !acc || busyRefresh || busyClaim, busyRefresh);
  setBtn(el.firstLoginBtn, !acc || busyLogin || authBroken, busyLogin);
  setBtn(
    el.refreshAll,
    state.busy.has("refreshAll") || state.busy.has("batch") || busyClaim,
    state.busy.has("refreshAll"),
  );
  setBtn(
    el.claimAllAccounts,
    state.busy.has("batch") || state.busy.has("refreshAll") || busyClaim,
    state.busy.has("batch"),
  );

  const claimLabel = el.claimAll?.querySelector(".btn-text");
  if (claimLabel) {
    if (acc && acc.cachedAt && typeof acc.unclaimed === "number" && acc.unclaimed === 0) {
      claimLabel.textContent = "已全部完成";
    } else if (acc && !acc.cachedAt) {
      // 没读过就别说「一键领取全部」—— 不知道有几个能领。
      claimLabel.textContent = "先读上游进度";
    } else {
      claimLabel.textContent = "一键领取全部未完成";
    }
  }
}

function renderFooter() {
  el.footUptime.textContent = state.uptimeMs ? fmtClock(state.uptimeMs) : "";
}

// ── 动作 ────────────────────────────────────────────────────────────────

async function load() {
  setConn("", "连接中");
  try {
    const data = await apiGet("accounts");
    state.accounts = Array.isArray(data.accounts) ? data.accounts : [];
    state.definitions = Array.isArray(data.definitions) ? data.definitions : [];
    state.totalPoints = typeof data.totalPoints === "number" ? data.totalPoints : 10000;
    state.uptimeMs = typeof data.uptimeMs === "number" ? data.uptimeMs : 0;
    state.loaded = true;

    if (!state.accounts.length) {
      el.emptyTitle.textContent = "还没有读到账号";
      el.emptyBody.textContent =
        "先在 magpie 的「讯飞 Loomy」插件里登录，侧边页会直接读那份登录态。";
    } else if (!state.activeUid || !state.accounts.some((a) => a.uid === state.activeUid)) {
      state.activeUid = state.accounts[0].uid;
    }

    setConn("ok", `${state.accounts.length} 个账号`);
    render();
  } catch (error) {
    setConn("err", "服务未连上");
    el.empty.hidden = false;
    el.content.hidden = true;
    el.emptyTitle.textContent = "连不上本机服务";
    el.emptyBody.textContent =
      `侧边页服务没起来，或端口不对（${String(error?.message ?? error)}）。` +
      "在 magpie 里把这个插件关掉再打开一次。";
    renderFooter();
  }
}

async function doRefresh() {
  const acc = activeAccount();
  if (!acc) return;
  setBusy("refresh", true);
  state.summary = null;
  renderBody();
  try {
    const data = await apiPost("refresh", { uid: acc.uid });
    applyAccount(data.account);
    toast("已从上游读到最新进度", "ok");
  } catch (error) {
    const message = String(error?.message ?? error);
    state.summary = { text: message, kind: "err" };
    toast(message, "err");
  } finally {
    setBusy("refresh", false);
    render();
  }
}

async function doFirstLogin() {
  const acc = activeAccount();
  if (!acc) return;
  setBusy("first-login", true);
  try {
    const data = await apiPost("firstLogin", { uid: acc.uid });
    applyAccount(data.account);
    const daily = typeof data.dailyBalance === "number" ? `，当前 ${fmtPoints(data.dailyBalance)}` : "";
    toast(`每日赠送积分已刷新${daily}`, "ok");
  } catch (error) {
    const message = String(error?.message ?? error);
    state.summary = { text: message, kind: "err" };
    toast(message, "err");
  } finally {
    setBusy("first-login", false);
    render();
  }
}

/**
 * 领取。
 *
 * @param {string[]} [keys] 只领指定的 key；不传 = 全部未完成
 */
async function doClaim(keys) {
  const acc = activeAccount();
  if (!acc) return;
  setBusy("claim", true);
  state.summary = null;
  renderBody();
  try {
    const data = await apiPost("claim", { uid: acc.uid, ...(keys ? { keys } : {}) });
    const claim = data.claim ?? null;
    state.claimResult = claim;
    applyAccount(data.account);

    if (claim) {
      // pending / unconfirmed 都代表「点了没确认」，配色要区别于纯成功。
      const kind = claim.pointsConfirmed
        ? (claim.results.some((r) => r.status === "confirmed") ? "ok" : "")
        : "warn";
      state.summary = { text: claim.summary, kind };
      toast(claim.summary, kind === "warn" ? "err" : "ok");
    } else {
      toast("领取完成", "ok");
    }
  } catch (error) {
    const message = String(error?.message ?? error);
    state.summary = { text: message, kind: "err" };
    toast(message, "err");
  } finally {
    setBusy("claim", false);
    render();
  }
}

/** 用服务端返回的最新视图替换本地那一份。 */
function applyAccount(next) {
  if (!next || !next.uid) return;
  const i = state.accounts.findIndex((a) => a.uid === next.uid);
  if (i >= 0) state.accounts[i] = { ...state.accounts[i], ...next };
  else state.accounts.push(next);
  if (!state.activeUid) state.activeUid = next.uid;
}

/**
 * 一键领取。
 *
 * 未读的账号不能直接领：没有「未完成清单」可言，不知道要发哪些 key。
 * 所以先读一次进度，再决定。
 */
async function doClaimAll() {
  const acc = activeAccount();
  if (!acc) return;

  if (!acc.cachedAt) {
    await doRefresh();
    const fresh = activeAccount();
    if (!fresh?.cachedAt) return; // 读失败，doRefresh 已经提示过了
    if (typeof fresh.unclaimed === "number" && fresh.unclaimed === 0) {
      toast("这个账号的 8 项任务已全部完成", "ok");
      return;
    }
  }

  await doClaim();
}

// ── 绑定 ────────────────────────────────────────────────────────────────

// ── 全部账号批量领取 ────────────────────────────────────────────────────
//
// 判据全来自后端：totals.touched 是「真正打上游的号数」，totals.already 是
// 「已领完被跳过的号数」。前端不重算，避免两边口径不一致。

/** 批量条上那行总览：待领几个号、已领完几个号。 */
/**
 * 账号积分表：每个账号一行。
 *
 * 列：账号 / 积分 / 待领 / 状态
 *
 * # 为什么「未读」不能显示成 0
 *
 * cachedAt 为 0 时 is-read 才有区别：那表示还没读过上游，不是「一分没领」。
 * 显示 0 会误导用户以为任务没做，实际只是没数据。
 */
function renderScoreboard() {
  if (!el.scoreBody) return;

  el.scoreBody.textContent = "";

  if (!state.accounts.length) {
    const empty = document.createElement("p");
    empty.className = "score-empty";
    empty.textContent = "还没有读到账号";
    el.scoreBody.append(empty);
    if (el.scoreNote) el.scoreNote.textContent = "";
    return;
  }

  for (const acc of state.accounts) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "score-row";
    if (acc.uid === activeAccount()?.uid) row.classList.add("is-active");
    row.addEventListener("click", () => {
      if (state.activeUid === acc.uid) return;
      state.activeUid = acc.uid;
      state.summary = null;
      state.claimResult = null;
      render();
    });

    const name = document.createElement("span");
    name.className = "score-c-account";
    const short = acc.nickname || acc.phone || acc.uid.slice(0, 8);
    name.textContent = short;

    const points = document.createElement("span");
    points.className = "score-c-points";
    // 表里显示「余额」—— 这是用户会在供应商面板核对的数字。
    // 读不到余额时才退回任务分，并加 ~ 前缀标明不是账本数。
    if (!acc.cachedAt) {
      points.textContent = "—";
    } else if (acc.balance && typeof acc.balance.total === "number") {
      points.textContent = fmtPoints(acc.balance.total);
    } else {
      points.textContent = `~${fmtPoints(acc.earned ?? 0)}`;
    }

    const todo = document.createElement("span");
    todo.className = "score-c-todo";
    if (acc.authError) {
      todo.textContent = "—";
    } else if (!acc.cachedAt) {
      todo.textContent = "未读";
    } else if (typeof acc.unclaimed === "number") {
      todo.textContent = acc.unclaimed === 0 ? "0" : String(acc.unclaimed);
      if (acc.unclaimed === 0) todo.classList.add("is-done");
    } else {
      todo.textContent = "—";
    }

    const state_ = document.createElement("span");
    state_.className = "score-c-state";
    if (acc.authError) {
      state_.textContent = "失效";
      state_.classList.add("is-err");
    } else if (!acc.cachedAt) {
      state_.textContent = "未读";
      state_.classList.add("is-unread");
    } else if (acc.unclaimed === 0) {
      state_.textContent = "已领完";
      state_.classList.add("is-done");
    } else if (typeof acc.unclaimed === "number" && acc.unclaimed > 0) {
      state_.textContent = "待领";
      state_.classList.add("is-todo");
    } else {
      state_.textContent = "—";
    }

    row.append(name, points, todo, state_);
    el.scoreBody.append(row);
  }

  // 表头右侧的汇总
  if (el.scoreNote) {
    // 合计用余额口径，和每行的数字保持同源
    const totalPoints = state.accounts.reduce((sum, a) => {
      if (!a.cachedAt) return sum;
      const v =
        a.balance && typeof a.balance.total === "number"
          ? a.balance.total
          : Number(a.earned ?? 0);
      return sum + v;
    }, 0);
    const done = state.accounts.filter((a) => a.unclaimed === 0).length;
    const unread = state.accounts.filter((a) => !a.cachedAt && !a.authError).length;
    const bits = [`合计 ${fmtPoints(totalPoints)}`];
    if (done) bits.push(`${done} 已领完`);
    if (unread) bits.push(`${unread} 未读`);
    el.scoreNote.textContent = bits.join(" · ");
  }
}

function renderBatchBar() {
  if (!el.batchSum) return; // 区块不在页面上，直接跳过

  if (!state.accounts.length) {
    el.batchSum.textContent = "还没有账号";
    if (el.claimAllAccounts) el.claimAllAccounts.disabled = true;
    return;
  }

  const pending = state.accounts.filter((a) => {
    if (a.authError) return false;
    if (a.unclaimed === null || a.unclaimed === undefined) return true; // 没读过 = 待确认
    return a.unclaimed > 0;
  }).length;

  const done = state.accounts.filter((a) => a.unclaimed === 0).length;
  const broken = state.accounts.filter((a) => a.authError).length;

  const parts = [];
  if (pending) parts.push(`${pending} 个号待领`);
  if (done) parts.push(`${done} 个号已领完`);
  if (broken) parts.push(`${broken} 个号登录失效`);
  el.batchSum.textContent = parts.length ? parts.join(" · ") : `${state.accounts.length} 个账号`;

  if (el.batchHint) {
    el.batchHint.textContent = pending
      ? "已领完的账号会自动跳过"
      : "全部账号都已领完，点了也不会重复上报";
  }

  if (el.claimAllAccounts) {
    el.claimAllAccounts.disabled = state.busy.has("batch") || pending === 0;
  }
}

/** 批量结果列表：每个账号一行。 */
function renderBatchResult(items) {
  if (!el.batchResult || !el.batchResultList) return;
  if (!Array.isArray(items) || !items.length) {
    el.batchResult.hidden = true;
    return;
  }
  // 只显示有信息量的三类；「已领完 / 跳过」表格里已经写了，不重复。
  const SILENT_OUTCOMES = new Set(["already", "skipped"]);
  const shown = items.filter((it) => !SILENT_OUTCOMES.has(it.outcome));

  if (!shown.length) {
    el.batchResult.hidden = true;
    el.batchResultList.textContent = "";
    return;
  }

  el.batchResult.hidden = false;
  el.batchResultList.textContent = "";

  const ICON = {
    claimed: "✓",
    todo: "•",
    partial: "!",
    failed: "×",
  };

  for (const it of shown) {
    const li = document.createElement("li");
    li.className = `batch-item batch-${it.outcome}`;

    const mark = document.createElement("span");
    mark.className = "batch-mark";
    mark.textContent = ICON[it.outcome] ?? "·";

    const name = document.createElement("span");
    name.className = "batch-name";
    name.textContent = it.label;

    const detail = document.createElement("span");
    detail.className = "batch-detail";
    const bits = [];
    if (it.claimedCount) bits.push(`+${it.claimedCount} 项`);
    if (it.earnedDelta) bits.push(`+${fmtPoints(it.earnedDelta)} 积分`);
    // 刷新场景没有领取量，直接用后端给的 detail（「待领 3 项」/「登录失效」）
    if (!bits.length) bits.push(it.detail || "");
    detail.textContent = bits.join(" · ");

    li.append(mark, name, detail);
    el.batchResultList.append(li);
  }
}

/**
 * 全部账号一键领取。
 *
 * 后端逐号判断：已领完跳过、没缓存的先读上游、单号失败不中断整批。
 * 这里只负责按钮态与结果呈现。
 */
async function doClaimAllAccounts() {
  if (state.busy.has("batch")) return;
  setBusy("batch", true);
  state.summary = { text: "正在逐个账号处理…", kind: "info" };
  renderBody();
  renderBatchBar();

  try {
    const data = await apiPost("claim-all", {});
    if (!data.ok) throw new Error(data.error || "批量领取失败");

    renderBatchResult(data.batch);

    const totals = data.totals ?? {};
    const kind = totals.failed > 0 ? "err" : "ok";
    state.summary = { text: data.summary || "完成", kind };

    // 后端已经把刷新后的账号视图带回来了，直接替换，省一次 GET。
    if (Array.isArray(data.accounts)) state.accounts = data.accounts;

    toast(data.summary || "完成", kind);
  } catch (error) {
    const message = String(error?.message ?? error);
    state.summary = { text: message, kind: "err" };
    toast(message, "err");
  } finally {
    setBusy("batch", false);
    render();
  }
}

/**
 * 全部账号读取上游进度。
 *
 * 与 doClaimAllAccounts 的区别：这个**每个号都读**，包括已领完的号 ——
 * 用户点它就是要确认「今天到底领完没有」，跳过反而违背意图。
 * 判据与串行逻辑在 src/batch-refresh.mjs。
 */
async function doRefreshAllAccounts() {
  if (state.busy.has("refreshAll")) return;
  setBusy("refreshAll", true);
  state.summary = { text: "正在逐个账号读取上游…", kind: "info" };
  renderBody();
  renderBatchBar();

  try {
    const data = await apiPost("refresh-all", {});
    if (!data.ok) throw new Error(data.error || "读取失败");

    // 刷新是纯读操作，不存在「领取」这回事：
    // 只把「读取失败」和「仍有未完成项」两类拿出来提示，
    // 其余（已领完）由积分表的状态列表达，不重复。
    const items = (data.batch || [])
      .filter((it) => it.outcome === "failed" || (typeof it.unclaimed === "number" && it.unclaimed > 0))
      .map((it) => ({
        uid: it.uid,
        label: it.label,
        outcome: it.outcome === "failed" ? "failed" : "todo",
        claimedCount: 0,
        earnedDelta: 0,
        detail: it.detail || "",
      }));
    renderBatchResult(items);

    const totals = data.totals ?? {};
    const kind = totals.failed > 0 ? "err" : "ok";
    state.summary = { text: data.summary || "完成", kind };

    if (Array.isArray(data.accounts)) state.accounts = data.accounts;

    toast(data.summary || "完成", kind);
  } catch (error) {
    const message = String(error?.message ?? error);
    state.summary = { text: message, kind: "err" };
    toast(message, "err");
  } finally {
    setBusy("refreshAll", false);
    render();
  }
}

// 全部用可选链：页面上少一个按钮，不能让整个脚本在加载阶段就崩。
el.claimAll?.addEventListener("click", () => doClaimAll());
el.refreshOne?.addEventListener("click", doRefresh);
el.claimAllAccounts?.addEventListener("click", () => doClaimAllAccounts());
el.refreshAll?.addEventListener("click", () => doRefreshAllAccounts());
el.firstLoginBtn?.addEventListener("click", doFirstLogin);

// 先完成握手再取数：桥还没出现就发请求，会让宿主那边看到的是
// 一个「已加载但没消息」的页面，正好落进 10 秒判死的区间。
hostReady
  .then(() => load())
  .catch(() => load());

// 每 30 秒只刷新「运行时长」这种本地数字，不重读任何接口。
setInterval(() => {
  if (!state.uptimeMs) return;
  state.uptimeMs += 30000;
  renderFooter();
}, 30000);