// redesign-ui.mjs 重排页面：把挤在上面的块摊开，底部补一张账号积分表。
//
// # 现在的毛病
//
//   顶栏 │ 账号条 │ 批量条 │ 批量结果 │ 4 个数字卡 │ 任务清单
//   ↑ 五层堆在上面          ↑ 下面只剩这一块，大片空白
//
// # 新布局
//
//   顶栏（连接状态）
//   ├─ 账号条（横向滚动，带状态徽标）
//   ├─ 两个全局按钮（等宽并排）
//   ├─ 当前账号摘要（一行四格紧凑，不再是四个大卡）
//   ├─ 任务清单（主内容）
//   └─ 账号积分表（每个账号一行：积分 / 待领 / 状态）  ← 新增，填满底部
//
// 批量结果不再单独占一块，直接并进账号积分表 —— 它们本来就是同一份数据。

import { readFileSync, writeFileSync } from "node:fs"

const HTML = new URL("../page/index.html", import.meta.url)
let html = readFileSync(HTML, "utf8")

if (html.includes("scoreboard")) {
  console.log("已存在积分表，跳过")
  process.exit(0)
}

// ── 1) 找到 <div id="content"> ... </div> 整块，整体替换 ──────
const startMarker = `      <div id="content" hidden>`
const startAt = html.indexOf(startMarker)
if (startAt < 0) {
  console.error("未找到 content 区块")
  process.exit(1)
}

// 用括号配平找到对应的结束 </div>
let depth = 0
let i = startAt
let endAt = -1
while (i < html.length) {
  if (html.startsWith("<div", i)) depth += 1
  else if (html.startsWith("</div>", i)) {
    depth -= 1
    if (depth === 0) {
      endAt = i + "</div>".length
      break
    }
  }
  i += 1
}
if (endAt < 0) {
  console.error("未找到 content 结束标签")
  process.exit(1)
}

const newContent = `      <div id="content" hidden>

        <!-- 当前账号一行摘要：比四个大卡片省一半高度 -->
        <section class="summary-row">
          <div class="sum-item">
            <span class="sum-label">已领取</span>
            <strong id="stat-earned" class="sum-value">–</strong>
          </div>
          <div class="sum-item">
            <span class="sum-label">待领</span>
            <strong id="stat-unclaimed" class="sum-value">–</strong>
          </div>
          <div class="sum-item">
            <span class="sum-label">每日赠送</span>
            <strong id="stat-daily" class="sum-value">–</strong>
          </div>
          <div class="sum-item sum-item-wide">
            <span class="sum-label">上次读取</span>
            <strong id="stat-cached" class="sum-value sum-small">–</strong>
          </div>
        </section>

        <!-- 隐藏的旧字段：保留 DOM 引用，避免 app.js 里 null 访问 -->
        <span id="stat-total" hidden></span>
        <span id="stat-source" hidden></span>

        <div id="auth-banner" class="auth-banner" hidden>
          <span id="auth-banner-text"></span>
        </div>

        <p id="claim-summary" class="summary" hidden></p>

        <!-- 单账号动作：只对当前选中的号生效 -->
        <div class="single-actions">
          <button id="claim-all" class="btn btn-primary btn-half" type="button">
            <span class="btn-text">一键领取全部未完成</span>
          </button>
        </div>

        <section id="groups" class="groups"></section>

        <section id="last-claim" class="last-claim" hidden>
          <h2 id="last-claim-head"></h2>
          <ul id="last-claim-list"></ul>
        </section>

        <!-- 账号积分表：每个号一行，填满页面下半部。
             这一块同时承担「批量结果」的职责 —— 它们本是同一份数据。 -->
        <section id="scoreboard" class="scoreboard">
          <header class="score-head">
            <h2>账号积分</h2>
            <span id="score-note" class="score-note"></span>
          </header>
          <div class="score-table">
            <div class="score-row score-row-head">
              <span class="score-c-account">账号</span>
              <span class="score-c-points">积分</span>
              <span class="score-c-todo">待领</span>
              <span class="score-c-state">状态</span>
            </div>
            <div id="score-body" class="score-body"></div>
          </div>
          <!-- 批量执行结果放在表下方，一行一句 -->
          <ul id="batch-result-list" class="batch-list"></ul>
        </section>
      </div>`

html = html.slice(0, startAt) + newContent + html.slice(endAt)

// ── 2) 删掉旧的 batch-result 外壳（已被积分表吸收）───────────
html = html.replace(
  /    <!-- 批量结果：每个账号一行 -->\n    <section id="batch-result" class="batch-result" hidden>[\s\S]*?<\/section>\n\n/,
  "",
)

// ── 3) empty 区块保留，但 batch-result 的引用要留一个隐藏占位 ──
html = html.replace(
  `<section id="scoreboard" class="scoreboard">`,
  `<!-- batch-result 的容器已并入积分表；保留 id 供旧代码引用 -->
        <div id="batch-result" hidden><h2 id="batch-result-head"></h2></div>

        <section id="scoreboard" class="scoreboard">`,
)

writeFileSync(HTML, html)
console.log("已重排 index.html")
console.log("scoreboard:", html.includes('id="scoreboard"'))
console.log("summary-row:", html.includes('class="summary-row"'))
console.log("保留 batch-result:", html.includes('id="batch-result"'))
console.log("行数:", html.split("\n").length)