// polish-ui.mjs 收尾：把批量条挂进 render()，并给账号 tab 加状态徽标。
//
// # 为什么 tab 要加徽标
//
// 5 个账号并排时，只显示「earned / total」看不出**哪个还需要点**。
// 加一个短徽标（待领 6 / 已领完 / 未读 / 失效），一眼能扫出要处理哪些号。

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../page/assets/app.js", import.meta.url)
let src = readFileSync(FILE, "utf8")

// ── 1) render() 里加 renderBatchBar() ────────────────────────
const renderAnchor = `function render() {
  renderTabs();
  renderBody();
  renderButtons();
  renderFooter();
}`

if (!src.includes(renderAnchor)) {
  console.error("未找到 render() 锚点")
  process.exit(1)
}
src = src.replace(
  renderAnchor,
  `function render() {
  renderTabs();
  renderBatchBar();
  renderBody();
  renderButtons();
  renderFooter();
}`,
)

// ── 2) tab 加状态徽标 ────────────────────────────────────────
const tabAnchor = `    const meta = document.createElement("span");
    meta.className = "tab-meta";
    // 未读和「真的 0 分」必须分开：否则次号会显示 0 / 10000，
    // 让人以为任务一项没做，实际只是没读过缓存。
    if (!acc.cachedAt) {
      meta.textContent = "未读";
    } else {
      const earned = typeof acc.earned === "number" ? acc.earned : 0;
      const total = typeof acc.total === "number" ? acc.total : state.totalPoints;
      meta.textContent = \`\${earned} / \${total}\`;
    }

    btn.append(name, meta);`

const tabNew = `    const meta = document.createElement("span");
    meta.className = "tab-meta";
    // 未读和「真的 0 分」必须分开：否则次号会显示 0 / 10000，
    // 让人以为任务一项没做，实际只是没读过缓存。
    if (!acc.cachedAt) {
      meta.textContent = "未读";
    } else {
      const earned = typeof acc.earned === "number" ? acc.earned : 0;
      const total = typeof acc.total === "number" ? acc.total : state.totalPoints;
      meta.textContent = \`\${earned} / \${total}\`;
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
      badge.textContent = \`待领 \${acc.unclaimed}\`;
    } else {
      badge.textContent = "";
    }
    if (!badge.textContent) badge.hidden = true;

    btn.append(name, meta, badge);`

if (!src.includes(tabAnchor)) {
  console.error("未找到 tab-meta 锚点")
  process.exit(1)
}
src = src.replace(tabAnchor, tabNew)

writeFileSync(FILE, src)
console.log("已写入")
console.log("render 挂载:", src.includes("  renderBatchBar();\n  renderBody();"))
console.log("tab 徽标:", src.includes("tab-badge"))