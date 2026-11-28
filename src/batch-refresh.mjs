// batch-refresh.mjs 全部账号批量读取上游进度。
//
// # 为什么单独写一份而不是复用 claimAllAccounts
//
// claimAllAccounts 是「领取」语义：它先判断 unclaimed，再决定要不要上报。
// 而「读上游进度」是纯读操作，**每个账号都必须读**，不管 unclaimed 是不是 0。
//
//	· 已领完的号     也要读 —— 用户就是想确认「今天确实领完了」
//	· 无缓存的号     当然要读
//	· 登录失效的号   读一次拿到 401，标出来让人去重登
//
// 所以判据完全不同，不能共用。共用会让「全部刷新」漏掉已领完的号，
// 那正是用户最想确认的那批。

/**
 * @typedef {object} RefreshItem
 * @property {string} uid
 * @property {string} label
 * @property {"read"|"failed"} outcome
 * @property {number|null} unclaimed
 * @property {number} earned
 * @property {number} total
 * @property {string} [detail]
 */

/**
 * 逐账号读上游任务清单。串行，理由同 batch.mjs：网关对同 IP 有频控。
 *
 * @param {object} opts
 * @param {Array<object>} opts.accounts
 * @param {(uid: string, fn: Function) => Promise<any>} opts.withAccount
 * @param {(o: object) => Promise<any>} opts.read        读一次上游并落缓存
 * @param {(uid: string) => object|null} opts.view
 * @param {(msg: string) => void} [opts.log]
 * @param {(a: object) => string} [opts.labelOf]
 * @returns {Promise<{items: RefreshItem[], summary: string, totals: object}>}
 */
export async function refreshAllAccounts(opts) {
  const log = opts.log ?? (() => {})
  const labelOf = opts.labelOf ?? ((a) => String(a.accountId ?? a.uid))
  /** @type {RefreshItem[]} */
  const items = []

  let read = 0
  let failed = 0
  let pending = 0

  for (const account of opts.accounts) {
    const label = labelOf(account)
    log(`${label} 读取上游进度`)

    const run = await opts.withAccount(account.uid, (acc) => opts.read({ account: acc }))
    if (!run.ok) {
      failed += 1
      items.push({
        uid: account.uid,
        label,
        outcome: "failed",
        unclaimed: null,
        earned: 0,
        total: 0,
        detail: run.status === 401 ? "登录失效" : "读取失败",
      })
      continue
    }

    read += 1
    const view = opts.view(account.uid)
    const unclaimed = view?.unclaimed ?? null
    if (typeof unclaimed === "number" && unclaimed > 0) pending += 1

    items.push({
      uid: account.uid,
      label,
      outcome: "read",
      unclaimed,
      earned: view?.earned ?? 0,
      total: view?.total ?? 0,
      detail: unclaimed === 0 ? "已全部领取" : `待领 ${unclaimed ?? "?"} 项`,
    })
  }

  const parts = []
  if (read) parts.push(`已读 ${read} 个账号`)
  if (pending) parts.push(`${pending} 个号有未完成项`)
  if (failed) parts.push(`${failed} 个号读取失败`)
  const summary = parts.length ? parts.join(" · ") : "没有账号可读"

  return { items, summary, totals: { read, failed, pending, total: items.length } }
}