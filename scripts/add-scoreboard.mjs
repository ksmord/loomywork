// add-scoreboard.mjs 加账号积分表的渲染逻辑。
//
// # 这张表解决什么
//
// 原来「批量结果」是临时块：跑完才有内容，平时空着；而下面的页面又空。
// 现在改成常驻表：每个账号一行，随时能看到「这个号多少分、还差几项、什么状态」。
//
// 数据来源：state.accounts（后端 accountView 已经算好，前端不再重算口径）

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../page/assets/app.js", import.meta.url)
let src = readFileSync(FILE, "utf8")

if (src.includes("function renderScoreboard")) {
  console.log("已存在积分表渲染，跳过")
  process.exit(0)
}

const fn = `/**
 * 账号积分表：每个账号一行。
 *
 * 列：账号 / 积分 / 待领 / 状态
 *
 * # 为什么「未读」不能显示成 0
 *
 * cachedAt 为 0 时 is-read 才有区别：那表示还没读过上游，不是「一分没领」。
 * 显示 0 会误导用户以为任务没做，实际只是没数据。
 */
function renderScoreboard() {
  if (!el.scoreBody) return;

  el.scoreBody.textContent = "";

  if (!state.accounts.length) {
    const empty = document.createElement("p");
    empty.className = "score-empty";
    empty.textContent = "还没有读到账号";
    el.scoreBody.append(empty);
    if (el.scoreNote) el.scoreNote.textContent = "";
    return;
  }

  for (const acc of state.accounts) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "score-row";
    if (acc.uid === activeAccount()?.uid) row.classList.add("is-active");
    row.addEventListener("click", () => {
      if (state.activeUid === acc.uid) return;
      state.activeUid = acc.uid;
      state.summary = null;
      state.claimResult = null;
      render();
    });

    const name = document.createElement("span");
    name.className = "score-c-account";
    const short = acc.nickname || acc.phone || acc.uid.slice(0, 8);
    name.textContent = short;

    const points = document.createElement("span");
    points.className = "score-c-points";
    points.textContent = acc.cachedAt
      ? \`\${fmtPoints(acc.earned ?? 0)}\`
      : "—";

    const todo = document.createElement("span");
    todo.className = "score-c-todo";
    if (acc.authError) {
      todo.textContent = "—";
    } else if (!acc.cachedAt) {
      todo.textContent = "未读";
    } else if (typeof acc.unclaimed === "number") {
      todo.textContent = acc.unclaimed === 0 ? "0" : String(acc.unclaimed);
      if (acc.unclaimed === 0) todo.classList.add("is-done");
    } else {
      todo.textContent = "—";
    }

    const state_ = document.createElement("span");
    state_.className = "score-c-state";
    if (acc.authError) {
      state_.textContent = "失效";
      state_.classList.add("is-err");
    } else if (!acc.cachedAt) {
      state_.textContent = "未读";
      state_.classList.add("is-unread");
    } else if (acc.unclaimed === 0) {
      state_.textContent = "已领完";
      state_.classList.add("is-done");
    } else if (typeof acc.unclaimed === "number" && acc.unclaimed > 0) {
      state_.textContent = "待领";
      state_.classList.add("is-todo");
    } else {
      state_.textContent = "—";
    }

    row.append(name, points, todo, state_);
    el.scoreBody.append(row);
  }

  // 表头右侧的汇总
  if (el.scoreNote) {
    const totalPoints = state.accounts.reduce(
      (sum, a) => sum + (a.cachedAt ? Number(a.earned ?? 0) : 0),
      0,
    );
    const done = state.accounts.filter((a) => a.unclaimed === 0).length;
    const unread = state.accounts.filter((a) => !a.cachedAt && !a.authError).length;
    const bits = [\`合计 \${fmtPoints(totalPoints)}\`];
    if (done) bits.push(\`\${done} 已领完\`);
    if (unread) bits.push(\`\${unread} 未读\`);
    el.scoreNote.textContent = bits.join(" · ");
  }
}

`

const anchor = `function renderBatchBar() {`
if (!src.includes(anchor)) {
  console.error("未找到 renderBatchBar 锚点")
  process.exit(1)
}
src = src.replace(anchor, fn + anchor)

// 挂进 render()
src = src.replace(
  `  safeRender("batch", renderBatchBar);`,
  `  safeRender("batch", renderBatchBar);\n  safeRender("score", renderScoreboard);`,
)

writeFileSync(FILE, src)
console.log("已写入积分表渲染")
console.log("renderScoreboard:", src.includes("function renderScoreboard"))
console.log("挂进 render:", src.includes('safeRender("score", renderScoreboard)'))