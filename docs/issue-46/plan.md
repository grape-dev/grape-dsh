# Issue #46 方案设计（Plan）

> 模块拓扑：`GrapeTab`（渲染 `UiStyle` → `UI_CSS`）→ `FeedbackDialog` / `CreateIssueForm` / `GrapeFocusPanel`
> → 三处 `<select>`（当前各自内联样式）

## 1. 唯一样式出处：`src/client/ui/styles.ts` 新增 `.gu-select`

在 `.gu-input-wrap` / `.gu-input` 之后新增一条规则，几何与同表单输入框对齐（32px 高、`--dsw-radius-md`、
`0 8px` 内边距、13px 字号继承），边框与底色换回兄弟输入框的 token 组合：

```
.gu-select {
  box-sizing: border-box;
  display: inline-flex; align-items: center;
  width: 100%; height: 32px; padding: 0 8px;
  border: .5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  font: inherit; font-size: 13px; line-height: 22px;
  color: var(--dsw-alias-label-primary);
}
.gu-select:focus { border-color: var(--dsw-alias-state-business-primary); outline: none; }
.gu-select:disabled { cursor: not-allowed; opacity: .4; }
```

理由：
- `border-l4`（16% 黑）强于原 `border-l3`（12%）；`bg-layer-1`（`layers-1` 白/`rgba(255,255,255,.92)`）
  与弹层底 `bg-layer-2`（`#f9f6ff`）有明确分界，而原 `bg-layer-3`（`#fcfaff`）与弹层底几近同色。
- `:focus` 主色边框沿用 `.gu-input-wrap:focus-within` 的约定：`data-modal-autofocus` 让首屏即聚焦，
  聚焦态必须有明确视觉，不能依赖鼠标悬停（Spec AC #2）。
- `UI_CSS` 由 `UiStyle`（`primitives.tsx`）以 `<style>` 注入，`GrapeTab` / `GrapeConfigPanel` 已挂载；
  三个面板都渲染在同一宿主体内，`.gu-btn` 已按此方式生效，故类规则可用。

## 2. 三处 `<select>` 改为 `className="gu-select"`

| 文件 | 行 | 改动 |
|---|---|---|
| `src/client/FeedbackDialog.tsx` | 335-348 | 删除内联 `font/fontSize/padding/borderRadius/border/background/color`，改 `className="gu-select"`；保留 `data-modal-autofocus`、`value/disabled/onChange` |
| `src/client/CreateIssueForm.tsx` | 97-109 | 同上（无 autofocus） |
| `src/client/GrapeFocusPanel.tsx` | 600-612 | 同上（「移交流水线」，第三处同源副本） |

不抽 JS 常量（`selectStyle`）的理由：`check:ui` 对 `fontSize`/`borderRadius` 有字面值白名单，
JS 常量会把同一组合散在 TS 里、且仍无法被 CSS 继承规则覆盖；CSS 类复用 `.gu-input-wrap` 体系，
是零新增依赖的最小收敛，并让「第四次复制」在门禁层直接不可能。

## 3. 门禁：`scripts/check-ui-style.mjs` 规则 6

扫描 `src/client/**/*.{ts,tsx}`，对每个 `<select ...>` 标签文本断言：
- 含 `className="gu-select"`；
- 不含内联 `border:` / `background:`。

命中即 `npm run check:ui` 失败。这样「同源复制」在提交期被拦，不靠人眼。

## 4. 测试 seam（编码前协商）

本缺陷是视觉 token，宿主内无法渲染断言。选两层 seam，均可在 `npm test` 里跑：

1. **构建产物级**（`test/ui-select-style.test.mjs`）：读 `lib/client.js`（`npm test` 先 build），
   断言 `.gu-select` 规则存在且 `border-l4` + `bg-layer-1` + 聚焦主色；断言无 `var(--token, fallback)`；
   断言三处 `<select>` 都带 `gu-select`（编译产物中 `className` 计数 = 3）。
2. **门禁级**（`check:ui` 规则 6）：源码层禁止 `<select>` 内联 border/background，防回归复制。

红/绿顺序：先提交测试（此时 `.gu-select` 不存在 → 红），再提交样式与三处替换（绿）。

## 5. 三主题验证

用 `docs/dsh-theme-token-inventory.json`（host light/dark）与 `src/client/grape-theme.ts`（Grape 覆盖层）
取出 `bg-layer-1/2/3`、`border-l3/l4`、`label-primary`、`state-business-primary` 的实际值，
在 `/tmp`（不入库）生成一份最小 HTML：弹层底 `bg-layer-2` 上并排放「改前（border-l3 + bg-layer-3）」与
「改后（.gu-select）」两个 select，逐主题截图并读 computed style，作为 AC 证据贴到 PR / Issue 评论。

## 6. 验证门禁

`npm run typecheck` → `npm test`（内含 `build` + `check:ui` + `node --test test/*.test.mjs`）全绿。