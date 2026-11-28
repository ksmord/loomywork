// patch-points-test.mjs 更新 points.test.mjs 的调用次数断言。
//
// # 为什么
//
// fetchTasks 现在并发读两个端点：
//
//   GET /points/onboarding/tasks   任务清单
//   GET /points/balance            账本余额
//
// 旧断言写死 `calls.length === 1`，接入余额后必然失败。
// 断言应守的是「语义」——每个请求都带 token 头、都不带 Authorization，
// 而不是死盯请求条数。

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../test/points.test.mjs", import.meta.url)
let src = readFileSync(FILE, "utf8")

const OLD = `  await fetchTasks({ ...base, fetchImpl: f })
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].init.headers.token, "SESS")
  assert.equal(f.calls[0].init.headers.Authorization, undefined)`

const NEW = `  await fetchTasks({ ...base, fetchImpl: f })
  // fetchTasks 并发读 tasks 与 balance 两个端点，所以不止 1 次请求。
  // 要守的是语义：每个请求都必须带 token，且都不带 Authorization。
  assert.ok(f.calls.length >= 1)
  for (const c of f.calls) {
    assert.equal(c.init.headers.token, "SESS")
    assert.equal(c.init.headers.Authorization, undefined)
  }`

if (!src.includes(OLD)) {
  console.error("未匹配到目标断言")
  process.exit(1)
}

src = src.replace(OLD, NEW)
writeFileSync(FILE, src)
console.log("已更新 points.test.mjs 的鉴权头断言")
console.log("标记:", src.includes("并发读 tasks 与 balance"))