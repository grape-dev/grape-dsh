# Issue #65 实现方案（Plan，复审后）

> 基线 `dev-zrr@8a3690d8`；本文件记录**复审第 1 轮**（PR #73 / head `e8071a2`）之后的处置决策与实测数据。
> Required / Optional 逐项结论见 `task.md`。

## 1. R1：撤回 15s 短 TTL（处置选项 a）

### 1.1 判定依据

| 事实 | 出处（base `8a3690d8`） |
|---|---|
| 打开详情**不带** `force` | `GrapeBrowsePanel.tsx` → `ensureEvents(owner, repo, number, 'open')` |
| `force` 只来自显式刷新 | `browse-store.ts` `refresh()` 内 `ensureEvents(..., true)` |
| 面板默认 TTL = 5min | `panel-api.ts` `CACHE_TTL_MS = 300_000`，`/pipeline`、`/events` 未覆盖 |
| pins 轮询 20s | `pins-store.ts` `POLL_MS = 20_000` |
| 仓内轮询预算 | `pins-store.ts` 注释「上游调用 ≤ 2 次/分/卡」 |

### 1.2 量化（8 张卡）

```
基线：每卡 1 次取数 / 5min → 8 卡 ≈ 1.6 次/分
15s ：每卡 3 拍 / 分（20s 轮询）→ 8 卡 ≈ 24 次/分   ≈ 15×，且超出 2 次/分/卡预算
二次打开：0–15s 命中；15s–300s 由「命中」变「宿主快路径 / CLI 回退（1.0–1.5s）」
```

### 1.3 处置

- `/pipeline`、`/events` 回到基线 `CACHE_TTL_MS`（5min），删除 `DETAIL_TTL_MS`；
- 提速仍落在本单真实有效的三处：**事件首页 50**、**骨架优先（事件异步补全）**、**显式刷新（force=1）**；
- 新鲜度改由「采集时间可见（`fetchedAt`）+ 过期标识（`EVENTS_STALE_MS` = 5min，与宿主 TTL 对齐）+ 刷新按钮」兜住；
- 打开时的 store 层不再「有数据即返回」：`EVENTS_REUSE_MS`（5s）内复用，窗口外重新校验一次
  （宿主 5min 内 `cache=hit`，几乎零成本；超过才真取）。

### 1.4 本环境实测（`grape` CLI，2026-12-14，grape-dev/grape-dsh）

```
grape issues pipeline --number 65 --json-out   → 1182 / 1199 / 1203 ms，7018 B（三次）
grape issues events   --number <N> --json-out   → 668–864 ms，2.1–15.0 KB（N=58/53/48/45/42/65/40/41/5/43）
事件条数分布（抽样 18 条 issue）：最大 22 条（#40），多数 1–13 条
```

**诚实结论**：本仓现有 issue 的事件数均 ≤ 22 → **「首页 50」在现状数据下不触发，测不出收益**；
它的价值只在事件数 > 50 的历史长单上（本环境无此类样本，不造假数据）。
上述 CLI 时间同时说明：真正的耗时在 `issues pipeline/detail` 的**首次取数**（≈1.2s），
而不是命中路径，因此「打开变快」的唯一可核实来源是**避免不必要的重复取数**（本单做到了：
5min 内二次打开命中，与基线一致；相比本 PR 初稿的 15s 是改善）。

## 2. `/events` 分页与缓存键（O4 / O5）

- 缓存键**按 issue 维度成键**（`events:owner/repo#N`）：CLI 一次给全量，翻页只是对同一份数据切片
  → 「加载全部」从「每页各 spawn 一次全量 CLI」降为「全程 1 次」；
- `offset` 必须与 `limit` 成对出现，单独 `offset` → 400（旧实现静默忽略，调用方会误判已分页）；
- 整数参数只收规范十进制（`007` 拒）。

## 3. 事件列表状态机（O1 / O2 / O3）

```
open      → 复用窗口(5s)内直接返回；窗口外重新校验（不 force）
refresh   → 必 force；limit = clamp(已加载条数, 50, 200)
load-more → offset = 已加载条数
成功写回  → refresh / load-more 按 seq 去重合并，page 元数据改写为「已加载窗口」(offset 0, limit=已加载)
           → 已加载 300 条刷新后仍是 300 条（不再折回首屏 50）
在途刷新  → 记入 eventsPendingRefresh，在途结束后补一次 force 刷新（不再静默吞）
失败      → 保留旧数据 + stale，fetchedAt 不变
```

**接线取证（第 2 轮 N3）**：以上状态机的 store 侧接线由 `test/events-store-wiring.test.mjs` 按源码 seam 钉住
（模块级 pending 集合与 `eventsInflight` 同键、记意图先于 `return`、`finally` 先摘在途标记再以 `delete` 作闸补投一次）。
纯判定部分仍由 `test/event-page.test.mjs` 覆盖。

**TTL 边界取证（第 2 轮 N1）**：`/pipeline`、`/events` **各自**有用例钉住 20s / 270s `hit` 与 301s `miss`
（`test/panel-api.test.mjs`），不再以一条路由的断言去代表另一条。

## 4. 建单观察结果（R2）

- 三条建单路径（浏览页创建 / 创建并接管 / 复制需求）统一走 `planAutoWatch` 单一决策点；
- `setNotice` 签名在**接管路径**也补齐 `action`，投递参数由 `watchNoticePayload` 统一生成
  （满员 8s 带 `open-watch-picker`，其余 3.5s）；
- 「没赶上首节点」「接管结果」两个分支都经统一投递，满员入口不再因分支差异丢失；
- 面板消费 `r.watch` 并上报（`issue.create.watch`），`watch` 不再是死字段。

## 5. 工具层缓存（S6）

写回前比对**代际**：`fresh` 越过旧在途后，旧任务完成时带回的更旧状态被丢弃，不会覆盖新值。