# Changelog

本项目对外发布变更记录。版本号与 `package.json` / `docs/RELEASE-RECORD.md` 同源。

## [0.7.1-next.0] - 待发布（Issue #89）

> 承载 #88 `renderDashboard` 嵌套对象字段渲染修复（PR #99 已合入 `dev-zrr`），走 npm `next` 预发通道；`latest` 保持 `0.7.0` 不动。

### Fixed

- **`renderDashboard` 渲染嵌套对象字段**：`files` 输出摘要、`meta` 输出关键字段，`degraded` 状态显式输出，修复嵌套对象字段在卡片中缺失/降级不可见的问题（详见 #88）。

### Notes

- 本次为 next 预发版：coding 仅登记 bump 与台账待发布，`npm publish --tag next` 与三证回填由 sre 发布链承接。

## [0.7.0] - 2026-12-25（Issue #86）

> 同车落地宿主侧埋点三件套（A 工具事件 / C 心跳扩展 / B API 通道头），并吸收 `0.6.1-next.x` 预发线。

### Added

- **宿主工具调用事件 A**：新增 `tool.invoke`（action）事件，覆盖 39 个 `grape_*` 工具与
  `native` / `cli` / `run` 三通道；props 仅 `tool` / `duration_ms` / `outcome`（`ok` / `error` / `timeout`）/
  `channel`（`native` / `cli` / `run`），不携带工具入参或仓库/路径参数，复用现有 `normalizeProps` 脱敏与
  键黑名单。挂点在工具 `execute` 出口，缓存命中仍计 A（B 不产生请求，口径如实）。
- **心跳扩展 C**：`sys.heartbeat` 新增 `local_tool_invokes`（本地工具调用累计计数）与
  `local_tool_dropped`（本地工具调用丢批计数），既有队列上限 200 / 心跳最小间隔 5min 基线不变。
- **宿主 tracker 直连传输**：Node 进程注入持久化 `device_id`（`~/.grape-dsh/track` 目录 0700、
  文件 0600，失败静默回落内存），直连 `POST ${baseUrl}/api/track/collect`，头带
  `Authorization: Bearer <token>`、`x-grape-app: grape-dsh` 与 `x-grape-app-version`（含兼容别名
  `x-grape-version`）；401/403 自禁用，token 轮换后重建 tracker；无 token 丢样本、不抛错；
  埋点全链路 fire-and-forget，不影响工具返回与退出码。
- **API 通道头 B**：直连 API 请求面（宿主 fetch、chat、worker onboard、`grapeApiCall`、track 转发）
  统一带 `x-grape-app: grape-dsh` 与 `x-grape-app-version`；CLI spawn 注入
  `GRAPE_APP_ID=grape-dsh` / `GRAPE_APP_VERSION=<package version>`（待 grape CLI 透传为通道头）。
  通道头用于服务端按通道派生容量基线/交叉校验，不替代 A 工具事件。

### Disclosure

- **D2=a（代价句）**：通过 token 通道上报时，埋点身份可关联到该 token 对应账号；未配 token 时宿主丢样本
  （不上报、不影响工具执行）。
- **D8=a（开关）**：宿主埋点默认开启；设置 `GRAPE_TELEMETRY=0` 一票关闭，或配置
  `track.enabled: false` 亦关闭。
- 仍不接受任何工具入参、仓库参数、标题/正文/凭据进入事件 payload。

## [0.6.0] - 2026-12-21

见 `docs/RELEASE-RECORD.md` 历史记录（0.6.0 稳定版转正及此前预发线）。
