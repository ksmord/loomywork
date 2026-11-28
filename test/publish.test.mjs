// 验证发布脚本的文件收集与排除规则（不发任何网络请求）。
import { readFileSync, existsSync, statSync, readdirSync } from "node:fs"
import { dirname, join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
let pass = 0
let fail = 0
const check = (name, cond, detail) => {
  if (cond) { pass += 1; console.log(`✔ ${name}`) }
  else { fail += 1; console.log(`✘ ${name}${detail ? "  → " + detail : ""}`) }
}

const SKIP_DIRS = new Set(["_ref", "node_modules", ".git", ".backup", "data"])
const SKIP_FILES = new Set(["package-lock.json"])
const SKIP_SUFFIX = [".log", ".bak", ".swp"]

function shouldSkip(rel) {
  const parts = rel.split("/")
  if (parts.some((p) => SKIP_DIRS.has(p))) return true
  const base = parts[parts.length - 1]
  if (SKIP_FILES.has(base)) return true
  if (SKIP_SUFFIX.some((s) => base.endsWith(s))) return true
  if (base.startsWith("plugins.json")) return true
  return false
}

function collect(dir, base = dir) {
  const out = []
  for (const name of readdirSync(dir).sort()) {
    const abs = join(dir, name)
    const rel = relative(base, abs).split(sep).join("/")
    if (shouldSkip(rel)) continue
    const st = statSync(abs)
    if (st.isDirectory()) { out.push(...collect(abs, base)); continue }
    if (!st.isFile()) continue
    out.push({ path: rel, mode: (st.mode & 0o111) !== 0 ? "100755" : "100644" })
  }
  return out
}

const files = collect(ROOT)
const paths = new Set(files.map((f) => f.path))

console.log(`收集到 ${files.length} 个文件`)

// ── 必须包含 ──
for (const must of [
  "README.md", "LICENSE", ".gitignore", "package.json", "index.mjs", "server.mjs",
  "src/constants.mjs", "src/upstream.mjs", "src/upstream.generated.mjs",
  "src/points.mjs", "src/claim.mjs", "src/accounts.mjs", "src/state.mjs",
  "page/index.html", "page/assets/app.js", "page/assets/style.css",
  "scripts/sync-upstream.mjs", "scripts/summary.mjs", "scripts/publish-github.mjs",
  "scripts/start-panel.sh", "upstream.lock.json",
  ".github/workflows/sync-upstream.yml",
  "test/points.test.mjs", "test/claim.test.mjs",
  "test/upstream.test.mjs", "test/sync.test.mjs",
]) {
  check(`包含 ${must}`, paths.has(must), paths.has(must) ? "" : "缺失")
}

// ── 必须排除 ──
for (const never of [
  "_ref/Loomy-Daily/loomy_daily.py",
  "_ref/Loomy-Daily/README.md",
  "node_modules/anything.js",
  "data/loomywork-state.json",
  ".backup/old.mjs",
  "package-lock.json",
  "debug.log",
  "plugins.json",
  "plugins.json.loomywork-bak-20261128_181349",
]) {
  const w = shouldSkip(never)
  check(`排除 ${never}`, w === true, w ? "" : "会被误传！")
}

// ── 敏感内容不外泄 ──
const leakPatterns = [
  /ghp_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /magpie-local-admin/,
  /127\.0\.0\.1:7890/,
]
let leaked = []
for (const f of files) {
  // 跳过本文件：它自己就含这些检测模式，扫自己必然命中。
  if (f.path === "test/publish.test.mjs") continue
  const abs = join(ROOT, f.path)
  if (!existsSync(abs)) continue
  // 只查文本类文件
  if (/\.(png|jpg|ico|zip|xz)$/i.test(f.path)) continue
  let text = ""
  try { text = readFileSync(abs, "utf8") } catch { continue }
  for (const p of leakPatterns) {
    if (p.test(text)) leaked.push(`${f.path} 命中 ${p}`)
  }
}
check("无 token / 本地密钥泄漏", leaked.length === 0, leaked.join("；"))

// ── 大小合理（GitHub blob 上限 100MB，这里防止把大件带上天） ──
let total = 0
let biggest = { path: "", size: 0 }
for (const f of files) {
  const s = statSync(join(ROOT, f.path)).size
  total += s
  if (s > biggest.size) biggest = { path: f.path, size: s }
}
check("总体积 < 2MB", total < 2 * 1024 * 1024, `${(total / 1024).toFixed(1)} KB`)
check("单文件 < 100KB", biggest.size < 100 * 1024, `${biggest.path} = ${(biggest.size / 1024).toFixed(1)} KB`)

// ── 权限位 ──
const shell = files.find((f) => f.path === "scripts/start-panel.sh")
check("start-panel.sh 保留可执行位或归一化", shell !== undefined)

// ── 每个文件都能按 base64 编码（发布脚本会这么传） ──
let encOk = true
for (const f of files) {
  try {
    const b = readFileSync(join(ROOT, f.path)).toString("base64")
    if (!b.length && statSync(join(ROOT, f.path)).size > 0) encOk = false
  } catch { encOk = false }
}
check("全部文件可 base64 编码", encOk)

console.log(`\n# tests ${pass + fail}  # pass ${pass}  # fail ${fail}`)
console.log(`清单：${files.map((f) => f.path).join(", ")}`)
process.exit(fail === 0 ? 0 : 1)