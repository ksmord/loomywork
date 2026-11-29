// batch.mjs 跨账号批量领取 —— 「全部账号一键领取」的唯一实现。
//
// # 为什么要单独一层
//
// claimTasks() 是**单账号**语义：它读一次上游、上报未完成项、双回读确认。
// 五个账号串起来跑不是简单 for 循环，有三个必须处理的分叉：
//
//	① 缓存缺失    账号从没读过上游 → unclaimed 是 null，不能当成 0 跳过。
//	               必须先 refresh 一次拿到真实 unclaimed。
//	② 全部已完成  unclaimed === 0 → 直接跳过，一个上游请求都不发。
//	               这是「已领取就跳过」的判据，不是「发一次然后看回执」。
//	③ 单号失败    某号登录失效不能中断整批。整批是「尽力而为」，
//	               每号独立出结论，前端按号显示。
//
// # 为什么串行
//
// 同一网关对同一 IP 有频控；5 个账号并发上报 8 项任务 = 40 个请求瞬间发出，
// 实测会触发 429。串行是刻意的，不是偷懒。

/**
 * @typedef {object} BatchItem
 * @property {string} uid
 * @property {string} label            给人看的账号标识
 * @property {"claimed"|"already"|"partial"|"failed"|"skipped"} outcome
 * @property {number} claimedCount     本次新领取的项数
 * @property {number} alreadyCount     本来就完成的项数
 * @property {number} earnedDelta      本次净增积分
 * @property {number} total            账号总分
 * @property {string} [error]
 * @property {string} [detail]         一句话结论
 */

/**
 * 逐账号领取。已领完的账号不发任何上游请求。
 *
 * @param {object} opts
 * @param {Array<object>} opts.accounts    readAccounts() 的结果
 * @param {(account: object, fn: Function) => Promise<any>} opts.withAccount
 * @param {(o: object) => Promise<any>} opts.claim       claimTasks 的调用包装
 * @param {(o: object) => Promise<any>} opts.refresh     读上游任务清单
 * @param {(uid: string) => object|null} opts.view       取缓存视图
 * @param {(uid: string) => boolean} opts.isBusy         该号是否正在领取
 * @param {(msg: string) => void} [opts.log]
 * @param {(uid: string) => string} [opts.labelOf]
 * @returns {Promise<{items: BatchItem[], summary: string, totals: object}>}
 */
export async function claimAllAccounts(opts) {
  const log = opts.log ?? (() => {})
  const labelOf = opts.labelOf ?? ((a) => String(a.accountId ?? a.uid))
  /** @type {BatchItem[]} */
  const items = []

  let claimedTotal = 0
  let earnedTotal = 0
  let touched = 0
  let already = 0
  let failed = 0

  for (const account of opts.accounts) {
    const label = labelOf(account)

    // 正在领的同号直接给出「进行中」，不排队也不重复打上游。
    if (opts.isBusy(account.uid)) {
      items.push({
        uid: account.uid,
        label,
        outcome: "skipped",
        claimedCount: 0,
        alreadyCount: 0,
        earnedDelta: 0,
        total: 0,
        detail: "这个号正在领取，已跳过",
      })
      continue
    }

    // ① 先看缓存：没有缓存就先读一次，否则分不清「0 项待领」和「没读过」。
    let snapshot = opts.view(account.uid)
    if (!snapshot || snapshot.unclaimed === null || snapshot.unclaimed === undefined) {
      log(`${label} 无缓存，先读上游任务清单`)
      const read = await opts.withAccount(account.uid, (acc) => opts.refresh({ account: acc }))
      if (!read.ok) {
        failed += 1
        items.push({
          uid: account.uid,
          label,
          outcome: "failed",
          claimedCount: 0,
          alreadyCount: 0,
          earnedDelta: 0,
          total: 0,
          error: read.error,
          detail: read.status === 401 ? "登录失效" : "读上游失败",
        })
        continue
      }
      snapshot = opts.view(account.uid)
    }

    // ② 已领完就跳过 —— 一个上游请求都不发。
    if (snapshot?.unclaimed === 0) {
      already += 1
      items.push({
        uid: account.uid,
        label,
        outcome: "already",
        claimedCount: 0,
        alreadyCount: snapshot?.tasks?.length ?? 0,
        earnedDelta: 0,
        total: snapshot?.total ?? 0,
        detail: "已全部领取，跳过",
      })
      continue
    }

    // ③ 有未完成项，才真正打上游。
    touched += 1
    const run = await opts.withAccount(account.uid, (acc) => opts.claim({ account: acc }))
    if (!run.ok) {
      failed += 1
      items.push({
        uid: account.uid,
        label,
        outcome: "failed",
        claimedCount: 0,
        alreadyCount: 0,
        earnedDelta: 0,
        total: 0,
        error: run.error,
        detail: run.status === 401 ? "登录失效" : "领取失败",
      })
      continue
    }

    const after = opts.view(account.uid)
    const claim = run.result ?? {}
    const confirmed = Array.isArray(claim.confirmed) ? claim.confirmed.length : 0
    const pending = Array.isArray(claim.results)
      ? claim.results.filter((r) => r?.status === "pending" || r?.status === "unconfirmed").length
      : 0
    const delta = Number(claim.earnedDelta ?? 0) || 0

    claimedTotal += confirmed
    earnedTotal += delta

    // ⚠ 审计确认项 ⑥：alreadyCount 原来写 (after?.tasks?.length ?? 0) - confirmed。
    //
    // after 是**缓存视图**，不是 claim 的 after。缓存没写成功（例如回读失败路径
    // 现在不再覆盖缓存），它是旧值甚至 null → 0 - confirmed 直接出现负数，
    // 界面上「本来已完成 -3 项」这种数字会闹笑话。
    // 含义要的是「本批没有新领取、而且本来就已经完成」的项数，正确来源是
    // claim.results 里 status === "already_done" 的条数。
    const alreadyDone = Array.isArray(claim.results)
      ? claim.results.filter((r) => r?.status === "already_done").length
      : 0

    items.push({
      uid: account.uid,
      label,
      outcome: pending > 0 ? "partial" : confirmed > 0 ? "claimed" : "already",
      claimedCount: confirmed,
      alreadyCount: Math.max(0, alreadyDone),
      earnedDelta: delta,
      total: after?.total ?? 0,
      detail: claim.summary || "",
    })
  }

  const summary = buildSummary({ items, touched, already, failed, claimedTotal, earnedTotal })
  return {
    items,
    summary,
    totals: { claimed: claimedTotal, earned: earnedTotal, touched, already, failed, total: items.length },
  }
}

/** 一句话结论：先讲结果，再讲跳过了多少。 */
function buildSummary({ items, touched, already, failed, claimedTotal, earnedTotal }) {
  const parts = []
  if (claimedTotal > 0) parts.push(`新领 ${claimedTotal} 项`)
  if (earnedTotal > 0) parts.push(`+${earnedTotal} 积分`)
  if (already > 0) parts.push(`${already} 个号已领完跳过`)
  if (failed > 0) parts.push(`${failed} 个号失败`)
  if (!parts.length) return `共 ${items.length} 个账号，没有可领的项`
  if (touched === 0 && failed === 0) return `全部 ${already} 个账号都已领完，无需操作`
  return parts.join(" · ")
}