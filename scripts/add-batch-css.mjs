// add-batch-css.mjs 给 style.css 追加批量领取的样式。
//
// 沿用现有设计语言：--bg-raised / --line / --accent，12px 圆角，320~420px 单列。

import { readFileSync, writeFileSync, appendFileSync } from "node:fs"

const FILE = new URL("../page/assets/style.css", import.meta.url)
const src = readFileSync(FILE, "utf8")

if (src.includes(".batch-bar")) {
  console.log("已存在批量样式，跳过")
  process.exit(0)
}

const css = `

/* ── 全部账号批量领取 ───────────────────────────────────────────────────
 *
 * 批量条常驻在账号 tab 之下：它是这一页的主操作，比「全部刷新」权重高。
 * 布局：左边一行总览，右边一个主按钮；窄屏时按钮整行落下。
 */

.batch-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0 0 var(--gap);
  padding: 10px 12px;
  background: linear-gradient(180deg, var(--bg-raised), var(--bg));
  border: 1px solid var(--line);
  border-radius: var(--radius);
}

.batch-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.batch-sum {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.batch-hint {
  font-size: 10.5px;
  color: var(--text-faint);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.btn-batch {
  flex: 0 0 auto;
  padding: 8px 14px;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

/* 窄屏：按钮独占一行，撑满宽度 */
@media (max-width: 360px) {
  .batch-bar {
    flex-direction: column;
    align-items: stretch;
  }
  .btn-batch {
    width: 100%;
    text-align: center;
  }
}

/* ── 批量结果 ───────────────────────────────────────────────────────── */

.batch-result {
  margin: 0 0 var(--gap);
  padding: 10px 12px;
  background: var(--bg-raised);
  border: 1px solid var(--line);
  border-radius: var(--radius);
}

.batch-result h2 {
  margin: 0 0 8px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: .04em;
  text-transform: uppercase;
  color: var(--text-faint);
}

.batch-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.batch-item {
  display: grid;
  grid-template-columns: 14px 1fr auto;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.batch-mark {
  font-size: 11px;
  font-weight: 700;
  text-align: center;
  line-height: 1;
}

.batch-name {
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.batch-detail {
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* 四种结论各有一个颜色，扫一眼就能分出哪些号出问题 */
.batch-claimed .batch-mark { color: var(--ok); }
.batch-claimed .batch-detail { color: var(--ok); }

.batch-already .batch-mark { color: var(--text-faint); }
.batch-already .batch-detail { color: var(--text-faint); }

.batch-partial .batch-mark { color: var(--warn); }
.batch-partial .batch-detail { color: var(--warn); }

.batch-failed .batch-mark { color: var(--err); }
.batch-failed .batch-detail { color: var(--err); }

.batch-skipped .batch-mark { color: var(--text-faint); }

/* ── 账号 tab 的状态徽标 ───────────────────────────────────────────── */

.tab-badge {
  display: inline-block;
  margin-top: 2px;
  padding: 1px 5px;
  border-radius: 5px;
  font-size: 9.5px;
  font-weight: 600;
  line-height: 1.5;
  white-space: nowrap;
}

.tab-badge.is-done { color: var(--ok); background: #4ade8015; }
.tab-badge.is-todo { color: var(--accent); background: var(--accent-dim); }
.tab-badge.is-unread { color: var(--text-faint); background: #ffffff0d; }
.tab-badge.is-err { color: var(--err); background: #f8717115; }
`

appendFileSync(FILE, css)
console.log("已追加批量样式")
console.log("bytes:", readFileSync(FILE, "utf8").length)