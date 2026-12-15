# Issue #65 复审整改清单（Task）

> 对应 QA 第 1 轮报告（PR #73 评论 `210063423`，head `e8071a2`）与第 2 轮报告（PR #73 评论 `1f1a082a31792b1fddc2b0a86fd6b84018959a50`，head `1ce9295`）。
> 逐项状态、落地位置与可机检证据。

## Required

| # | 结论 | 落地 | 可机检证据 |
|---|---|---|---|
| R1 | 取处置 **(a)**：撤回 `/pipeline`、`/events` 的 15s 收窄，回到基线 5min | `src/panel-api.ts`（删除 `DETAIL_TTL_MS`，两路由不再覆盖 `ttlMs`） | `test/panel-api.test.mjs`：**两条路由各自**断言 20s / 270s 二次打开 `cache=hit`、301s 才 `miss`（+ CLI 计数 1→2）；`DETAIL_TTL_MS` 已不存在 |
| R2 | 接管路径补齐 `action` 透传并复用 `planAutoWatch`；补可机检接线断言 | `src/client/create-issue-flow.ts`、`src/client/auto-watch.ts`、`src/watch-pin.ts`（`watchNoticePayload`） | `test/create-watch-wiring.test.mjs`：源码 seam 断言（走 `planAutoWatch`、`setNotice` 三参数、无 `resolveWatchOutcome`）+ `test/watch-pin.test.mjs` 的 `watchNoticePayload` 断言 |

## Optional

| # | 状态 | 处置 |
|---|---|---|
| O1 | 已修 | `EventsEntry` 增 `fetchedAt`；`eventsFor` 按采集时间**实时**判定 `stale`（不再只在失败时给）；面板显示「采集于 HH:mm:ss」与「数据可能已过期，点刷新更新」；打开时 5s 复用窗口外重新校验（`shouldRefetchEvents`）。注释与实现一致 |
| O2 | 已修 | `eventsFetchPlan('refresh', loaded)` 按已加载条数取数；`nextEventsState` 对 refresh/load-more 按 seq 合并并改写 page 元数据 → 300 条刷新后仍是 300 条 |
| O3 | 已修 | 在途时点刷新记入 `eventsPendingRefresh`，在途结束后**补一次** force 刷新（不再静默吞）；接线由 `test/events-store-wiring.test.mjs` 源码 seam 钉住（记意图先于 return、`delete` 作闸、在途标记先摘） |
| O4 | 已修 | `/events` 缓存键按 issue 维度成键，切片在取数之后；「加载全部」全程只 1 次 CLI |
| O5 | 已修 | `offset` 缺 `limit` → 400 `invalid-param`（两种 `offset` 形态各有用例） |
| O6 | 已修（随 R1） | Spec TA1 的「15s 覆盖 pipeline + 场景补全」已作废：`/pipeline`、`/events` 用基线 5min，`attachScene` 仍 60s / 5min；修订见 `docs/issue-65/spec.md` |
| S1 | 已修 | `auto-watch.ts` 改用 `grape-theme.ts` 的 `GRAPE_ENTRY_ID` |
| S2 | 已修 | 满员事实收敛到 `pinFullReason(maxPins)` 单一字面量（`pinFullNotice` 与 `watchMessage('full')` 同源） |
| S3 | 已修 | `panel-api.ts` 不再再导出 `EVENTS_MAX_LIMIT/EVENTS_PAGE_SIZE/configScope`；测试直取 `lib/event-page.js`、`lib/cache-scope.js` |
| S4 | 已修 | 整数参数正则收紧为 `^(?:0|[1-9]\d{0,14})$`（拒 `007`），注释与实现一致 |
| S5 | 已修 | `DETAIL_TTL_MS` 随 R1 删除，不再与 `DETAIL_TOOL_TTL_MS`(30s) 混淆 |
| S6 | 已修 | 工具层写回加**代际闸**：`fresh` 期间旧在途完成不再覆盖新值；用例复现了该竞态 |

## 第 2 轮复审（N1/N2/N3）

| # | 级别 | 结论 | 落地 / 可机检证据 |
|---|---|---|---|
| N1 | Required | 已修 | `/events` 二次打开用例补 301s miss 断言：`clock.t += 31_000` 后 `cache=miss` 且 `calls.events===2`（随后 `force=1` → 3）。红证：把 `CACHE_TTL_MS` 临时放宽到 305s 时该用例失败（301s 仍 hit），恢复 300s 后绿。PR Evidence 同步改为**逐路由**列断言，不再写「/events 同型」 |
| N2 | Optional | 已修 | `src/panel-api.ts:245` 的 `docs/issue-65/README.md` → `docs/issue-65/plan.md`（仓内不再引用不存在的文件；`grep -rn "issue-65/README"` 零命中） |
| N3 | Optional | 已修 | 新增 `test/events-store-wiring.test.mjs`（源码 seam，3 条）：pending 集合为模块级单例且与 `eventsInflight` 同键；在途 `refresh` 记意图且先于 `return`；`finally` 中先摘在途标记、再以 `delete` 作闸补投一次 `refresh`。红证：把 add 语句替成 no-op 时该用例失败 |

## 过程项

| 项 | 处置 |
|---|---|
| PR Evidence 逐提交「绿」不实 | 已改为**只标最终 head**，并附本机真实执行输出（见 PR 描述 Evidence 段） |
| 复跑命令缺前置 | 统一给出 `npm ci && npm run build && …` 前置；本环境已实装依赖并全量复跑 |
| `docs/` 缺 issue-65 惯例目录 | 新增 `docs/issue-65/{spec,plan,task}.md` |

## 复跑命令（head 上真实执行过）

```bash
npm ci                 # 本环境实测 31 packages / 6s
npm run build          # tsc + esbuild bundle → lib/client.js（exit 0）
npm run typecheck      # exit 0
npm run check:ui       # exit 0（tokens only, no Host Client imports, geometry within scale）
node --test "test/*.test.mjs"   # 670 pass / 0 fail
```

## 未做（含理由）

- **AC「改造前后首屏对比数据」**：本仓现有 issue 事件数 ≤ 22（抽样 18 条，最大 #40=22），
  「首页 50」在现状数据下不触发，**测不出收益**；不编造对比数据。真实 CLI 时间已记录在 `plan.md`。
- **处置选项 (b)（保留 15s + 补对比数据）**：不采用，理由与量化见 `plan.md` §1；
  若责任人要求 (b)，需另起一轮并重做 Spec 版本变更。