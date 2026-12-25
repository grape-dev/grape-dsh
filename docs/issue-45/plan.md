# Issue #45 方案设计（Plan）

> 模块拓扑：`GrapeTab` → `FeedbackDialog` →（fetch）→ `index.ts` feedback 路由 → `feedback.ts` + `create-issue.ts` → `grapeApiCall`

## 1. 新增 `src/feedback.ts`（纯函数，不 import React/DOM/Node 内置）

- 常量：`FEEDBACK_OWNER='grape-dev'`、`FEEDBACK_REPO='grape-dsh'`、`FEEDBACK_TITLE_PREFIX='[反馈] '`、
  标题 ≤195（加前缀 ≤200，与 `create-issue.ts` 同口径）、描述 ≤10000、复现/期望各 ≤5000。
- `FEEDBACK_TYPES`（`bug`/`feature`/`ux`/`other`，默认 `bug`）+ 标签映射。
- `validateFeedbackInput(raw)`：五字段校验，任何形态返回 `{ok:false, code, message}`，路由 400 透传。
  `observed`（当前观察 issue，客户端附送）≤200 字，超限拒绝。
- `normalizeFeedbackEnv(input)`：插件版本 / DSH 版本 / OS / 归一 baseUrl / 带时区时间 / 当前观察 issue；
  缺失一律 `unknown` 不阻断；时间格式 `YYYY-MM-DD HH:mm:ss UTC±HH:MM (tz)`（`now`/`timeZone` 可注入，单测可复现）。
- `buildFeedbackMarkdown(value, env)`：固定模板（反馈描述 / 复现步骤 / 期望结果 / 环境信息）。
- `toFeedbackError({status,data,requestId})`：0/5xx→502 `upstream_unavailable`；401→401 `unauthorized`
  （提示更新 Token）；403→403 `forbidden`（明确无 `grape-dev/grape-dsh` 建单权限）；其余 4xx 原状态透传；
  只取上游 `message/error/msg`，**不透出 `raw`**；`request_id` 可带。

## 2. `src/index.ts` 新增路由（紧邻 create-issue 分支）

`POST /grape-worker-api/feedback`：`_readBody` 64KB（超限 413）→ `validateFeedbackInput`（400）→
服务端采集环境（插件版本读 `../package.json`；DSH 版本 `unknown`；`detectHostInfo().os`；
baseUrl 取配置并归一）→ `buildFeedbackMarkdown` → 复用 `buildCreateIssuePayload`（owner/repo 写死、
无 scene_id、标题加前缀）→ `grapeApiCall POST /api/issues/grape-dev/grape-dsh` →
`extractCreatedIssueNumber`（无编号回 warning 不重建）→ 错误走 `toFeedbackError`。

## 3. 新增 `src/client/FeedbackDialog.tsx`

- `Modal`（primitives）承载；五字段（类型 select + 4 输入）；字段级提示（提交时校验，与宿主同口径）；
  提交中全禁用。
- 草稿：模块级变量保底（卸载/关闭不丢），成功后清空。
- 提交：同源 `POST grape-worker-api/feedback`，body 含五字段 + `observed`（`getPins()` 的 id 列表）。
- 回执：`#编号` + `grapeAppUrl(getBaseUrl(), {view:'pipe',…})` 深链（新窗打开）+ 复制（`writeClipboard`）+
  钉住（`addPin`，重复钉 `exists` 提示）+ `setNotice`；失败展示服务端可读文案并保留草稿可重试。

## 4. `src/client/GrapeTab.tsx`

顶栏 `SegmentedControl` 同层右侧加「反馈」`Button`（三模式共用，与 mode 无关），点击开弹层。

## 5. 测试 `test/feedback.test.mjs`（纯函数，不建单）

`validateFeedbackInput`（类型/长度/observed）、`normalizeFeedbackEnv`（unknown 兜底、baseUrl 归一、
时间注入）、`buildFeedbackMarkdown`（模板 + 环境段 + 未填段落）、`toFeedbackError`
（401/403/502/4xx 透传、不透出 raw、request_id）。

## 6. 文档

`docs/issue-45/{spec,plan,task}.md` 三件套；README「Highlights」补反馈入口说明与权限前提
（需要对 `grape-dev/grape-dsh` 有建单权限的 Token）。
