# Issue #47 · 反馈改走 Grape 反馈中心（平台代建）

> 2026-11-26 更新：反馈弹窗的「我的反馈」历史段已删除（`0.5.16-test.4`），回执页只留
> 提醒 + X；下文历史条目暂缓。记录同步在 `AGENTS.md` 与
> `Desktop\data\grape\grape-dsh\review\2026-11-26\反馈代建与看板-方案定稿.md`。

## 目标

反馈不再直接调 `POST /api/issues` 建单，改为提交到 Grape 反馈中心
`POST /api/feedback`：写 `user_feedback`，由平台 `feedback_issue_converter`
（默认 300s）用仓库 bot token 代建 Issue。用户只需要 Grape 账号，不再要求对
`grape-dev/grape-dsh` 有 GitCode 建单权限。

## 范围

- 提交：`POST /grape-worker-api/feedback` → `POST /api/feedback`
  - 固定 `repo_key=gitcode:grape-dev/grape-dsh`
  - 标题 `[反馈] ` 前缀
  - 描述模板（类型 / 描述 / 复现 / 期望 / 环境信息 / 渠道）
  - `feedback_kind=dsh-plugin`，带 `client_channel` / `plugin_version` / `client_os`
  （`client_os` 是系统类型 windows/macos/linux，不是版本号）
  - 返回 `{ok,id,status}`（异步建单，不再立即返回 Issue 号）
- 历史：新增 `GET /grape-worker-api/feedback/mine` → `GET /api/feedback/mine`
  - 反馈弹窗内「我的反馈」列表：标题 / 状态 / Issue 链接 / 时间 / 钉住
  - 提交后自动刷新，可手动「刷新状态」
- 渠道：`Config.clientChannel: 'dsh' | 'aishell'`（默认 `dsh`；AIShell 部署设 `aishell`）
- DSH 版本：`$DSH_INSTALL_DIR/package.json` 读不到时回退 `DSH_PROFILE_DIR` 内的
  `dsh-app-boot` 等包
- 移除：观察 issue 勾选/展示（与反馈内容无关）

## 明确不做（本轮）

- 平台侧 `repo_key` 白名单与 5 条/小时限流：用户决定先不做，后续补。
- 平台看板：另单（平台 Issue #4588）；本期只保证 `client_channel` / `plugin_version` /
  `client_os` 随载荷发送（平台字段未加前会被忽略）。

## 验收

- `npm run typecheck` / `npm run check:ui` / `npm test` 全绿
- 反馈弹窗提交后拿到反馈 ID，5 分钟内「我的反馈」出现 Issue 号/链接
- AIShell profile 配 `clientChannel: aishell` 后载荷 `client_channel=aishell`
- 无 Grape 仓库建单权限的账号也能提交（平台代建）