// quiet-batch-result.mjs 批量结果只显示「有信息量」的行。
//
// # 为什么
//
// 账号表已经逐行显示「积分 / 待领 / 状态」。批量跑完再补一份
// 「✓ 150****0673 已全部领取」×5，是把同一件事说两遍：
//
//   · 表格里状态列已经写着「已领完」
//   · 这五行没有带来任何新信息，只是把表格又抄了一遍
//
// # 只保留三类
//
//   claimed   这次真的领到了东西（+N 项 / +积分）
//   partial   部分待确认，需要人再看一眼
//   failed    失败，必须处理
//
// 「already / skipped」直接不显示 —— 表格的状态列已经说明白了。

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../page/assets/app.js", import.meta.url)
let src = readFileSync(FILE, "utf8")

if (src.includes("SILENT_OUTCOMES")) {
  console.log("已存在过滤逻辑，跳过")
  process.exit(0)
}

const OLD_HEAD = `  el.batchResult.hidden = false;
  el.batchResultList.textContent = "";

  const ICON = {
    claimed: "✓",
    already: "✓",
    partial: "!",
    failed: "×",
    skipped: "–",
  };

  for (const it of items) {`

const NEW_HEAD = `  // 只显示有信息量的三类；「已领完 / 跳过」表格里已经写了，不重复。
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
    partial: "!",
    failed: "×",
  };

  for (const it of shown) {`

if (!src.includes(OLD_HEAD)) {
  console.error("未找到 renderBatchResult 开头")
  process.exit(1)
}
src = src.replace(OLD_HEAD, NEW_HEAD)

writeFileSync(FILE, src)
console.log("已过滤静默结果")
console.log("SILENT_OUTCOMES:", src.includes("SILENT_OUTCOMES"))
console.log("shown 过滤:", src.includes("for (const it of shown)"))