// patch-audit-claim.mjs 修 claim.mjs 的五条审计确认项。
//
// # 五条分别是什么
//
// ① 契约不一致：成功路径返 earnedMatchesTasks，两条异常路径返 pointsConfirmed，
//    而 server.mjs:464 与 app.js:833 读的是 pointsConfirmed —— 成功领取时它
//    是 undefined，前端把「领取成功」判成「未确认」，配色与提示全错。
//    → 三条路径统一返回 pointsConfirmed + earnedMatchesTasks。
//
// ② 回读失败时 after: before、afterDone: beforeDone，用旧快照冒充新