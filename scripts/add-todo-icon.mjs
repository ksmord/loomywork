// add-todo-icon.mjs 给批量结果补 todo 状态的图标。
//
// 刷新是纯读操作：有未完成项的账号标成 todo（•），不是 claimed（✓）。
// claimed 表示「这次真的领到了」，用在刷新上会误导。

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../page/assets/app.js", import.meta.url)
let src = readFileSync(FILE, "utf8")

const OLD = `  const ICON = {
    claimed: "✓",
    partial: "!",
    failed: "×",
  };`

const NEW = `  const ICON = {
    claimed: "✓",
    todo: "•",
    partial: "!",
    failed: "×",
  };`

if (!src.includes(OLD)) {
  console.error("未找到 ICON 表")
  process.exit(1)
}

src = src.replace(OLD, NEW)

// 详情里「待领 N 项」直接从 detail 透传，这里只补一个兜底
src = src.replace(
  `    const bits = [];
    if (it.claimedCount) bits.push(\`+\${it.claimedCount} 项\`);
    if (it.earnedDelta) bits.push(\`+\${fmtPoints(it.earnedDelta)} 积分\`);
    if (!bits.length) bits.push(it.detail || "");`,
  `    const bits = [];
    if (it.claimedCount) bits.push(\`+\${it.claimedCount} 项\`);
    if (it.earnedDelta) bits.push(\`+\${fmtPoints(it.earnedDelta)} 积分\`);
    // 刷新场景没有领取量，直接用后端给的 detail（「待领 3 项」/「登录失效」）
    if (!bits.length) bits.push(it.detail || "");`,
)

writeFileSync(FILE, src)
console.log("已补 todo 图标")
console.log("ICON 含 todo:", /todo: "•"/.test(src))