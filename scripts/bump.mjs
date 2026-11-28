// bump.mjs 升版本号，并让 publish 脚本里的 tag 跟着走。
//
// # 为什么 tag 要动态
//
// `scripts/publish-github.mjs --tag v0.0.1` 写死在 package.json 里的话，
// 每次发版都要手改一处字符串，忘一次就覆盖旧 tag。

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../package.json", import.meta.url)
const next = process.argv[2]
if (!next || !/^\d+\.\d+\.\d+$/.test(next)) {
  console.error("用法: node scripts/bump.mjs 0.0.3")
  process.exit(1)
}

let raw = readFileSync(FILE, "utf8")
const pkg = JSON.parse(raw)
const prev = pkg.version

pkg.version = next
pkg.scripts.publish = `node scripts/publish-github.mjs --tag v${next}`

writeFileSync(FILE, JSON.stringify(pkg, null, 2) + "\n")

// 回读校验：JSON 必须能被解析
const check = JSON.parse(readFileSync(FILE, "utf8"))
if (check.version !== next) {
  console.error("回读失败")
  process.exit(1)
}
console.log(`version ${prev} -> ${check.version}`)
console.log(`publish: ${check.scripts.publish}`)