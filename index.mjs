// index.mjs 插件入口 —— 只做「组装」。
//
// # magpie 怎么认这个插件
//
// 入口模块**每一个具名导出**都会被当成一个独立插件调用。
// 所以这里只保留：
//
//	LoomyWorkPage  页面服务的宿主侧（listen 侧边页端口）—— 唯一的插件函数
//	_internal      非函数，测试与自查用；不会被当成插件调用
//	default        与 LoomyWorkPage 同一个函数
//
// # ⚠ 三条被踩过的坑（来自 magpie-loomy 的 AGENTS.md，此处照抄）
//
//	① 服务**不是**叫 `server` 的钩子。把 `async server()` 塞进插件返回的
//	   钩子对象里，magpie 永远不会调用它 —— 它只读 config/auth/provider/
//	   chat.headers 这几个钩子名。服务必须是**模块级的具名导出**。
//
//	② 端口来自 `options.port`，由 magpie 的 hostOptions 在**加载插件时**注入。
//	   命令行场景下它会自己挑一个空闲端口 —— 所以「同一个插件在不同进程里
//	   端口不同」是设计如此，不是 bug。
//
//	③ 兜底是环境变量 PAGESVC_PORT。
//
// # 刻意不实现的东西
//
//	auth / provider  这个插件**不接管模型请求**。模型是 magpie-loomy 的事；
//	                 本插件只碰积分网关。硬塞一个 provider 会让两个插件
//	                 争同一批账号。
//	auth.refresh     上游没有 refresh token（session 不过期）。
//	auth.checkin     上游没有签到端点 —— 「每日赠送」靠每日首登触发，
//	                 那是一个 POST，不是 GET 钩子，不能塞进 checkin。
//	通知 / 推送       Loomy-Daily 的 PushPlus / Bark / 企微 / 钉钉全部去掉：
//	                 侧边页本身就是通知面，再往外推等于重复。

import { startServer } from "./server.mjs"
import { DEFAULT_PORT, DEFAULT_BASE_URL } from "./src/constants.mjs"

/**
 * 侧边页服务。
 *
 * # ⚠ 必须在 magpie 的加载超时（20 秒）之前返回
 *
 * 实测报错（很确定）：
 *   plugin /data/data/com.termux/files/home/.loomywork didn't load:
 *   the plugin's load didn't finish in 20s
 *
 * magpie 会 `await` 插件函数。如果这里等到 listen 完成才 resolve，
 * 加载就会被判超时，整个插件作废 —— 页面还能显示（静态文件照读），
 * 但服务没起来，于是页面里每个 fetch 都是 `Failed to fetch`。
 * 这个组合特别容易误诊成「跨域问题」。
 *
 * 所以：**立刻返回**，listen 放到后台跑。
 *
 * @param {object} [options]
 * @param {number} [options.port]
 * @param {string} [options.configDir]
 * @param {string} [options.baseUrl]
 * @returns {Promise<{port: number, url: string, ready: Promise<any>}>}
 */
export async function LoomyWorkPage(options = {}) {
  const port = Number(options?.port ?? process.env.PAGESVC_PORT ?? DEFAULT_PORT) || DEFAULT_PORT

  // 不 await：让 magpie 的加载立刻完成。
  const ready = startServer({
    port,
    configDir: options?.configDir,
    baseUrl: options?.baseUrl || DEFAULT_BASE_URL,
    retry: true,
  }).catch((error) => {
    // 起不来也不能让 magpie 的加载失败 —— 界面会显示「连不上本机服务」，
    // 那是可读的、可修的；插件加载失败则是整块消失。
    console.error("[loomywork] 侧边页服务启动失败:", error?.message ?? error)
    return null
  })

  return { port, url: `http://127.0.0.1:${port}/`, ready }
}

/** 测试与自查用的内部对象。挂在这里，就不会被 magpie 当成插件函数调用。 */
export const _internal = Object.freeze({
  meta: Object.freeze({
    provider: "loomy",
    kind: "page",
    title: "Loomy 任务",
  }),
})

export default LoomyWorkPage