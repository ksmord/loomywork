// add-scoreboard-css.mjs 追加新布局的样式。
//
// # 三条原则
//
//   ① 顶部只留必要信息，不再堆叠大块
//   ② 摘要从「四个大卡」压成「一行四格」，省一半高度
//   ③ 积分表撑满下方，用 grid 对齐数字，读数像看表格

import { readFileSync, appendFileSync } from "node:fs"

const FILE = new URL("../page/assets/style.css", import.meta.url)
const css = readFileSync(FILE, "utf8")

if (css.includes(".scoreboard")) {
  console.log("已存在积分表样式，跳过")
  process.exit(0)
}

const extra = `

/* ── 当前账号摘要：一行四格 ───────────────────────────────────────────
 *
 * 原来是四个独立大卡（每个约 64px 高 + 间距），四张就是 280px。
 * 压成一行四格后只要 52px —— 侧边栏高度太贵，这一块省下来的正好给积分表。
 */

.summary-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 1px;
  margin: 0 0 10px;
  background: var(--line-soft);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  overflow: hidden;
}

.sum-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 9px;
  background: var(--bg-raised);
  min-width: 0;
}

.sum-label {
  font-size: 9.5px;
  letter-spacing: .03em;
  color: var(--text-faint);
  white-space: nowrap;
}

.sum-value {
  font-size: 14px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sum-small { font-size: 11px; font-weight: 550; color: var(--text-dim); }

/* ── 单账号动作 ─────────────────────────────────────────────────────── */

.single-actions {
  display: grid;
  grid-template-columns: 1fr;
  gap: 8px;
  margin: 0 0 10px;
}

/* ── 账号积分表 ─────────────────────────────────────────────────────── */

.scoreboard {
  margin: 14px 0 0;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--bg-raised);
  overflow: hidden;
}

.score-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 11px;
  border-bottom: 1px solid var(--line-soft);
}

.score-head h2 {
  margin: 0;
  font-size: 11px;
  font-weight: 650;
  letter-spacing: .04em;
  text-transform: uppercase;
  color: var(--text-dim);
}

.score-note {
  font-size: 10.5px;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.score-table { display: block; }

/* 四列：账号自适应，积分/待领/状态固定宽度好对齐 */
.score-row {
  display: grid;
  grid-template-columns: 1fr 58px 40px 52px;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 8px 11px;
  border: 0;
  border-bottom: 1px solid var(--line-soft);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background .12s ease;
}

.score-row:last-child { border-bottom: 0; }
.score-row:hover { background: var(--bg-hover); }

/* 当前选中的账号：左侧一条强调线 */
.score-row.is-active {
  background: var(--bg-hover);
  box-shadow: inset 2px 0 0 var(--accent);
}

.score-row-head {
  cursor: default;
  padding: 6px 11px;
  background: var(--bg);
  font-size: 9.5px;
  letter-spacing: .03em;
  color: var(--text-faint);
}

.score-row-head:hover { background: var(--bg); }

.score-c-account {
  font-size: 12px;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.score-c-points {
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  text-align: right;
  color: var(--text);
}

.score-c-todo {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-align: right;
  color: var(--text-dim);
}

.score-c-todo.is-done { color: var(--ok); }

.score-c-state {
  font-size: 9.5px;
  font-weight: 600;
  text-align: center;
  padding: 1px 0;
  border-radius: 5px;
  color: var(--text-faint);
}

.score-c-state.is-done { color: var(--ok); background: #4ade8015; }
.score-c-state.is-todo { color: var(--accent); background: var(--accent-dim); }
.score-c-state.is-unread { color: var(--text-faint); background: #ffffff0d; }
.score-c-state.is-err { color: var(--err); background: #f8717115; }

.score-empty {
  margin: 0;
  padding: 14px 11px;
  font-size: 11.5px;
  color: var(--text-faint);
  text-align: center;
}

/* 表下方：批量执行结果 */
.scoreboard .batch-list {
  padding: 0 11px 10px;
  border-top: 1px solid var(--line-soft);
  padding-top: 8px;
}

.scoreboard .batch-list:empty { display: none; }
`

appendFileSync(FILE, extra)
console.log("已追加积分表样式")
console.log(".scoreboard:", readFileSync(FILE, "utf8").includes(".scoreboard"))