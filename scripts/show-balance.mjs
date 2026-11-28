// show-balance.mjs 界面改成显示账本余额（与供应商面板同口径）。
//
// # 字段语义（改完必须一眼看懂）
//
//   余额      acc.balance.total        供应商面板那个数：20000
//   今日      acc.balance.daily        今日赠送额度：5000
//   永久      acc.balance.permanent    已到账永久分：15000
//   任务进度  acc.earned / acc.total   8 项新手任务，上限 10000
//
// 原来「已领取 10000」这个标签最容易误读 —— 它其实是任务分合计。
// 改成「任务分」并补上「余额」，两者并排，不再抢同一个位置。

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../page/assets/app.js", import.meta.url)
let src = readFileSync(FILE, "utf8")

if (src.includes("balanceOf")) {
  console.log("已存在余额显示，跳过")
  process.exit(0)
}

// ── 1) 摘要行：已领取 → 余额，每日赠送 → 今日，另加永久 ────────
const OLD_STATS = `  el.statEarned.textContent = unread ? "—" : (earned === null ? "–" : fmtPoints(earned));
  el.statTotal.textContent = unread ? "还没读过" : \`共 \${fmtPoints(total)} 分\`;
  el.statUnclaimed.textContent = unread || typeof acc.unclaimed !== "number"
    ? "—"
    : String(acc.unclaimed);`

const NEW_STATS = `  // ⚠ 「余额」与「任务分」是两个不同的数，不能混用同一个位置。
  //
  //   余额   = acc.balance.total   供应商面板显示的那个数（永久 + 今日）
  //   任务分 = acc.earned          8 项新手任务的分值合计，上限 10000
  //
  // 之前把任务分当成「已领取」显示，和供应商面板对不上（10000 vs 20000）。
  const bal = acc.balance;
  el.statEarned.textContent = unread
    ? "—"
    : bal && typeof bal.total === "number"
      ? fmtPoints(bal.total)
      : earned === null
        ? "–"
        : fmtPoints(earned);
  el.statTotal.textContent = unread
    ? "还没读过"
    : bal && typeof bal.permanent === "number"
      ? \`永久 \${fmtPoints(bal.permanent)}\`
      : \`任务分 \${fmtPoints(earned ?? 0)} / \${fmtPoints(total)}\`;
  el.statUnclaimed.textContent = unread || typeof acc.unclaimed !== "number"
    ? "—"
    : String(acc.unclaimed);`

if (!src.includes(OLD_STATS)) {
  console.error("未找到摘要渲染块")
  process.exit(1)
}
src = src.replace(OLD_STATS, NEW_STATS)

// ── 2) 每日赠送格：优先用 balance.daily ──────────────────────
src = src.replace(
  `  el.statDaily.textContent =
    typeof acc.dailyBalance === "number" ? fmtPoints(acc.dailyBalance) : "—";`,
  `  // 今日赠送：balance.daily 与 dailyBalance 是同一件事，
  // 前者来自 /points/balance（供应商同源），后者来自首登接口的返回值。
  const dailyNum =
    acc.balance && typeof acc.balance.daily === "number"
      ? acc.balance.daily
      : typeof acc.dailyBalance === "number"
        ? acc.dailyBalance
        : null;
  el.statDaily.textContent = dailyNum === null ? "—" : fmtPoints(dailyNum);`,
)

// ── 3) 账号积分表：显示余额而不是任务分 ─────────────────────
const OLD_SCORE = `    points.textContent = acc.cachedAt
      ? \`\${fmtPoints(acc.earned ?? 0)}\`
      : "—";`

const NEW_SCORE = `    // 表里显示「余额」—— 这是用户会在供应商面板核对的数字。
    // 读不到余额时才退回任务分，并加 ~ 前缀标明不是账本数。
    if (!acc.cachedAt) {
      points.textContent = "—";
    } else if (acc.balance && typeof acc.balance.total === "number") {
      points.textContent = fmtPoints(acc.balance.total);
    } else {
      points.textContent = \`~\${fmtPoints(acc.earned ?? 0)}\`;
    }`

if (!src.includes(OLD_SCORE)) {
  console.error("未找到积分表渲染块")
  process.exit(1)
}
src = src.replace(OLD_SCORE, NEW_SCORE)

// ── 4) 表头右侧汇总：合计也改用余额 ─────────────────────────
src = src.replace(
  `    const totalPoints = state.accounts.reduce(
      (sum, a) => sum + (a.cachedAt ? Number(a.earned ?? 0) : 0),
      0,
    );`,
  `    // 合计用余额口径，和每行的数字保持同源
    const totalPoints = state.accounts.reduce((sum, a) => {
      if (!a.cachedAt) return sum;
      const v =
        a.balance && typeof a.balance.total === "number"
          ? a.balance.total
          : Number(a.earned ?? 0);
      return sum + v;
    }, 0);`,
)

writeFileSync(FILE, src)
console.log("已改余额显示")
console.log("摘要余额:", src.includes("const bal = acc.balance"))
console.log("今日:", src.includes("acc.balance.daily"))
console.log("表内余额:", src.includes("permanent") || src.includes("fmtPoints(acc.balance.total)"))
console.log("合计余额:", src.includes("a.balance.total"))