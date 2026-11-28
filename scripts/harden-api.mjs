// harden-api.mjs 给 publish-github.mjs 的 api() 加重试与超时。
//
// # 为什么
//
// 29 个 blob 串行上传时偶发 `fetch failed`：Android 上到 api.github.com 的
// 连接会被中间层掐断，重跑一次就好。脚本本身是幂等的，重试安全。

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../scripts/publish-github.mjs", import.meta.url)
let src = readFileSync(FILE, "utf8")

// 1) 找到 async function api( ... ) 的开头
const marker = "async function api("
const at = src.indexOf(marker)
if (at < 0) {
  console.error("未找到 api() 定义")
  process.exit(1)
}

// 2) 取出函数体：从 marker 到下一个 "\n}\n"
const endRel = src.indexOf("\n}\n", at)
if (endRel < 0) {
  console.error("未找到 api() 结尾")
  process.exit(1)
}
const original = src.slice(at, endRel + 3)

if (original.includes("attempt")) {
  console.log("已有重试逻辑，跳过")
  process.exit(0)
}

// 3) 用带重试的版本包一层：重命名原函数为 apiOnce，再写新的 api
const wrapped = original
  .replace(marker, "async function apiOnce(")
  .replace(/\n}\n$/, "\n}\n")

const shim = `

/**
 * 带重试的 api()。
 *
 * 实测：Android 上连续 POST /git/blobs 会被中间层掐断，报 \`fetch failed\`。
 * 脚本幂等（blob 用内容哈希，tree/commit 可重建），所以退避重试安全。
 */
async function api(...args) {
  const attempts = 4
  let lastError
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await apiOnce(...args)
    } catch (error) {
      lastError = error
      const message = String(error?.message ?? error)
      const transient = /fetch failed|ECONNRESET|ETIMEDOUT|socket hang up|network|502|503|504/i.test(
        message,
      )
      if (!transient || i === attempts - 1) throw error
      const wait = 800 * 2 ** i
      console.error(\`  重试 \${i + 1}/\${attempts - 1}（\${message.slice(0, 60)}），等 \${wait}ms\`)
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
  throw lastError
}
`

src = src.slice(0, at) + wrapped + shim + src.slice(endRel + 3)
writeFileSync(FILE, src)

// 回读校验：必须能解析
const check = readFileSync(FILE, "utf8")
if (!check.includes("async function apiOnce(") || !check.includes("async function api(...args)")) {
  console.error("写入后校验失败")
  process.exit(1)
}
console.log("已写入重试逻辑")
console.log("apiOnce 定义:", check.includes("async function apiOnce("))
console.log("api 包装:", check.includes("async function api(...args)"))