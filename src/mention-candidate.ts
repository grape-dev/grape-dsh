/**
 * `@` 引用候选行的展示文案（Issue #81）。
 *
 * 状态文案统一走 `status-label.ts` 的唯一词汇源：未识别状态兜底「未知状态」，
 * 不再在 client 侧维护第二套中文映射或把英文原样透传。
 */
import { statusLabel } from './status-label.js'

function rawStatus(v: unknown): string {
  return typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : ''
}

/** 候选行显示的状态中文；状态缺失返回空串（不额外显示「未知状态」） */
export function mentionStatusText(status: unknown): string {
  const raw = rawStatus(status)
  return raw ? statusLabel(raw) : ''
}

/** 候选行描述：`owner/repo · 状态`（缺字段自动省略） */
export function mentionDescription(owner: unknown, repo: unknown, status: unknown): string {
  const o = typeof owner === 'string' ? owner : ''
  const r = typeof repo === 'string' ? repo : ''
  return [o ? `${o}/${r}` : '', mentionStatusText(status)].filter(Boolean).join(' · ')
}
