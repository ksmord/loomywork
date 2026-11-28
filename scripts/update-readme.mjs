// update-readme.mjs 同步 README 到当前实现。
//
// # 为什么必须改
//
// README 是 magpie 插件详情页显示的内容（官方原文：「插件在 magpie 里的
// 详情页显示它在 npm 上的 README」）。写错等于给用户错误说明书。
//
// 三处已过时：
//
//   ① 「按钮只有四个」—— 现在是两个全局按钮
//   ② 界面描述还在讲「已得积分 / 总分」—— 现在主值是账本余额
//   ③ 接口表缺 /api/claim-all 与 /api/refresh-all

import { readFileSync, writeFileSync } from "node:fs"

const FILE = new URL("../README.md", import.meta.url)
let src = readFileSync(FILE, "utf8")

let changed = 0

// ── 1) 它做什么：补余额读取 ──────────────────────────────────
const OLD_DO = `| 回读确认 | 再 \`GET /onboarding/tasks\` | 拿 after 快照与 before 比对 |`

const NEW_DO = `| 回读确认 | 再 \`GET /onboarding/tasks\` | 拿 after 快照与 before 比对 |
| 读账本余额 | \`GET /points/balance\` | 与 magpie 供应商面板同口径：\`balance\` 永久 + \`dailyBalance\` 今日 |

**余额与任务分是两个不同的数**，不要混看：

| 名字 | 字段 | 含义 | 典型值 |
|---|---|---|---|
| 余额 | \`balance.total\` | 账本余额 = 永久 + 今日，供应商面板显示的就是它 | 20000 |
| 永久 | \`balance.permanent\` | 已到账的永久积分 | 15000 |
| 今日 | \`balance.daily\` | 今日赠送额度 | 5000 |
| 任务分 | \`earned\` / \`total\` | 8 项新手任务的分值合计，上限 10000 | 10000 |`

if (src.includes(OLD_DO) && !src.includes("读账本余额")) {
  src = src.replace(OLD_DO, NEW_DO)
  changed += 1
}

// ── 2) 界面：改成当前形态 ────────────────────────────────────
const OLD_UI = `### 界面

单列布局，按 magpie 侧边栏宽度（320~420px）设计。顶部两个账号 tab 切换，
每个账号显示：已得积分 / 总分 / 未领项数 / 每日赠送余额 / 缓存时间。
8 项任务按三个板块分组（初识 Loomy / 打造你的专属 Loomy / 遇见你的 AI 搭子），
每项显示标题、分值、完成状态。

按钮只有四个：\`全部刷新\`、\`读上游进度\`、\`刷新每日积分\`、\`一键领取\`。
**打开面板只发一个请求**（读本机缓存），任何打上游的动作都要点一下 ——
这是配额纪律，不是性能优化。`

const NEW_UI = `### 界面

单列布局，按 magpie 侧边栏宽度（320~420px）设计。

\`\`\`
顶栏      插件名 + 连接状态
账号条    横向滚动，每格带状态徽标（已领完 / 待领 N / 未读 / 失效）
按钮条    ┌──────────┬──────────┐
          │ 全部刷新  │ 全部领取  │   等宽并排，两个都是主色
          └──────────┴──────────┘
摘要行    余额 / 待领 / 今日 / 上次读取   一行四格
任务清单  8 项任务按三个板块分组，每项显示标题、分值、完成状态
账号积分  每个账号一行：账号 / 积分 / 待领 / 状态；点任意行切到该账号
\`\`\`

两个按钮的语义**不同**，不是重复：

| 按钮 | 已领完的号 | 有未完成项的号 | 判据 |
|---|---|---|---|
| 全部刷新 | **也读** | 也读 | 纯读操作；用户要确认「今天到底领完没有」 |
| 全部领取 | **跳过**（0 次请求） | 领取 | 写操作；不重复上报 |

两者都**串行**执行：同一网关对同 IP 有频控，5 个号并发上报 40 个请求会触发 429。
某个号失败不中断整批，每号独立出结论。

积分表下方只在**有信息量时**才补一行提示（\`✓ 领到了 N 项\` / \`• 待领 N 项\` /
\`× 登录失效\`）。「已领完」不重复显示 —— 状态列已经写着。

**打开面板只发一个请求**（读本机缓存），任何打上游的动作都要点一下 ——
这是配额纪律，不是性能优化。`

if (src.includes(OLD_UI)) {
  src = src.replace(OLD_UI, NEW_UI)
  changed += 1
}

// ── 3) 接口表：补两个新路由 ─────────────────────────────────
const OLD_API = `| POST/GET | \`/api/claim\` | 领取 \`{uid, keys?}\`，不传 keys = 全部未完成 |
| POST/GET | \`/api/first-login\` | 刷新每日赠送积分 |`

const NEW_API = `| POST/GET | \`/api/claim\` | 领取 \`{uid, keys?}\`，不传 keys = 全部未完成 |
| POST/GET | \`/api/first-login\` | 刷新每日赠送积分 |
| POST/GET | \`/api/claim-all\` | **全部账号**领取：已领完的跳过，单号失败不中断 |
| POST/GET | \`/api/refresh-all\` | **全部账号**读上游：每个号都读，含已领完的 |

\`/api/claim-all\` 与 \`/api/refresh-all\` 都会在有账号正在处理时直接回
\`{ok:false, error:"有账号正在处理…"}\`，不排队 —— 排队会让界面等两级超时。`

if (src.includes(OLD_API) && !src.includes("/api/claim-all")) {
  src = src.replace(OLD_API, NEW_API)
  changed += 1
}

writeFileSync(FILE, src)
console.log(`已更新 README，改动 ${changed} 处`)
console.log("余额表:", src.includes("balance.permanent"))
console.log("新界面:", src.includes("两个按钮的语义"))
console.log("新接口:", src.includes("/api/claim-all"))
console.log("旧文案残留:", src.includes("按钮只有四个"))