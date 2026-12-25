/**
 * 本地 UI 基元的样式（P3）。
 *
 * 规则来源：`@deepseek-ai/dsh-client-ui-primitives` 的 CSS（Button / Input / Tag /
 * SegmentedControl / StateDot / Modal），只保留 `--dsw-*` token，不引入任何 Host 包。
 *
 * 为什么是 CSS 字符串而不是 CSS Modules：grape-dsh 的 client bundle 是 esbuild
 * 单文件 CJS，没有 CSS 处理链；把规则作为 React `<style>` 渲染（`UiStyle`）是
 * 官方 ui-plugin 文档允许的“组件自带样式”方式，卸载即移除。
 */
export const UI_CSS = `
.gu-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  border: none;
  border-radius: var(--dsw-radius-md);
  cursor: pointer;
  font-family: inherit;
  font-size: 14px;
  line-height: 22px;
  color: var(--dsw-alias-label-primary);
  background: transparent;
  padding: 0 14px;
}
.gu-btn:disabled { cursor: not-allowed; opacity: .4; }
.gu-btn.md { height: 36px; }
.gu-btn.sm {
  height: 28px; font-size: 12px; line-height: 18px;
  padding: 0 10px; border-radius: var(--dsw-radius-sm);
}
.gu-btn.primary {
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}
.gu-btn.primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
.gu-btn.ghost:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.gu-btn.ghost:active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active); }
.gu-btn.outline { border: .5px solid var(--dsw-alias-border-l3); background: transparent; }
.gu-btn.outline:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.gu-btn.toolbar { background: var(--dsw-alias-button-tool-bar-fill); }
.gu-btn.toolbar:hover:not(:disabled) { background: var(--dsw-alias-button-tool-bar-hover); }
.gu-btn:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset: 1px;
}

.gu-input-wrap {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  width: 100%;
  padding: 0 8px;
  border: .5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
}
.gu-input-wrap:focus-within { border-color: var(--dsw-alias-state-business-primary); }
.gu-input-icon {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: 16px; height: 16px; color: var(--dsw-alias-label-tertiary);
}
.gu-input {
  flex: 1; min-width: 0; border: none; outline: none; background: transparent;
  font-family: inherit; font-size: 14px; line-height: 22px;
  color: var(--dsw-alias-label-primary);
}
.gu-input::placeholder { color: var(--dsw-alias-label-dimmed); }

/* 原生 <select>：与 .gu-input-wrap 同一套几何与 token（Issue #46）。
   为什么单列一条：下拉框不能包进 .gu-input-wrap（那是个 span 壳，套 select 会破焦点/原生行为），
   而 border-l3 + bg-layer-3 的旧组合在弹层底 bg-layer-2 上零对比（浅色下两者同为近白）。
   聚焦态给主色边框：弹层内该控件带 data-modal-autofocus，首屏即聚焦，不能只靠悬停才看得出框。 */
.gu-select {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  width: 100%;
  height: 32px;
  padding: 0 8px;
  border: .5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  font: inherit;
  font-size: 13px;
  line-height: 22px;
  color: var(--dsw-alias-label-primary);
}
.gu-select:focus { border-color: var(--dsw-alias-state-business-primary); outline: none; }
.gu-select:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset: 1px;
}
.gu-select:disabled { cursor: not-allowed; opacity: .4; }

.gu-tag {
  display: inline-flex; align-items: center; border-radius: 999px;
  padding: 1px 8px; font-size: 11px; line-height: 17px; font-weight: 500;
  white-space: nowrap;
}
.gu-tag[data-tone='neutral'] { background: var(--dsw-alias-bg-module-platform); color: var(--dsw-alias-label-secondary); }
.gu-tag[data-tone='quiet'] { color: var(--dsw-alias-label-tertiary); }
.gu-tag[data-tone='success'] {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent);
  color: var(--dsw-alias-state-success-primary);
}
.gu-tag[data-tone='info'] {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent);
  color: var(--dsw-alias-state-business-primary);
}
.gu-tag[data-tone='warning'] {
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent);
  color: var(--dsw-alias-state-warn-primary);
}
.gu-tag[data-tone='danger'] {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
  color: var(--dsw-alias-state-error-primary);
}

.gu-seg {
  position: relative;
  display: inline-grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  gap: 2px;
  padding: 4px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-interactive-bg-hover);
}
.gu-seg-indicator {
  position: absolute;
  top: 4px; left: 4px;
  width: calc((100% - 8px - 2px * (var(--gu-count) - 1)) / var(--gu-count));
  height: calc(100% - 8px);
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: var(--dsw-elevation-soft);
  transform: translateX(calc(var(--gu-index) * (100% + 2px)));
  transition: transform 160ms ease;
  pointer-events: none;
}
.gu-seg-tab {
  box-sizing: border-box; position: relative; z-index: 1;
  height: 28px; padding: 0 16px; border: 0; border-radius: var(--dsw-radius-sm);
  background: transparent; color: var(--dsw-alias-label-secondary);
  font: inherit; font-size: 13px; line-height: 20px; font-weight: 500;
  white-space: nowrap; cursor: pointer; transition: color 120ms ease;
}
.gu-seg-tab:hover:not(:disabled), .gu-seg-tab[aria-selected='true'] {
  color: var(--dsw-alias-label-primary);
}
.gu-seg-tab:disabled { cursor: default; opacity: .4; }
.gu-seg-tab:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset: -2px;
}

.gu-dot { position: relative; display: inline-block; flex: none; }
.gu-dot::after {
  content: ''; position: absolute; inset: 20%; border-radius: 50%;
  background: currentColor;
}
.gu-dot[data-state='done'] { color: var(--dsw-alias-state-success-primary); }
.gu-dot[data-state='warning'] { color: var(--dsw-alias-state-warn-primary); }
.gu-dot[data-state='error'] { color: var(--dsw-alias-state-error-primary); }
.gu-dot[data-state='idle'] { color: var(--dsw-alias-state-idle-primary); }
.gu-dot-spinner { flex: none; color: var(--dsw-alias-label-tertiary); }
.gu-dot-spinner-motion { transform-origin: center; animation: gu-dot-spin 1.5s linear infinite; }
.gu-dot-track, .gu-dot-arc {
  fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round;
}
.gu-dot-track { opacity: .25; }
.gu-dot-arc { stroke-dasharray: 12 150; animation: gu-dot-dash 1.5s ease-in-out infinite; }
@keyframes gu-dot-spin { to { transform: rotate(360deg); } }
@keyframes gu-dot-dash {
  0% { stroke-dasharray: 12 150; stroke-dashoffset: 0; }
  50% { stroke-dasharray: 24 150; stroke-dashoffset: -6; }
  100% { stroke-dasharray: 12 150; stroke-dashoffset: 0; }
}

.gu-modal-root {
  pointer-events: auto; position: fixed; inset: 0; z-index: 1000;
  display: flex; align-items: center; justify-content: center;
  padding: 24px;
}
.gu-modal-mask {
  position: absolute; inset: 0;
  backdrop-filter: var(--dsw-mask-blur);
  background: var(--dsw-alias-bg-mask-1);
}
.gu-modal {
  box-sizing: border-box; position: relative; z-index: 1;
  display: flex; flex-direction: column; gap: 20px;
  width: min(380px, 100%); max-height: 100%;
  padding: 0 0 24px; overflow: hidden;
  border: 0; border-radius: var(--dsw-radius-panel);
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-elevation-prominent);
}
/* 与 DSH 自带反馈弹窗同宽（FeedbackDialog.module.css 的 min(488px, 100%)）。 */
.gu-modal-feedback { width: min(488px, 100%); gap: 16px; }
/* 表单/回执都没有 description：header 与 body 之间只留 16，不再叠 20+20 的空档 */
.gu-modal-feedback .gu-modal-header { padding-bottom: 0; }
.gu-modal-feedback .gu-modal-body { margin-top: 0; }
/* 回执态：比表单窄，内容居中 */
.gu-modal-feedback-receipt { width: min(400px, 100%); }
.gu-modal-feedback-receipt .gu-modal-header { padding-bottom: 0; }
.gu-modal-feedback-receipt .gu-modal-body { margin-top: 0; padding-bottom: 8px; }
/* 原生反馈的提交按钮：整宽 44、16 圆角、14/500。 */
.gu-feedback-submit { width: 100%; height: 44px; border-radius: var(--dsw-radius-lg); font-size: 14px; font-weight: 500; }
.gu-modal-header {
  display: flex; align-items: center; justify-content: space-between;
  gap: 8px; padding: 22px 14px 12px 24px;
}
.gu-modal-title {
  margin: 0; font-size: 16px; line-height: 24px; font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.gu-modal-close {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; border: none; border-radius: var(--dsw-radius-sm);
  background: transparent; cursor: pointer; color: var(--dsw-alias-label-secondary);
}
.gu-modal-close:hover { background: var(--dsw-alias-interactive-bg-hover); }
.gu-modal-description {
  margin: 0; padding: 0 24px; font-size: 14px; line-height: 22px;
  font-weight: 400; color: var(--dsw-alias-label-primary);
}
.gu-modal-body {
  display: flex; flex-direction: column; min-width: 0; min-height: 0;
  margin-top: 20px; padding: 0 24px; overflow-y: auto;
}
.gu-modal-footer {
  display: flex; align-items: center; justify-content: flex-end;
  gap: 8px; padding: 0 24px;
}

/* 左侧 issue 会话行：hover/焦点显示删除；触屏常显 */
.gu-chat-conv:hover { background: var(--dsw-alias-bg-layer-2); }
.gu-chat-conv-open:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset: 2px;
  border-radius: var(--dsw-radius-sm);
}
.gu-chat-conv .gu-chat-conv-delete { opacity: 0; }
.gu-chat-conv:hover .gu-chat-conv-delete,
.gu-chat-conv:focus-within .gu-chat-conv-delete { opacity: 1; }
@media (hover: none) {
  .gu-chat-conv .gu-chat-conv-delete { opacity: 1; }
}

/* 粗指针（触屏）输入控件至少 16px，避免 iOS 自动缩放 */
@media (pointer: coarse) {
  .gu-chat-input, .gu-chat-search, .gu-select { font-size: 16px; }
}

/* 聊天输入聚焦：用 host 的 focus ring token，不自造阴影 */
.gu-chat-input:focus,
.gu-chat-search:focus {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);
  outline-offset: 1px;
  border-color: var(--dsw-focus-ring-color);
}

@media (prefers-reduced-motion: reduce) {
  .gu-seg-indicator, .gu-seg-tab { transition: none; }
  .gu-dot-spinner-motion, .gu-dot-arc { animation: none; }
}`