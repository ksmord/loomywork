// harden-render.mjs 给渲染层加最后的防线。
//
// # 为什么还要兜一层
//
// render() 的调用链是：
//
//   render() → renderTabs() → renderBatchBar() → renderBody() → ...
//
// renderBatchBar() 在第二位。它一旦抛错，后面 renderBody / renderButtons /
// renderFooter 全都不执行 —— 页面停在半渲染状态，然后被最外层 catch 兜成
// 「连不上本机服务」。真实原因（某个 el 是 null）永远不会显示给用户。
//
// 两件事：
//   ① 每个 renderXxx 单独 try/catch，一个坏不连坐
//   ② render 内部所有 el.batchXxx 访问改成可选链

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../page/assets/app.js", import.meta.url)
let src = readFileSync(FILE, "utf8")

if (src.includes("function safeRender")) {
  console.log("已有防线，跳过")
  process.exit(0)
}

// ── 1) render() 改成逐段容错 ─────────────────────────────────
const OLD_RENDER = `function render() {
  renderTabs();
  renderBatchBar();
  renderBody();
  renderButtons();
  renderFooter();
}`

const NEW_RENDER = `/**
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
    console.error(\`[loomywork] 渲染 \${name} 失败:\`, error?.message ?? error);
  }
}

function render() {
  safeRender("tabs", renderTabs);
  safeRender("batch", renderBatchBar);
  safeRender("body", renderBody);
  safeRender("buttons", renderButtons);
  safeRender("footer", renderFooter);
}`

if (!src.includes(OLD_RENDER)) {
  console.error("未找到 render() 目标片段")
  process.exit(1)
}
src = src.replace(OLD_RENDER, NEW_RENDER)

// ── 2) renderBatchBar 里的 el 访问全部可选链 ─────────────────
src = src.replace(
  `function renderBatchBar() {
  if (!state.accounts.length) {
    el.batchSum.textContent = "还没有账号";
    el.claimAllAccounts.disabled = true;
    return;
  }`,
  `function renderBatchBar() {
  if (!el.batchSum) return; // 区块不在页面上，直接跳过

  if (!state.accounts.length) {
    el.batchSum.textContent = "还没有账号";
    if (el.claimAllAccounts) el.claimAllAccounts.disabled = true;
    return;
  }`,
)

src = src.replace(
  `  el.batchHint.textContent = pending
    ? "已领完的账号会自动跳过"
    : "全部账号都已领完，点了也不会重复上报";

  el.claimAllAccounts.disabled = state.busy.has("batch") || pending === 0;`,
  `  if (el.batchHint) {
    el.batchHint.textContent = pending
      ? "已领完的账号会自动跳过"
      : "全部账号都已领完，点了也不会重复上报";
  }

  if (el.claimAllAccounts) {
    el.claimAllAccounts.disabled = state.busy.has("batch") || pending === 0;
  }`,
)

// ── 3) renderBatchResult 的入口也防 ──────────────────────────
src = src.replace(
  `function renderBatchResult(items) {
  if (!Array.isArray(items) || !items.length) {
    el.batchResult.hidden = true;
    return;
  }`,
  `function renderBatchResult(items) {
  if (!el.batchResult || !el.batchResultList) return;
  if (!Array.isArray(items) || !items.length) {
    el.batchResult.hidden = true;
    return;
  }`,
)

writeFileSync(FILE, src)
console.log("已写入")
console.log("safeRender:", src.includes("function safeRender"))
console.log("render 分段:", src.includes('safeRender("batch", renderBatchBar)'))
console.log("batchSum 防 null:", src.includes("if (!el.batchSum) return;"))