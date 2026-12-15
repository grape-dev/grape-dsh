# Grape 对话/反馈 UI 审计（2026-11-27）

审计对象：`test/chat-feedback-merge` 本次新增/修改的前端与宿主代码。

## 1. 机械检查

在仓库根目录执行：

| 检查 | 结果 |
|---|---|
| 裸色值（`src/client`，排除 `grape-theme.ts`） | **0 命中** |
| 导入 Harness Client 包 | **0 命中** |
| `iframe` / `document.body` | **0 命中** |
| `var(--token, fallback)` | **0 命中** |
| 9/10/11 字号 | 仅 2 处短标签 badge（`场景外`、`满`），已注释；`重试 N 次` 已改 12 |
| `npm run check:ui` | **passed**（tokens only / no Host Client imports / geometry within scale） |

## 2. 人工审查与整改

| 问题 | 整改 |
|---|---|
| 会话行 `div role="button"` 内嵌删除按钮，属于嵌套交互控件 | 拆成「打开会话」按钮 + 独立删除按钮；打开按钮加 `:focus-visible` 焦点环 |
| 3 张 2MB 图片的 base64 可能超过宿主 8MB body 上限 | 宿主 `/chat/send` body 上限从 8MB 提到 **16MB** |
| 触屏输入框 13/14px 会触发 iOS 缩放 | 新增 `@media (pointer: coarse)`，聊天输入/搜索/仓库下拉 ≥16px |
| 平台图片标记是相对路径，browse 未加载时 baseUrl 为空，图片退化成 alt「图片」 | 宿主 `listChatMessages` 把 `/api/chat/image/...` 补成绝对 URL；乐观消息增加本地预览 |
| 已删除的侧栏子行同步逻辑残留 | 删除 `setConversationsSync` / `chat-panels.tsx` 死代码 |
| 聊天回复用 `/send` 返回 runtime `t_` 任务号，`chat task` 查不到 | 宿主改走 `/api/chat/submit` + `/api/chat/task/{chat_id}/status` |

## 3. 视觉/交互

- 颜色：全部 `--dsw-*` / `--dsh-*` token；用户气泡用 `color-mix` 混 business 色，无裸色。
- 字号：正文 `var(--dsh-content-font-size)`，次要 13，meta 12，代码 12。
- 间距：8/12/16 梯度；左栏 200–280，右栏 flex；窄屏 `<720px` 单栏 + 「← 会话」。
- 三态：加载、空态、错误均有显式文案。
- 破坏性操作：删除/撤回均有 `window.confirm`。
- 参考 host：Plugin Manager 列表行、DSH 对话气泡/输入区。

## 4. 待人工确认

- light / dark 两套实际截图；
- 360px 窄屏与 200% 缩放；
- 触屏输入是否 16px；
- 控制台无 `slot entry crashed` / React key 警告。

以上需要在重启 DSH 后人工看一眼；当前只完成代码级机械检查与 token 审查。