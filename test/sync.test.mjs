// test/sync.test.mjs 同步脚本的**退出码契约**。
//
// # 为什么退出码要单独测
//
// .github/workflows/sync-upstream.yml 直接依赖这三个码：
//   0 → 什么都不做
//   3 → 重生成 + 跑测试 + 提 PR
//   2 → 报错「上游重构了」，不提 PR
//
// 这三个码是 CI 的控制流。写错一个，后果是沉默的：
//   · 永远 0      → 上游改了也不提 PR，我们停在旧协议上
//   · 永远 3      → 每 6 小时提一个空 PR，噪声淹没真改动
//   · 形状不符给 3 → 自动提一版「常量没变」的 PR，看起来像修好了
//
// 所以这里不看 stdout 的文字，只断言退出码。

import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync, readFileSync, existsSync, cpSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const SCRIPT = join(ROOT, "scripts", "sync-upstream.mjs")
const REAL_UPSTREAM = join(ROOT, "_ref", "Loomy-Daily", "loomy_daily.py")

/**
 * 在临时目录里造一个最小工作区跑脚本。
 *
 * 必须隔离：脚本会写 src/upstream.generated.mjs 和 upstream.lock.json，
 * 直接在仓库里跑测试会污染真实文件，让 --check 的判据失真。
 */
function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), "loomywork-sync-"))
  cpSync(join(ROOT, "scripts"), join(dir, "scripts"), { recursive: true })
  cpSync(join(ROOT, "src"), join(dir, "src"), { recursive: true })
  return dir
}

function run(dir, args) {
  const r = spawnSync(process.execPath, [join(dir, "scripts", "sync-upstream.mjs"), ...args], {
    cwd: dir,
    encoding: "utf8",
  })
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` }
}

function upstreamText() {
  return readFileSync(REAL_UPSTREAM, "utf8")
}

test("首次运行：无 lock 时 --check 返回 3（有变化）", () => {
  const dir = sandbox()
  try {
    rmSync(join(dir, "upstream.lock.json"), { force: true })
    const r = run(dir, ["--check", "--file", REAL_UPSTREAM])
    assert.equal(r.code, 3, r.out)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("生成后立刻 --check：返回 0（无变化）", () => {
  const dir = sandbox()
  try {
    const gen = run(dir, ["--file", REAL_UPSTREAM])
    assert.equal(gen.code, 0, gen.out)
    assert.ok(existsSync(join(dir, "src", "upstream.generated.mjs")), "应生成 generated")
    assert.ok(existsSync(join(dir, "upstream.lock.json")), "应生成 lock")

    const chk = run(dir, ["--check", "--file", REAL_UPSTREAM])
    assert.equal(chk.code, 0, chk.out)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("上游改了成功码：--check 返回 3", () => {
  const dir = sandbox()
  try {
    run(dir, ["--file", REAL_UPSTREAM])
    const mutated = join(dir, "up.py")
    writeFileSync(mutated, upstreamText().replace('SUCCESS_CODE = "000000"', 'SUCCESS_CODE = "000001"'))
    const r = run(dir, ["--check", "--file", mutated])
    assert.equal(r.code, 3, r.out)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("上游改了端点前缀：--check 返回 3", () => {
  const dir = sandbox()
  try {
    run(dir, ["--file", REAL_UPSTREAM])
    const mutated = join(dir, "up.py")
    writeFileSync(
      mutated,
      upstreamText()
        .replace('"/api/v1/points/first-login"', '"/api/v3/points/first-login"')
        .replace('"/api/v1/onboarding/tasks"', '"/api/v3/onboarding/tasks"')
        .replace('"/api/v1/onboarding/tasks/complete"', '"/api/v3/onboarding/tasks/complete"'),
    )
    const r = run(dir, ["--check", "--file", mutated])
    assert.equal(r.code, 3, r.out)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("上游加一项任务：--check 返回 3", () => {
  const dir = sandbox()
  try {
    run(dir, ["--file", REAL_UPSTREAM])
    const mutated = join(dir, "up.py")
    writeFileSync(
      mutated,
      upstreamText().replace(
        '    ("遇见你的 AI 搭子", "share_soul", "把搭子分享给朋友", 2000),\n]',
        '    ("遇见你的 AI 搭子", "share_soul", "把搭子分享给朋友", 2000),\n    ("新板块", "new_task", "新任务", 3000),\n]',
      ),
    )
    const r = run(dir, ["--check", "--file", mutated])
    assert.equal(r.code, 3, r.out)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("上游重构到认不出：--check 返回 2（不是 3）", () => {
  const dir = sandbox()
  try {
    run(dir, ["--file", REAL_UPSTREAM])
    const broken = join(dir, "up.py")
    writeFileSync(broken, 'import os\nBASE = os.environ["LOOMY_BASE"]\n')
    const r = run(dir, ["--check", "--file", broken])
    assert.equal(r.code, 2, r.out)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("上游文件不存在：返回 1（不是 2、不是 3）", () => {
  const dir = sandbox()
  try {
    const r = run(dir, ["--check", "--file", join(dir, "nope.py")])
    assert.equal(r.code, 1, r.out)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("只改注释不触发重生成（返回 0）", () => {
  const dir = sandbox()
  try {
    run(dir, ["--file", REAL_UPSTREAM])
    const commented = join(dir, "up.py")
    writeFileSync(commented, upstreamText() + "\n# 上游今天只是加了一句注释\n")
    const r = run(dir, ["--check", "--file", commented])
    // 注释改了但协议没改：sha256 变了，协议内容没变。
    // 这里允许返回 3（保守）或 0（更精确），但绝不能是 2。
    assert.notEqual(r.code, 2, r.out)
    assert.ok([0, 3].includes(r.code), `退出码应在 {0,3}，实际 ${r.code}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("生成的 lock 满足 summary.mjs 的字段契约", () => {
  const dir = sandbox()
  try {
    run(dir, ["--file", REAL_UPSTREAM])
    const lock = JSON.parse(readFileSync(join(dir, "upstream.lock.json"), "utf8"))

    for (const k of ["repo", "branch", "file", "sha256"]) {
      assert.ok(lock.meta?.[k], `meta.${k} 缺失`)
    }
    for (const k of [
      "baseUrl", "pointsPrefix", "firstLoginPath", "tasksPath", "completePath",
      "okCode", "authErrorCodes", "totalPoints", "declaredTotalPoints", "taskDefs",
    ]) {
      assert.ok(lock.spec?.[k] !== undefined, `spec.${k} 缺失`)
    }
    assert.equal(lock.spec.taskDefs.length, 8)
    assert.equal(lock.spec.totalPoints, 10000)

    const s = spawnSync(process.execPath, [join(dir, "scripts", "summary.mjs")], {
      cwd: dir,
      encoding: "utf8",
    })
    assert.equal(s.status, 0, `${s.stdout ?? ""}${s.stderr ?? ""}`)
    assert.match(s.stdout, /L0NE-6\/Loomy-Daily/, "摘要应含上游仓库名")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("--file 位置参数与 --file 关键字两种写法等价", () => {
  const dir = sandbox()
  try {
    const a = run(dir, [REAL_UPSTREAM])
    assert.equal(a.code, 0, a.out)
    const digest1 = readFileSync(join(dir, "src", "upstream.generated.mjs"), "utf8")

    const dir2 = sandbox()
    try {
      const b = run(dir2, ["--file", REAL_UPSTREAM])
      assert.equal(b.code, 0, b.out)
      const digest2 = readFileSync(join(dir2, "src", "upstream.generated.mjs"), "utf8")
      // 只比协议行，fetchedAt 每次都不同
      const strip = (t) => t.split("\n").filter((l) => !l.includes("fetchedAt")).join("\n")
      assert.equal(strip(digest1), strip(digest2))
    } finally {
      rmSync(dir2, { recursive: true, force: true })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})