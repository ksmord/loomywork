// fix-bindings.mjs 修事件绑定的 null 崩溃 + 加积分表渲染。
//
// # 崩溃点
//
//   el.claimAllAccounts.addEventListener(...)   ← 元素不在页面上就 TypeError
//   el.refreshAll.addEventListener(...)
//
// 加载阶段就抛，整个 app.js 后面的代码全不执行 → 页面永远连不上。
// 全部改成可选链，并保留原有行为。

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../page/assets/app.js", import.meta.url)
let src = readFileSync(FILE, "utf8")

// ── 1) 事件绑定全部防 null ───────────────────────────────────
const BIND_OLD = `el.claimAll.addEventListener("click", () => doClaimAll());
el.refreshOne?.addEventListener("click", doRefresh);
el.claimAllAccounts.addEventListener("click", () => doClaimAllAccounts());
el.refreshAll.addEventListener("click", () => doRefreshAllAccounts());
el.firstLoginBtn?.addEventListener("click", doFirstLogin);`

const BIND_NEW = `// 全部用可选链：页面上少一个按钮，不能让整个脚本在加载阶段就崩。
el.claimAll?.addEventListener("click", () => doClaimAll());
el.refreshOne?.addEventListener("click", doRefresh);
el.claimAllAccounts?.addEventListener("click", () => doClaimAllAccounts());
el.refreshAll?.addEventListener("click", () => doRefreshAllAccounts());
el.firstLoginBtn?.addEventListener("click", doFirstLogin);`

if (!src.includes(BIND_OLD)) {
  console.error("未找到绑定区块")
  process.exit(1)
}
src = src.replace(BIND_OLD, BIND_NEW)

// ── 2) el 引用补上积分表新元素 ───────────────────────────────
if (!src.includes("scoreBody")) {
  src = src.replace(
    `  batchResultList: $("batch-result-list"),
};`,
    `  batchResultList: $("batch-result-list"),
  scoreBody: $("score-body"),
  scoreNote: $("score-note"),
};`,
  )
}

writeFileSync(FILE, src)
console.log("已修绑定")
console.log("可选链:", src.includes("el.claimAllAccounts?.addEventListener"))
console.log("scoreBody 引用:", src.includes('scoreBody: $("score-body")'))