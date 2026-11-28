// add-batch-js.mjs 给 app.js 接上批量领取。
//
// # 三处插入
//
//	1) el 缓存对象：加 4 个新元素引用
//	2) 末尾事件绑定：加 claim-all-accounts 的 click
//	3) 函数区：加 renderBatchBar / renderBatchResult / doClaimAllAccounts
//
// 判据全部来自后端 /api/claim-all 返回的 totals，不在前端重算。

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../page/assets/app.js", import.meta.url)
let src = readFileSync(FILE, "utf8")

if (src.includes("doClaimAllAccounts")) {
  console.log("已存在批量逻辑，跳过")
  process.exit(0)
}

// ── 1) el 引用 ───────────────────────────────────────────────
const elAnchor = `  refreshAll: $("refresh-all"),
};`
if (!src.includes(elAnchor)) {
  console.error("未找到 el 锚点")
  process.exit(1)
}
src = src.replace(
  elAnchor,
  `  refreshAll: $("refresh-all"),
  batchBar: $("batch-bar"),
  batchSum: $("batch-sum"),
  batchHint: $("batch-hint"),
  claimAllAccounts: $("claim-all-accounts"),
  batchResult: $("batch-result"),
  batchResultHead: $("batch-result-head"),
  batchResultList: $("batch-result-list"),
};`,
)

// ── 2) 函数区：插在事件绑定之前 ───────────────────────────────
const fnAnchor = `el.claimAll.addEventListener("click", () => doClaimAll());`
if (!src.includes(fnAnchor)) {
  console.error("未找到 claimAll 绑定锚点")
  process.exit(1)
}

const batchFns = `// ── 全部账号批量领取 ────────────────────────────────────────────────────
//
// 判据全来自后端：totals.touched 是「真正打上游的号数」，totals.already 是
// 「已领完被跳过的号数」。前端不重算，避免两边口径不一致。

/** 批量条上那行总览：待领几个号、已领完几个号。 */
function renderBatchBar() {
  if (!state.accounts.length) {
    el.batchSum.textContent = "还没有账号";
    el.claimAllAccounts.disabled = true;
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
  if (pending) parts.push(\`\${pending} 个号待领\`);
  if (done) parts.push(\`\${done} 个号已领完\`);
  if (broken) parts.push(\`\${broken} 个号登录失效\`);
  el.batchSum.textContent = parts.length ? parts.join(" · ") : \`\${state.accounts.length} 个账号\`;

  el.batchHint.textContent = pending
    ? "已领完的账号会自动跳过"
    : "全部账号都已领完，点了也不会重复上报";

  el.claimAllAccounts.disabled = state.busy.has("batch") || pending === 0;
}

/** 批量结果列表：每个账号一行。 */
function renderBatchResult(items) {
  if (!Array.isArray(items) || !items.length) {
    el.batchResult.hidden = true;
    return;
  }
  el.batchResult.hidden = false;
  el.batchResultList.textContent = "";

  const ICON = {
    claimed: "✓",
    already: "✓",
    partial: "!",
    failed: "×",
    skipped: "–",
  };

  for (const it of items) {
    const li = document.createElement("li");
    li.className = \`batch-item batch-\${it.outcome}\`;

    const mark = document.createElement("span");
    mark.className = "batch-mark";
    mark.textContent = ICON[it.outcome] ?? "·";

    const name = document.createElement("span");
    name.className = "batch-name";
    name.textContent = it.label;

    const detail = document.createElement("span");
    detail.className = "batch-detail";
    const bits = [];
    if (it.claimedCount) bits.push(\`+\${it.claimedCount} 项\`);
    if (it.earnedDelta) bits.push(\`+\${fmtPoints(it.earnedDelta)} 积分\`);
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

`

src = src.replace(fnAnchor, batchFns + `el.claimAll.addEventListener("click", () => doClaimAll());`)

// ── 3) 新按钮的事件绑定 ───────────────────────────────────────
const bindAnchor = `el.refreshAll.addEventListener("click", doRefresh);`
if (!src.includes(bindAnchor)) {
  console.error("未找到 refreshAll 绑定锚点")
  process.exit(1)
}
src = src.replace(
  bindAnchor,
  `el.claimAllAccounts.addEventListener("click", () => doClaimAllAccounts());
${bindAnchor}`,
)

writeFileSync(FILE, src)
console.log("已写入批量 JS")
console.log("doClaimAllAccounts:", src.includes("async function doClaimAllAccounts"))
console.log("renderBatchBar:", src.includes("function renderBatchBar"))
console.log("绑定:", src.includes('claimAllAccounts.addEventListener'))