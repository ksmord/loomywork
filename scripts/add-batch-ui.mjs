// add-batch-ui.mjs 给 index.html 加批量领取区块。
//
// # 加什么
//
//	1) 账号 tab 之下：批量条（总览 + 一键领取按钮）
//	2) 批量结果列表：每个账号一行结论
//
// 锚点都是页面里唯一的字符串，插入后回读校验。

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../page/index.html", import.meta.url)
let src = readFileSync(FILE, "utf8")

if (src.includes("batch-bar")) {
  console.log("已存在批量区块，跳过")
  process.exit(0)
}

// ── 批量条：插在 account-tabs 之后 ────────────────────────────
const tabsAnchor = `    <nav id="account-tabs" class="tabs" aria-label="账号"></nav>`

const batchBar = `${tabsAnchor}

    <!-- 全部账号批量领取。
         语义：已领完的账号跳过、没缓存的先读上游，逐个串行跑。
         判据与实现在 src/batch.mjs；这里只负责呈现。 -->
    <section id="batch-bar" class="batch-bar">
      <div class="batch-info">
        <span id="batch-sum" class="batch-sum">统计中…</span>
        <span id="batch-hint" class="batch-hint">已领完的账号会自动跳过</span>
      </div>
      <button id="claim-all-accounts" class="btn btn-primary btn-batch" type="button">
        <span class="btn-text">全部账号一键领取</span>
        <span class="spinner" aria-hidden="true"></span>
      </button>
    </section>

    <!-- 批量结果：每个账号一行 -->
    <section id="batch-result" class="batch-result" hidden>
      <h2 id="batch-result-head">批量结果</h2>
      <ul id="batch-result-list" class="batch-list"></ul>
    </section>`

if (!src.includes(tabsAnchor)) {
  console.error("未找到 account-tabs 锚点")
  process.exit(1)
}
src = src.replace(tabsAnchor, batchBar)

writeFileSync(FILE, src)
console.log("已写入批量 UI")
console.log("batch-bar:", src.includes('id="batch-bar"'))
console.log("claim-all-accounts:", src.includes('id="claim-all-accounts"'))