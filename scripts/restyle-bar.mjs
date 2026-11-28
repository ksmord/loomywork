// restyle-bar.mjs 把批量条改成「上：总览 / 下：两个等宽按钮」。
//
// # 布局意图（照爸爸的要求）
//
//   全部刷新 和 全部领取 放在中间，一样大、一样长。
//   所以用 grid 两列 + 1fr 1fr，不看内容长短，永远各占一半。

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../page/assets/style.css", import.meta.url)
let css = readFileSync(FILE, "utf8")

if (css.includes(".batch-actions")) {
  console.log("已存在新样式，跳过")
  process.exit(0)
}

// ── 1) 替换 .batch-bar 布局：从横排改为竖排 ─────────────────────
const oldBar = `.batch-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0 0 var(--gap);
  padding: 10px 12px;
  background: linear-gradient(180deg, var(--bg-raised), var(--bg));
  border: 1px solid var(--line);
  border-radius: var(--radius);
}`

const newBar = `.batch-bar {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0 0 var(--gap);
  padding: 10px 12px 12px;
  background: linear-gradient(180deg, var(--bg-raised), var(--bg));
  border: 1px solid var(--line);
  border-radius: var(--radius);
}

/* 两个全局按钮：grid 两列 1fr，永远等宽等高，与文字长短无关 */
.batch-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.btn-half {
  width: 100%;
  min-height: 34px;
  padding: 8px 10px;
  font-size: 12px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  white-space: nowrap;
}`

if (!css.includes(oldBar)) {
  console.error("未找到 .batch-bar 原样式")
  process.exit(1)
}
css = css.replace(oldBar, newBar)

// ── 2) 让 .batch-info 横排一行（原来就能横排，这里显式化） ────
css = css.replace(
  `.batch-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}`,
  `.batch-info {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}`,
)

// ── 3) 窄屏不再堆叠（两个按钮永远并排，爸爸要的就是等宽并排） ──
const oldMedia = `@media (max-width: 360px) {
  .batch-bar {
    flex-direction: column;
    align-items: stretch;
  }
  .btn-batch {
    width: 100%;
    text-align: center;
  }
}`

if (css.includes(oldMedia)) {
  css = css.replace(oldMedia, `/* 窄屏也保持两列等宽 —— 两个按钮各占一半，不堆叠 */`)
}

writeFileSync(FILE, css)
console.log("已改样式")
console.log("batch-actions:", css.includes(".batch-actions"))
console.log("btn-half:", css.includes(".btn-half"))
console.log("grid:", css.includes("grid-template-columns: 1fr 1fr"))