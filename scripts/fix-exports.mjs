// fix-exports.mjs 一次性修正：把顶层具名导出收进 _internal。
//
// # 为什么
//
// magpie 的入口约定：模块导出 `default { id, server }` 才当 OpenCode v1 插件；
// 否则「导出的每个函数都会被当作插件调用」。我们只需要一个插件函数，
// 其余辅助对象挂在 _internal 上（社区插件的通行做法），避免被逐个调用。

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../index.mjs", import.meta.url)
let src = readFileSync(FILE, "utf8")

const BEFORE = `/** 让 magpie 的插件列表里能看出这是挂在 loomy 名下的一块。 */
export const LoomyWorkMeta = Object.freeze({
  provider: "loomy",
  kind: "page",
  title: "Loomy 任务",
})

export default LoomyWorkPage`

const AFTER = `/** 测试与自查用的内部对象。挂在这里，就不会被 magpie 当成插件函数调用。 */
export const _internal = Object.freeze({
  meta: Object.freeze({
    provider: "loomy",
    kind: "page",
    title: "Loomy 任务",
  }),
})

export default LoomyWorkPage`

if (!src.includes(BEFORE)) {
  console.error("未匹配到待改块，未写入")
  process.exit(1)
}

src = src.replace(BEFORE, AFTER)

// 顶部注释同步：不再有两个具名导出
src = src.replace(
  `// 入口模块**每一个具名导出**都会被当成一个独立插件调用。
// 所以这里只导出两个：
//
//	LoomyWorkPage  页面服务的宿主侧（listen 侧边页端口）
//	LoomyWorkMeta  只声明提供者归属，让 magpie 把它挂到 loomy 这一栏下`,
  `// 入口模块**每一个具名导出**都会被当成一个独立插件调用。
// 所以这里只保留：
//
//	LoomyWorkPage  页面服务的宿主侧（listen 侧边页端口）—— 唯一的插件函数
//	_internal      非函数，测试与自查用；不会被当成插件调用
//	default        与 LoomyWorkPage 同一个函数`,
)

writeFileSync(FILE, src)
console.log("已写入 index.mjs")
console.log("导出列表：")
for (const line of src.split("\n")) {
  if (/^export /.test(line)) console.log("  " + line.slice(0, 60))
}
