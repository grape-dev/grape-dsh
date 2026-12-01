# Spec: Issue #46 — 反馈弹层「类型」下拉框首次打开看不到框（实现记录）

> 来源：Issue #46 评论 `204174839`（issue Agent 发布的 Spec）。本文件是实现环节的对位记录，
> 基线 `dev-ch`（`cbb9a8f`），不改原 Spec 结论。

## 目标

「反馈」弹层（`FeedbackDialog`）的「类型」下拉框在首次打开时即显示清晰可辨的输入框外形，
与同弹层其它输入框视觉一致；`CreateIssueForm` 的「流水线」下拉框是同源复制样式，一并修复。

## 已核对事实（`dev-ch` HEAD，observed）

- `src/client/FeedbackDialog.tsx:335-348` 的 `<select>` 内联样式：
  `border: 1px solid var(--dsw-alias-border-l3)` + `background: var(--dsw-alias-bg-layer-3)`。
- `src/client/CreateIssueForm.tsx:97-109` 的 `<select>`：同一段复制粘贴样式。
- 同源副本实际有**三处**（`grep -rn "<select" src/client` 全量结果即这三处）：
  第三处为 `src/client/GrapeFocusPanel.tsx:600-612`（「移交流水线」下拉框），缺陷同源同因。
- 兄弟输入框（`Input` → `.gu-input-wrap`，`src/client/ui/styles.ts:50-62`）：
  `border: .5px solid var(--dsw-alias-border-l4)` + `background: var(--dsw-alias-bg-layer-1)`，
  并有 `:focus-within { border-color: var(--dsw-alias-state-business-primary) }`。
- 该 `<select>` 带 `data-modal-autofocus`（弹层打开即 `focus()`），首屏即处于聚焦态，
  任何对比不足都会被放大成「没有框」。

## 范围

### In Scope
1. `src/client/FeedbackDialog.tsx`「类型」`<select>`。
2. `src/client/CreateIssueForm.tsx`「流水线」`<select>`（Spec 明确纳入）。
3. `src/client/GrapeFocusPanel.tsx`「移交流水线」`<select>`（第三处同源副本，同一缺陷，避免下次换位置再报一次）。
4. 样式收敛：`src/client/ui/styles.ts` 新增 `.gu-select` 规则（唯一样式出处），三处改为 `className="gu-select"`。
5. 门禁/测试：`scripts/check-ui-style.mjs` 增加「`<select>` 必须用 `gu-select`、不得内联 border/background」规则；
   `test/ui-select-style.test.mjs` 对**构建产物**校验 token 组合。

### Out of Scope
- 不改弹层结构、不改 `data-modal-autofocus` 焦点行为、不改提交流程与校验逻辑。
- 不改宿主主题机制/token 全表，不引入依赖，不使用 `var(--token, fallback)` 兜底色值。

## 关键设计决策

| 决策 | 选项 | 选择 | 理由 |
|---|---|---|---|
| 修哪一层 | 换 token / 改宿主主题 / 加大边框 | 换 token + 聚焦态 | 最小面；不动宿主机制 |
| 收敛方式 | 就地改三处内联 / 抽 JS 常量 / 抽 CSS 类 | CSS 类 `.gu-select` | 已有 `.gu-input-wrap` 同一体系（`UI_CSS` 由 `UiStyle` 注入），内联几何/字号会被 `check:ui` 逐条限制；类规则集中一处，杜绝第四次复制 |
| 是否用兜底色 | `var(--token, fallback)` | 禁止 | `check:ui` 规则 4 |
| 第三处（移交流水线） | 改 / 不改 | 改 | Spec 的动机是「避免下一处再报一次」；该处是逐字复制，同一缺陷 |

## 验收标准（对应 Spec AC）

- [x] 「类型」下拉框边框/底色与同弹层输入框一致（`border-l4` + `bg-layer-1`），首次打开可见。
- [x] 聚焦态有主色边框（`state-business-primary`），不依赖悬停。
- [x] 浅色 / 深色 / Grape 三主题下可见（改前改后对比截图 + computed style 见 PR 与 Issue 评论）。
- [x] `CreateIssueForm`「流水线」同步修复；`GrapeFocusPanel`「移交流水线」同步修复。
- [x] `npm run typecheck` 与 `npm test`（含 `check:ui`）全绿，无兜底色值。
- [x] 未改动 `data-modal-autofocus` 与提交流程。