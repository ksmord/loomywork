// scripts/publish-github.mjs 用 GitHub REST API 把本仓库内容整个推上去。
//
// # 为什么不用 git CLI
//
// 目标环境是 Android + Termux。git 可能没装、可能没配 user、也可能被
// magpie 的 namespace 挡住。Git Data API 只需要一次 HTTPS 请求族，
// 用 node 就能跑，不需要本地工作区是 git 仓库。
//
// # 用法
//
//   GITHUB_TOKEN=ghp_xxx GITHUB_USER=someone \
//     node scripts/publish-github.mjs [--repo loomywork] [--tag v0.0.1]
//
// 也可以把 token 写在环境变量 GITHUB_TOKEN，或作为 --token 传入
// （后者会被 ps 看到，仅在本机调试用）。
//
// # 它做什么
//
//   1. GET  /user                    确认 token 有效，取到 login
//   2. GET  /repos/:o/:r            仓库在不在
//   3. POST /user/repos             不在就建（public，MIT，带描述）
//   4. 逐文件 POST /git/blobs       base64 内容
//   5. POST /git/trees              建 tree（带着刚建的 blob sha）
//   6. POST /git/commits            建 commit
//   7. PATCH /git/refs/heads/main   移动分支（不存在就 POST /git/refs）
//   8. POST /git/refs/tags/v0.0.1  打 tag（annotated）
//
// # 幂等性
//
// 重复跑不会炸：仓库已存在就跳过建仓、分支已存在就 PATCH 而不是 POST、
// tag 已存在就跳过。所以「改完再推一次」是安全操作。

import { readFileSync, existsSync, statSync, readdirSync } from "node:fs"
import { dirname, join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const API = "https://api.github.com"

/** 解析参数。 */
function parseArgs(argv) {
  const out = { repo: "loomywork", tag: "v0.0.1", branch: "main", token: "", user: "" }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    const next = () => argv[++i] ?? ""
    if (a === "--repo") out.repo = next()
    else if (a === "--tag") out.tag = next()
    else if (a === "--branch") out.branch = next()
    else if (a === "--token") out.token = next()
    else if (a === "--user") out.user = next()
  }
  out.token = out.token || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || ""
  out.user = out.user || process.env.GITHUB_USER || ""
  return out
}

/** 不该上传的东西。和 .gitignore 保持一致，但这里再挡一次 —— 上传不可撤销。 */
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

/** 递归收集要上传的文件，返回 [{path, contentBase64, mode}]。 */
function collectFiles(dir, base = dir) {
  const out = []
  for (const name of readdirSync(dir).sort()) {
    const abs = join(dir, name)
    const rel = relative(base, abs).split(sep).join("/")
    if (shouldSkip(rel)) continue
    const st = statSync(abs)
    if (st.isDirectory()) {
      out.push(...collectFiles(abs, base))
      continue
    }
    if (!st.isFile()) continue
    // 可执行位：只有 start-panel.sh 需要
    const mode = (st.mode & 0o111) !== 0 ? "100755" : "100644"
    out.push({ path: rel, contentBase64: readFileSync(abs).toString("base64"), mode })
  }
  return out
}

/** 带 token 的请求。非 2xx 把响应体一起抛出来 —— GitHub 的错误原因都写在里面。 */
async function apiOnce(token, method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "loomywork-publish",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = { raw: text }
  }
  if (!res.ok) {
    const msg = data?.message ? `${res.status} ${data.message}` : `${res.status} ${text.slice(0, 300)}`
    const err = new Error(`${method} ${path} → ${msg}`)
    err.status = res.status
    throw err
  }
  return data
}


/**
 * 带重试的 api()。
 *
 * 实测：Android 上连续 POST /git/blobs 会被中间层掐断，报 `fetch failed`。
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
      console.error(`  重试 ${i + 1}/${attempts - 1}（${message.slice(0, 60)}），等 ${wait}ms`)
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
  throw lastError
}

/** 仓库里有没有任何 commit。空仓库只能走 Contents API 初始化。 */
async function hasAnyCommit(token, owner, repo) {
  try {
    const commits = await api(token, "GET", `/repos/${owner}/${repo}/commits?per_page=1`)
    return Array.isArray(commits) && commits.length > 0
  } catch {
    return false
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.token) {
    console.error(
      [
        "缺少 GitHub token。",
        "",
        "token 不在任何文件里 —— 它是 Operit 的包环境变量。取法只有一条：",
        "",
        "  operit_editor:read_environment_variable  { key: \"GITHUB_TOKEN\" }",
        "",
        "拿到值之后：",
        "  GITHUB_TOKEN=<值> GITHUB_USER=ksmord node scripts/publish-github.mjs",
        "",
        "⚠ 不要再去找这些地方，实测全都没有：",
        "  ~/.config/gh、~/.netrc、~/.git-credentials、~/.gitconfig",
        "  magpie 的 plugin-auth.json / mcp-hub-servers.json / gateway.json",
        "  Operit datastore 的 *.preferences_pb",
        "",
        "⚠ 也别把 github_pat_idempotencyrec... 当成 token ——",
        "  那是 GitHub 的幂等键字段名，48 字符，拿去请求永远 401。",
        "",
        "token 权限（fine-grained）：",
        "  Repository permissions → Contents: Read and write",
        "  （建仓库还需要 Administration: Read and write，或改用 classic token 的 repo 权限）",
      ].join("\n"),
    )
    process.exit(1)
  }

  const files = collectFiles(ROOT)
  if (!files.length) {
    console.error("没有可上传的文件，检查是否在仓库根目录运行")
    process.exit(1)
  }
  console.log(`待上传 ${files.length} 个文件`)

  // 1) 确认 token，取 login
  const me = await api(args.token, "GET", "/user")
  const owner = args.user || me.login
  console.log(`token 有效：${owner}`)

  // 2) 仓库在不在
  let repoExists = true
  try {
    await api(args.token, "GET", `/repos/${owner}/${args.repo}`)
    console.log(`仓库已存在：${owner}/${args.repo}`)
  } catch (e) {
    if (e.status !== 404) throw e
    repoExists = false
  }

  // 3) 不在就建
  if (!repoExists) {
    const created = await api(args.token, "POST", "/user/repos", {
      name: args.repo,
      description:
        "magpie 侧边页插件：Loomy 每日首登积分 + 8 项新手任务一键领取。" +
        "上游来自 L0NE-6/Loomy-Daily，协议常量由脚本自动解析同步。",
      homepage: `https://github.com/${owner}/${args.repo}`,
      private: false,
      has_issues: true,
      has_wiki: false,
      has_projects: false,
      license_template: "mit",
      auto_init: false,
    })
    console.log(`已建仓库：${created.full_name}`)
  }

  // ⚠ 空仓库不能直接建 blob。
  //
  // 实测：`POST /git/blobs` 对刚建的空仓库返回
  //   409 Git Repository is empty.
  // GitHub 要求仓库至少有一条 commit，Git Data API 才可用。
  //
  // 解法：先用 Contents API 塞一个占位文件（它会自动建初始 commit），
  // 后面正常流程会把整棵 tree 覆盖上去，占位文件不会留在最终提交里。
  if (!repoExists || !(await hasAnyCommit(args.token, owner, args.repo))) {
    try {
      await api(args.token, "PUT", `/repos/${owner}/${args.repo}/contents/.gitkeep`, {
        message: "chore: initialize repository",
        content: Buffer.from("").toString("base64"),
      })
      console.log("空仓库已初始化（写入 .gitkeep 占位）")
    } catch (e) {
      // 已存在同名文件（422）说明并发初始化过，忽略
      if (e.status !== 422) throw e
    }
  }

  // 4) 逐个建 blob
  /** @type {Map<string, string>} */
  const blobs = new Map()
  for (const f of files) {
    const b = await api(args.token, "POST", `/repos/${owner}/${args.repo}/git/blobs`, {
      content: f.contentBase64,
      encoding: "base64",
    })
    blobs.set(f.path, b.sha)
  }
  console.log(`已建 ${blobs.size} 个 blob`)

  // 5) 建 tree
  const tree = files.map((f) => ({
    path: f.path,
    mode: f.mode,
    type: "blob",
    sha: blobs.get(f.path),
  }))
  const treeRes = await api(args.token, "POST", `/repos/${owner}/${args.repo}/git/trees`, { tree })

  // 6) 父 commit（仓库已存在时分支可能已有历史）
  let parentSha = null
  try {
    const ref = await api(args.token, "GET", `/repos/${owner}/${args.repo}/git/ref/heads/${args.branch}`)
    parentSha = ref.object.sha
  } catch (e) {
    if (e.status !== 404) throw e
  }

  // 7) 建 commit
  const commit = await api(args.token, "POST", `/repos/${owner}/${args.repo}/git/commits`, {
    message: `chore: release ${args.tag}\n\n上游 L0NE-6/Loomy-Daily；协议常量由 scripts/sync-upstream.mjs 生成。`,
    tree: treeRes.sha,
    parents: parentSha ? [parentSha] : [],
  })
  console.log(`已建 commit ${commit.sha.slice(0, 8)}`)

  // 8) 移动分支（不存在就新建）
  if (parentSha) {
    await api(args.token, "PATCH", `/repos/${owner}/${args.repo}/git/refs/heads/${args.branch}`, {
      sha: commit.sha,
      force: true,
    })
    console.log(`已更新分支 ${args.branch}`)
  } else {
    try {
      await api(args.token, "POST", `/repos/${owner}/${args.repo}/git/refs`, {
        ref: `refs/heads/${args.branch}`,
        sha: commit.sha,
      })
      console.log(`已创建分支 ${args.branch}`)
    } catch (e) {
      // 422 = 引用已存在（并发或刚被建过），改成 PATCH
      if (e.status !== 422) throw e
      await api(args.token, "PATCH", `/repos/${owner}/${args.repo}/git/refs/heads/${args.branch}`, {
        sha: commit.sha,
        force: true,
      })
      console.log(`分支已存在，已强制指向新 commit`)
    }
  }

  // 9) 打 tag（annotated：带 message，才能出现在 Releases 下拉里）
  let tagExists = false
  try {
    await api(args.token, "GET", `/repos/${owner}/${args.repo}/git/ref/tags/${args.tag}`)
    tagExists = true
  } catch (e) {
    if (e.status !== 404) throw e
  }
  if (tagExists) {
    console.log(`tag ${args.tag} 已存在，跳过`)
  } else {
    const tagObj = await api(args.token, "POST", `/repos/${owner}/${args.repo}/git/tags`, {
      tag: args.tag,
      message: `${args.tag} — 首个版本\n\n上游 L0NE-6/Loomy-Daily`,
      object: commit.sha,
      type: "commit",
    })
    await api(args.token, "POST", `/repos/${owner}/${args.repo}/git/refs`, {
      ref: `refs/tags/${args.tag}`,
      sha: tagObj.sha,
    })
    console.log(`已打 tag ${args.tag}`)
  }

  console.log("")
  console.log(`完成：https://github.com/${owner}/${args.repo}`)
}

main().catch((error) => {
  console.error(String(error?.message ?? error))
  process.exit(1)
})