# Issue #45 需求规格（Spec）

> 基线：`dev-ch-11`（159432d）｜来源：Issue #45 Spec 评论 + VOD 收敛｜评级：ready

## 1. 目标

面板三模式（实时 / 浏览 / 本机）顶部提供「反馈」入口，弹层收集结构化反馈，
经宿主路由在 `grape-dev/grape-dsh` 一键建单并触发流水线，自动附带环境信息。

## 2. 现状（`dev-ch-11` 实证）

| 事实 | 位置 |
|---|---|
| 顶栏只有 `SegmentedControl`，无反馈入口 | `src/client/GrapeTab.tsx:43` |
| `/grape-worker-api` 有同源守卫 + 16 条路由，无 `feedback` | `src/index.ts:1286`、`checkWorkerApiRequest` |
| 建单校验 / 载荷 / 编号 / 错误映射可复用 | `src/create-issue.ts`（`buildCreateIssuePayload` / `extractCreatedIssueNumber` / `toCreateIssueError`） |
| 深链生成（`view:'pipe'`，baseUrl 归一） | `src/focus.ts:201` `grapeAppUrl` |
| 钉住观察 | `src/client/pins-store.ts` `addPin` / `hasPin` |
| 同源 JSON POST 先例 | `src/client/create-issue-flow.ts:42` `postJson` |
| Modal / writeClipboard 原语可用 | `@deepseek-ai/dsh-client-ui-primitives` |

## 3. 需求（R1–R8）

- **R1 入口**：三模式顶部「反馈」按钮可见可点；弹层 Esc/取消可关；会话内草稿保留，成功后清空。
- **R2 表单**：类型（Bug/功能建议/体验问题/其他，默认 Bug）、标题（必填 ≤195）、描述（必填 ≤10000）、复现步骤（≤5000）、期望结果（≤5000）；字段级提示；提交中禁用。
- **R3 建单**：`POST /grape-worker-api/feedback`（同源守卫内，body ≤64KB）；服务端写死 `grape-dev/grape-dsh`、忽略客户端 owner/repo；不传 `scene_id`；标题加 `[反馈] ` 前缀（合计 ≤200 与建单校验同口径）；描述按固定模板拼接并附环境信息；返回编号。
- **R4 回执**：`#编号` + 官网深链（`view:'pipe'`）+ 复制 + 钉住（`addPin` 后实时面板可见）；失败保留内容可重试。
- **R5 错误**：401（token 失效）/ 403（无建单权限）/ 502（上游不可用）文案可读，不透出上游原始响应体。
- **R6 诊断**：环境字段（插件版本 / DSH 版本 / OS / 归一 baseUrl / 带时区时间 / 当前观察 issue）与实际一致；DSH 版本缺失写 `unknown` 不阻断。
- **R7 门禁**：`npm run typecheck`、`npm run build`、`npm test` 全绿；新增纯函数单测，不真实建单。
- **R8 文档**：`docs/issue-45/{spec,plan,task}.md` 三件套 + README 补入口与权限前提。

## 4. 边界（Out of Scope）

不改平台接口、不做平台代建；无截图/附件/日志上传、无反馈历史；不改接管/流水线协议；版本 bump 不在本单。

## 5. 隐私

反馈正文不得含 token、cookie、本地绝对路径、日志内容（模板只拼用户输入 + 环境摘要）。
