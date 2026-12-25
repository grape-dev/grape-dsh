/**
 * 面板共享样式基元（P2）。
 *
 * 目的：Focus / Browse / Machine 三块面板的「卡片 / 行 / 标题 / 元信息」不再各写一套，
 * 统一到 host 管理页（Plugin Manager）的几何口径：
 *   · 卡片：0.5px 发丝描边 + `--dsw-radius-lg`(16) + 12/14 内边距 + 8 间距
 *   · 行：13px / 20px 行高
 *   · 标题：14px / 22px / 600
 *
 * 只放样式常量，不引入运行时依赖；颜色一律 `--dsw-*` token。
 */
import type { CSSProperties } from 'react'

/** 卡片外框（内容自带 padding 时传 `padding: 0` 覆盖） */
export const PANEL_CARD: CSSProperties = {
  border: '0.5px solid var(--dsw-alias-border-l3)',
  borderRadius: 'var(--dsw-radius-lg)',
  padding: '12px 14px',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
}

/** 键值行（左标签 / 右值） */
export const PANEL_ROW: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  fontSize: 13,
  lineHeight: '20px',
}

/** 卡片标题 / 区块标题 */
export const PANEL_TITLE: CSSProperties = {
  fontSize: 14,
  lineHeight: '22px',
  fontWeight: 600,
}

/** 次要说明 / meta */
export const PANEL_META: CSSProperties = {
  fontSize: 12,
  lineHeight: '18px',
  color: 'var(--dsw-alias-label-tertiary)',
}