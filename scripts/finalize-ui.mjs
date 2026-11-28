// finalize-ui.mjs 收口：两个全局按钮并排、等宽等长，并修掉 refresh-all 的绑定。
//
// # 参照截图的三处问题
//
//	① 「全部刷新」绑的是 doRefresh()，只读当前账号 → 拆出 doRefreshAllAccounts()
//	② 五个按钮散在两处（topbar + 内容区），功能重复 → 只留两个全局按钮
//	③ 两个按钮不在一行、不等宽 → 中间并排，flex:1 各占一半

import { readFileSync, writeFileSync } from "node:fs"

// ─────────────────────────── index.html ───────────────────────────
const HTML = new URL("../page/index.html", import.meta.url)
let html = readFileSync(HTML, "utf8")

// 1) topbar 里那个「全部刷新」按钮：移除（功能移入中栏）
const topbarBtn = `        <button id="refresh-all" class="btn btn-ghost" type="button">全部刷新</button>\n`
if (html.includes(topbarBtn)) {
  html = html.replace(topbarBtn, "")
}

// 2) batch-bar 改成两个等宽按钮
const oldBar = /    <section id="batch-bar" class="batch-bar">[\s\S]*?<\/section>/
const newBar = `    <!-- 两个全局动作，并排等宽。
         「全部刷新」= 逐个账号读上游进度（含已领完的号，用来对账）
         「全部领取」= 逐个账号领未完成的项（已领完的号跳过） -->
    <section id="batch-bar" class="batch-bar">
      <div class="batch-info">
        <span id="batch-sum" class="batch-sum">统计中…</span>
        <span id="batch-hint" class="batch-hint">已领完的账号会自动跳过</span>
      </div>
      <div class="batch-actions">
        <button id="refresh-all" class="btn btn-ghost btn-half" type="button">
          <span class="btn-text">全部刷新</span>
          <span class="spinner" aria-hidden="true"></span>
        </button>
        <button id="claim-all-accounts" class="btn btn-primary btn-half" type="button">
          <span class="btn-text">全部领取</span>
          <span class="spinner" aria-hidden="true"></span>
        </button>
      </div>
    </section>`

if (!oldBar.test(html)) {
  console.error("未找到 batch-bar 区块")
  process.exit(1)
}
html = html.replace(oldBar, newBar)

// 3) 内容区里重复的三个按钮：移除「读上游进度」与「刷新每日积分」，
//    保留「一键领取」（它是对**当前账号**的操作，不是全局的）
html = html.replace(
  /          <button id="refresh-one"[\s\S]*?<\/button>\n/,
  "",
)
html = html.replace(
  /          <button id="first-login"[\s\S]*?<\/button>\n/,
  "",
)

writeFileSync(HTML, html)

// ─────────────────────────── app.js ───────────────────────────
const APP = new URL("../page/assets/app.js", import.meta.url)
let app = readFileSync(APP, "utf8")

// 4) 新增 doRefreshAllAccounts（若还没有）
if (!app.includes("doRefreshAllAccounts")) {
  const bindAnchor = `el.claimAll.addEventListener("click", () => doClaimAll());`
  if (!app.includes(bindAnchor)) {
    console.error("未找到绑定锚点")
    process.exit(1)
  }

  const fn = `/**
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

    const items = (data.batch || []).map((it) => ({
      uid: it.uid,
      label: it.label,
      outcome: it.outcome === "failed" ? "failed" : it.unclaimed > 0 ? "claimed" : "already",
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

`
  app = app.replace(bindAnchor, fn + bindAnchor)
}

// 5) 换绑
app = app.replace(
  `el.refreshAll.addEventListener("click", doRefresh);`,
  `el.refreshAll.addEventListener("click", () => doRefreshAllAccounts());`,
)

// 6) refreshOne / firstLogin 的按钮已从 HTML 移除 → 绑定要防 null
app = app.replace(
  `el.refreshOne.addEventListener("click", doRefresh);`,
  `el.refreshOne?.addEventListener("click", doRefresh);`,
)
app = app.replace(
  `el.firstLoginBtn.addEventListener("click", doFirstLogin);`,
  `el.firstLoginBtn?.addEventListener("click", doFirstLogin);`,
)

// 7) 忙态：两个按钮互斥
app = app.replace(
  `  el.refreshAll.disabled = !acc || busyRefresh || busyClaim;`,
  `  el.refreshAll.disabled =
    state.busy.has("refreshAll") || state.busy.has("batch") || busyClaim;`,
)
app = app.replace(
  `  el.refreshAll.classList.toggle("is-busy", busyRefresh);`,
  `  el.refreshAll.classList.toggle("is-busy", state.busy.has("refreshAll"));`,
)

writeFileSync(APP, app)

console.log("已写入 index.html / app.js")
console.log("batch-actions:", html.includes("batch-actions"))
console.log("refresh-all 在 batch-bar 内:", /batch-bar[\s\S]*refresh-all/.test(html))
console.log("doRefreshAllAccounts:", app.includes("async function doRefreshAllAccounts"))
console.log("换绑:", app.includes('el.refreshAll.addEventListener("click", () => doRefreshAllAccounts())'))
console.log("refreshOne 防 null:", app.includes("el.refreshOne?.addEventListener"))
console.log("firstLogin 防 null:", app.includes("el.firstLoginBtn?.addEventListener"))