// summary.mjs 打印当前 lock 的结构化摘要，供 PR 正文使用。
//
// 单独成文件而不是塞进 YAML 的 `node -e '...'`：
// 内联脚本里既有单引号又有反引号，YAML 的缩进还会吃掉转义，
// 一旦出错只会在 CI 里炸，本地看不出来。放这儿能直接 node 跑、能测。

import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const lock = JSON.parse(readFileSync(join(ROOT, "upstream.lock.json"), "utf8"))
const spec = lock.spec

const pad = (s, n) => String(s).padEnd(n)
const num = (s, n) => String(s).padStart(n)

const out = []
out.push(`上游      ${lock.meta.repo}@${lock.meta.branch}/${lock.meta.file}`)
out.push(`指纹      sha256:${lock.meta.sha256.slice(0, 16)}…`)
out.push(`成功码    ${spec.okCode}`)
out.push(`失效码    ${spec.authErrorCodes.join(", ")}`)
out.push(`网关      ${spec.baseUrl}`)
out.push(`前缀      ${spec.pointsPrefix}`)
out.push(`端点      ${spec.firstLoginPath}  |  ${spec.tasksPath}  |  ${spec.completePath}`)
out.push(`积分合计  ${spec.totalPoints}（上游声明 ${spec.declaredTotalPoints}）`)
out.push("")
out.push(`任务 ${spec.taskDefs.length} 项：`)
out.push("  " + pad("key", 18) + num("分", 6) + "  分组 / 标题")
for (const t of spec.taskDefs) {
  out.push("  " + pad(t.key, 18) + num(t.points, 6) + "  " + t.group + " / " + t.title)
}

if (spec.warnings?.length) {
  out.push("")
  out.push("⚠ 上游自身不一致（不拦同步，但结算分母已按较大值取）：")
  for (const w of spec.warnings) out.push("  " + w)
}

console.log(out.join("\n"))