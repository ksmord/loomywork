// render-smoke.mjs 用最小 DOM 桩跑一遍页面脚本的渲染路径。
//
// # 为什么需要这个
//
// 「Cannot set properties of null」这类错只会在真实 DOM 里暴露，node --test
// 里的纯函数测试抓不到。这里不引 jsdom（装不上），而是自己写一个只够用的桩：
// 元素按 id 注册，缺的就返回 null —— 正好复现「页面少了一个按钮」的场景。
//
// 两个用例：
//   A) 全部元素都在      → render() 不报错
//   B) 故意缺 refresh-one / first-login / batch-*  → render() 仍不报错

import { readFileSync } from "node:fs"

const APP = new URL("../page/assets/app.js", import.meta.url)
const source = readFileSync(APP, "utf8")

/** 造一个只够用的元素桩。 */
function makeEl(id) {
  const el = {
    id,
    hidden: false,
    disabled: false,
    textContent: "",
    className: "",
    children: [],
    style: {},
    dataset: {},
    classList: {
      _set: new Set(),
      add(...c) { c.forEach((x) => this._set.add(x)); },
      remove(...c) { c.forEach((x) => this._set.delete(x)); },
      toggle(c, on) { if (on) this._set.add(c); else this._set.delete(c); },
      contains(c) { return this._set.has(c); },
    },
    setAttribute() {},
    getAttribute() { return null; },
    append(...nodes) { this.children.push(...nodes); },
    appendChild(n) { this.children.push(n); return n; },
    querySelector() { return makeEl(`${id}-child`); },
    querySelectorAll() { return []; },
    addEventListener() {},
    removeEventListener() {},
    closest() { return null; },
  }
  return el
}

/** 按 id 清单造 document；ids 里没有的返回 null。 */
function makeDocument(ids) {
  const registry = new Map()
  for (const id of ids) registry.set(id, makeEl(id))

  return {
    registry,
    documentElement: makeEl("html"),
    body: makeEl("body"),
    createElement(tag) { return makeEl(`<${tag}>`); },
    getElementById(id) { return registry.get(id) ?? null; },
    querySelector(sel) {
      if (sel.startsWith("#")) return registry.get(sel.slice(1)) ?? null
      return null
    },
    querySelectorAll() { return []; },
    addEventListener() {},
  }
}

const ALL_IDS = [
  "conn", "subtitle", "account-tabs", "main", "empty", "empty-title", "empty-body",
  "content", "stat-earned", "stat-total", "stat-unclaimed", "stat-daily",
  "stat-cached", "stat-source", "auth-banner", "auth-banner-text",
  "claim-all", "refresh-one", "first-login", "claim-summary", "groups",
  "last-claim", "last-claim-head", "last-claim-list", "foot-uptime", "toast",
  "refresh-all", "batch-bar", "batch-sum", "batch-hint", "claim-all-accounts",
  "batch-result", "batch-result-head", "batch-result-list", "score-body", "score-note", "scoreboard",
]

/** 起一个隔离环境跑 app.js，返回它抛出的错误（没有则 null）。 */
function runIn({ ids, magpie }) {
  const doc = makeDocument(ids)
  const errors = []

  const sandboxGlobals = {
    document: doc,
    window: { addEventListener() {}, location: { href: "http://127.0.0.1:4392/" } },
    location: { href: "http://127.0.0.1:4392/", pathname: "/", search: "" },
    magpie: magpie ?? { ready: Promise.resolve({ dark: true }), read: async () => ({}) },
    console: { log() {}, warn() {}, error: (...a) => errors.push(a.join(" ")) },
    setTimeout, clearTimeout,
    fetch: () => Promise.reject(new Error("no network in smoke test")),
  }

  const names = Object.keys(sandboxGlobals)
  const values = names.map((n) => sandboxGlobals[n])

  // app.js 是普通脚本（非 module），用 Function 在当前作用域外执行
  const fn = new Function(...names, `"use strict";\n${source}\n; return typeof render === "function" ? render : null;`)
  let renderFn = null
  try {
    renderFn = fn(...values)
  } catch (error) {
    errors.push(`load: ${error?.message ?? error}`)
  }

  return { renderFn, errors, doc }
}

let fail = 0
function check(name, ok, detail) {
  if (ok) {
    console.log(`✔ ${name}`)
  } else {
    fail += 1
    console.log(`✘ ${name}${detail ? ` — ${detail}` : ""}`)
  }
}

// ── A) 元素齐全 ──────────────────────────────────────────────
{
  const { renderFn, errors } = runIn({ ids: ALL_IDS })
  check("A 元素齐全时脚本能加载", errors.length === 0, errors[0])
  if (renderFn) {
    let threw = null
    try {
      renderFn()
    } catch (error) {
      threw = error?.message ?? String(error)
    }
    check("A render() 不抛错", threw === null, threw)
    check("A 渲染无 console.error", errors.length === 0, errors[0])
  } else {
    check("A 找到 render 函数", false, "render 未导出到作用域")
  }
}

// ── B) 缺三个已删掉的按钮 ────────────────────────────────────
{
  const missing = ["refresh-one", "first-login"]
  const ids = ALL_IDS.filter((x) => !missing.includes(x))
  const { renderFn, errors } = runIn({ ids })

  if (renderFn) {
    let threw = null
    try {
      renderFn()
    } catch (error) {
      threw = error?.message ?? String(error)
    }
    check("B 缺按钮时 render() 不抛错", threw === null, threw)
  } else {
    check("B 找到 render 函数", false, "render 未导出到作用域")
  }
}

// ── C) 连 batch 区块都缺（最坏情况） ─────────────────────────
{
  const missing = ["refresh-one", "first-login", "batch-sum", "batch-hint", "claim-all-accounts", "batch-result", "batch-result-list"]
  const ids = ALL_IDS.filter((x) => !missing.includes(x))
  const { renderFn } = runIn({ ids })

  if (renderFn) {
    let threw = null
    try {
      renderFn()
    } catch (error) {
      threw = error?.message ?? String(error)
    }
    check("C 缺整个批量区块也不抛错", threw === null, threw)
  } else {
    check("C 找到 render 函数", false, "render 未导出到作用域")
  }
}

console.log(fail === 0 ? "\n全部通过" : `\n失败 ${fail} 项`)
process.exit(fail === 0 ? 0 : 1)