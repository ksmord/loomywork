// fix-null-buttons.mjs 修 null 按钮崩溃。
//
// # 崩在哪
//
// 上一轮把「读上游进度」(#refresh-one) 和「刷新每日积分」(#first-login)
// 从 index.html 删掉了，但 renderButtons() 还在写：
//
//   el.refreshOne.disabled = ...
//   el.refreshOne.classList.toggle(...)
//   el.firstLoginBtn.disabled = ...
//   el.firstLoginBtn.classList.toggle(...)
//
// el.refreshOne 是 null → TypeError: Cannot set properties of null (setting 'disabled')
// render() 抛错 → 整页 paint 中断 → 落到最外层 catch，报「连不上本机服务」。
//
// # 修法
//
// 用「元素不存在就跳过」的写法，而不是删掉这几行 —— 这样将来把按钮加回来
// 也不必再改逻辑。判断统一收敛到一个 setBtn() 辅助函数里。

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../page/assets/app.js", import.meta.url)
let src = readFileSync(FILE, "utf8")

const OLD = `  el.claimAll.disabled = !acc || busyClaim || authBroken;
  el.refreshOne.disabled = !acc || busyRefresh || busyClaim;
  el.firstLoginBtn.disabled = !acc || busyLogin || authBroken;
  el.refreshAll.disabled =
    state.busy.has("refreshAll") || state.busy.has("batch") || busyClaim;

  el.claimAll.classList.toggle("is-busy", busyClaim);
  el.refreshOne.classList.toggle("is-busy", busyRefresh);
  el.firstLoginBtn.classList.toggle("is-busy", busyLogin);
  el.refreshAll.classList.toggle("is-busy", state.busy.has("refreshAll"));`

const NEW = `  // ⚠ 用 setBtn() 而不是直接点属性。
  //
  // 「读上游进度」「刷新每日积分」两个按钮已经从页面移除，el 引用是 null。
  // 直接写 el.refreshOne.disabled 会抛 TypeError，把整个 render() 打断，
  // 最后落到最外层 catch 报成「连不上本机服务」—— 错因和真实原因完全无关。
  setBtn(el.claimAll, !acc || busyClaim || authBroken, busyClaim);
  setBtn(el.refreshOne, !acc || busyRefresh || busyClaim, busyRefresh);
  setBtn(el.firstLoginBtn, !acc || busyLogin || authBroken, busyLogin);
  setBtn(
    el.refreshAll,
    state.busy.has("refreshAll") || state.busy.has("batch") || busyClaim,
    state.busy.has("refreshAll"),
  );
  setBtn(
    el.claimAllAccounts,
    state.busy.has("batch") || state.busy.has("refreshAll") || busyClaim,
    state.busy.has("batch"),
  );`

if (!src.includes(OLD)) {
  console.error("未匹配到 renderButtons 目标片段")
  process.exit(1)
}
src = src.replace(OLD, NEW)

// 补 setBtn 辅助函数：插在 renderButtons 定义之前
const helperAnchor = `function renderButtons() {`
if (!src.includes(helperAnchor)) {
  console.error("未找到 renderButtons 锚点")
  process.exit(1)
}

const helper = `/**
 * 按钮态设置：元素不在页面上就跳过。
 *
 * 页面删掉某个按钮后，el.xxx 会是 null。直接赋 .disabled 会抛 TypeError，
 * 而那个异常会被最外层 catch 兜成「连不上本机服务」，误导排查方向。
 *
 * @param {HTMLElement|null} node
 * @param {boolean} disabled
 * @param {boolean} [busy]
 */
function setBtn(node, disabled, busy) {
  if (!node) return;
  node.disabled = Boolean(disabled);
  if (typeof busy === "boolean") node.classList.toggle("is-busy", busy);
}

`

src = src.replace(helperAnchor, helper + helperAnchor)

// claimAll 的 .btn-text 也要防 null（万一页面结构变了）
src = src.replace(
  `  if (acc && acc.cachedAt && typeof acc.unclaimed === "number" && acc.unclaimed === 0) {
    el.claimAll.querySelector(".btn-text").textContent = "已全部完成";
  } else if (acc && !acc.cachedAt) {
    // 没读过就别说「一键领取全部」—— 不知道有几个能领。
    el.claimAll.querySelector(".btn-text").textContent = "先读上游进度";
  } else {
    el.claimAll.querySelector(".btn-text").textContent = "一键领取全部未完成";
  }`,
  `  const claimLabel = el.claimAll?.querySelector(".btn-text");
  if (claimLabel) {
    if (acc && acc.cachedAt && typeof acc.unclaimed === "number" && acc.unclaimed === 0) {
      claimLabel.textContent = "已全部完成";
    } else if (acc && !acc.cachedAt) {
      // 没读过就别说「一键领取全部」—— 不知道有几个能领。
      claimLabel.textContent = "先读上游进度";
    } else {
      claimLabel.textContent = "一键领取全部未完成";
    }
  }`,
)

writeFileSync(FILE, src)
console.log("已写入")
console.log("setBtn 定义:", src.includes("function setBtn(node, disabled, busy)"))
console.log("残留直接赋值:", /el\.(refreshOne|firstLoginBtn)\.disabled/.test(src))
console.log("btn-text 防 null:", src.includes("const claimLabel = el.claimAll?.querySelector"))