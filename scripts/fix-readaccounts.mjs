// fix-readaccounts.mjs 修正 readAccounts 的调用形态。
//
// # 错在哪
//
// readAccounts(configDir) 收的是字符串；我在 /api/claim-all 里写成了
// readAccounts({ configDir })，于是 fs 收到的 paths[0] 是对象：
//   The "paths[0]" property must be of type string, got object

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../server.mjs", import.meta.url)
let src = readFileSync(FILE, "utf8")

const BAD = "readAccounts({ configDir })"
const GOOD = "readAccounts(configDir)"

const before = src.split(BAD).length - 1
src = src.split(BAD).join(GOOD)
const after = src.split(BAD).length - 1

writeFileSync(FILE, src)
console.log(`修正 ${before} 处，剩余 ${after} 处`)
console.log("GOOD 出现次数:", src.split(GOOD).length - 1)