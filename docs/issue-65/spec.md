# Issue #65 Spec v2（复审后修订）

> 本文档是 Issue #65 Spec 评论（id `210053187`）的**修订版**，只改被 QA 第 1 轮（PR #73，head `e8071a2`）判为不成立/需修订的条目，其余条目维持原样。
> 修订原因：R1（15s 短 TTL 建立在误判基线上）、O6（TA1 与实现不一致）。修订由 coding 侧按 QA 给出的处置选项 **(a)** 落定，**需责任人确认后转正**（见文末待确认项）。

## 修订项 1：现状证据 2（原判定不成立）

- **原写法**：`src/client/browse-store.ts:349`「打开详情视图时对 events 传 `force=true`」→ 每次点开都是一次全新 CLI。
- **实读结论（base `8a3690d8`）**：该 `ensureEvents(..., true)` 位于 `refresh()`（显式刷新）内；打开详情走的是
  `GrapeBrowsePanel.tsx` 的 `ensureEvents(owner, repo, number, 'open')`，**未传 force**。`force` 在 base 只有
  「刷新 / 重试」一处来源。
- **连带结论**：base 面板默认 `CACHE_TTL_MS = 300_000`（5min），`/pipeline`、`/events` 均未覆盖 → **二次打开在 5 分钟内本来就是 `cache=hit`**。

## 修订项 2：TA1 / 实现路径 1（15s 短 TTL 撤回）

- **原写法**：「为详情首屏定义短 TTL（建议 15s，覆盖 pipeline + 场景补全）」。
- **改后**：`/pipeline`、`/events` **沿用基线 `CACHE_TTL_MS`（5min）**，不新增短 TTL。
  理由（量化，见 `plan.md`）：15s 与 pins 的 20s 轮询（`pins-store.ts` `POLL_MS`）叠加 → 每拍必 miss，
  8 卡从 ≈1.6 次取数/分涨到 ≈24 次/分（≈15×），超出仓内「上游调用 ≤ 2 次/分/卡」预算；
  且 15s–300s 区间的二次打开从「命中」退化为宿主快路径 / CLI 回退（1.0–1.5s）。
- **场景补全（`attachScene`）TTL 不动**：`issues detail` 60s、`scenes detail` 5min（原就与 15s 无关）。

## 修订项 3：AC① 措辞

- **原写法**：「二次打开命中面板缓存…P95 ≤ 300ms」。
- **改后**：同一条断言成立，但**判定基线**要说清：head 与 base 在 5min 窗口内都是 `cache=hit`，
  本单**不承诺**相对基线的二次打开提速；本单的提速落在「事件首页 50 + 骨架优先 + 显式刷新」，
  新鲜度由「采集时间可见 + 过期标识 + 刷新按钮」兜住。

## 修订项 4：Risks 表「15s 短 TTL」缓解措施

- **改后**：去掉默认 force 后的新鲜度风险由 ①`EVENTS_STALE_MS`（=5min，与宿主 TTL 对齐）过期标识、
  ②事件列表「采集于 HH:mm:ss」、③显式「刷新」按钮（`force=1`）三者共同缓解。

## 未变项（复审已确认落地）

- `/events` 分页（不传 `limit` 仍全量且不带 `page`）、工具层 30s TTL + `fresh` 逃生阀、
  满员提示含「已满」+ 处理入口且不含「已加入观察」、`autoWatchOnCreate` 开关、`MAX_PINS = 8` 不变、
  `pins-persist` 零改动。

## 待确认项（需责任人在这条修订下回执）

1. 接受处置 **(a)**（撤回 15s 收窄）作为本单口径 —— 若选 **(b)**，需另补 15s–300s 区间的基线与 head 对比数据并重新评审。
2. 接受 AC① 的措辞收敛（不再宣称相对基线的二次打开提速数据）。