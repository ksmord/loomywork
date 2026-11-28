// state.mjs 本机状态缓存。
//
// # 存什么
//
//	accounts[uid].tasks     最近一次**成功回读**的任务快照
//	accounts[uid].lastClaim 最近一次领取的逐项结论
//
// # 为什么必须落盘
//
// 侧边页打开时要立刻有东西可看。上游是短 JSON 接口，但「打开面板就打 4 个
// 上游请求」是不可接受的 —— magpie 的 loomy 插件为此专门定了「打开面板零
// 上游请求」这条规则。这里照抄：GET 只读这个文件，刷新靠用户点。
//
// # 为什么按 uid 分桶
//
// 两个账号的任务进度完全不同。合在一起写会让 A 的进度覆盖 B。

import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { STATE_FILE } from "./constants.mjs"

/**
 * @typedef {object} AccountState
 * @property {number} at                快照时间戳
 * @property {any} tasks                任务快照（fetchTasks 的结果）
 * @property {any|null} lastClaim       最近一次领取结论
 */

/**
 * @typedef {object} StateStore
 * @property {string} file
 * @property {() => Record<string, AccountState>} read
 * @property {(uid: string, patch: Partial<AccountState>) => void} write
 * @property {(uid: string) => AccountState|null} get
 */

/**
 * @param {string} configDir
 * @returns {StateStore}
 */
export function createStateStore(configDir) {
  const file = configDir ? join(configDir, STATE_FILE) : ""

  /** @returns {Record<string, AccountState>} */
  function read() {
    if (!file || !existsSync(file)) return {}
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"))
      return parsed && typeof parsed === "object" ? parsed : {}
    } catch {
      // 坏文件按空处理。它只是缓存，丢了最多多打一次上游。
      return {}
    }
  }

  /**
   * 写盘走「临时文件 + rename」：进程被 kill 时不会留下半个 JSON。
   * 侧边页读到半个 JSON 也只是回退到空缓存，但没必要的抖动就不要制造。
   */
  function persist(all) {
    if (!file) return
    try {
      mkdirSync(dirname(file), { recursive: true })
      const tmp = `${file}.tmp`
      writeFileSync(tmp, JSON.stringify(all, null, 2), "utf8")
      renameSync(tmp, file)
    } catch {
      // 写失败不抛：缓存不可写不该让领取结果丢失在界面上。
    }
  }

  return {
    file,
    read,
    get(uid) {
      const all = read()
      return all[uid] ?? null
    },
    write(uid, patch) {
      if (!file) return
      const all = read()
      const prev = all[uid] ?? { at: 0, tasks: null, lastClaim: null }
      all[uid] = { ...prev, ...patch }
      persist(all)
    },
  }
}