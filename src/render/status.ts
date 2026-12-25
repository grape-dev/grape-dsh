/**
 * 状态类渲染函数。
 * 用于 task status / issue status / wait_task 工具；
 * 以及 dashboard 渲染（嵌套对象字段展平：files 文件摘要 / meta 关键字段，Issue #88）。
 */

import type { GrapeEvent } from '../types.js'
import { statusIcon, truncate, formatDuration, extractStr } from './helpers.js'

/** 任务状态摘要 */
export function renderTaskStatus(data: unknown): string {
  const event = data as GrapeEvent
  if (!event || typeof event !== 'object') return String(data)

  const icon = statusIcon(event.status)
  const status = event.status || 'unknown'
  const agent = event.agent_type || '-'
  const seq = event.seq
  const duration = event.duration != null ? formatDuration(event.duration) : '-'
  const summary = truncate(event.summary || event.title, 100)

  let result = `${icon} ${status} | agent=${agent} | seq=${seq} | ${duration}`
  if (summary) result += `\n${summary}`
  return result
}

const HOST_PUSH_EXTRA_KEYS = new Set(['expires_at', 'checked_at'])

function isHostPushField(key: string): boolean {
  const normalized = key.toLowerCase()
  return /(^|_)(host|push)($|_)/.test(normalized) || HOST_PUSH_EXTRA_KEYS.has(normalized)
}

/** 对象字段展平深度上限（防深层嵌套把工具输出撑爆） */
const OBJECT_FLATTEN_MAX_DEPTH = 2
/** 单文件正文摘要长度上限 */
const FILE_SUMMARY_MAX = 100

/** meta 关键字段优先展示顺序（Issue #88 验收项） */
const META_PRIORITY_KEYS = ['degraded', 'last_updated', 'engine_version', 'note']

/** 从文件正文提取单行摘要：优先首个正文行（跳标题/引用/代码围栏），无正文则回退标题 */
export function summarizeFileContent(content: string, max: number = FILE_SUMMARY_MAX): string {
  const lines = content.split(/\r?\n/)
  let heading = ''
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (/^#{1,6}\s/.test(line)) {
      if (!heading) heading = line.replace(/^#{1,6}\s+/, '')
      continue
    }
    if (line.startsWith('>') || line.startsWith('```')) continue
    const plain = line.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim()
    return truncate(plain, max)
  }
  const title = heading.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim()
  return title ? truncate(title, max) : ''
}

/** 标量值 → 单行文本；非标量返回 null */
function formatScalar(value: unknown): string | null {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (typeof value === 'string') return value
  return null
}

/** 对象内单个字段 → 点号路径行（key.sub: value），嵌套按深度上限处理 */
function renderNestedEntry(prefix: string, key: string, value: unknown, lines: string[], depth: number): void {
  const path = `${prefix}.${key}`
  if (value == null) {
    if (isHostPushField(key)) lines.push(`  ${path}: 平台无数据`)
    return
  }
  const scalar = formatScalar(value)
  if (scalar !== null) {
    lines.push(`  ${path}: ${scalar}`)
    return
  }
  if (Array.isArray(value)) {
    lines.push(`  ${path}: ${value.length} 项`)
    return
  }
  if (typeof value === 'object') {
    if (depth < OBJECT_FLATTEN_MAX_DEPTH) {
      flattenObject(path, value as Record<string, unknown>, lines, depth + 1)
    } else {
      lines.push(`  ${path}: (嵌套对象)`)
    }
  }
}

/** 通用对象展平：逐字段输出点号路径，空对象输出占位行 */
function flattenObject(prefix: string, obj: Record<string, unknown>, lines: string[], depth: number): void {
  const before = lines.length
  for (const [key, value] of Object.entries(obj)) {
    renderNestedEntry(prefix, key, value, lines, depth)
  }
  if (lines.length === before) lines.push(`  ${prefix}: (无字段)`)
}

/** files 对象：逐文件输出文件名 + 正文摘要（Issue #88） */
function renderFilesObject(obj: Record<string, unknown>, lines: string[]): void {
  const entries = Object.entries(obj)
  if (entries.length === 0) {
    lines.push('  files: (无文件)')
    return
  }
  lines.push(`  files: ${entries.length} 个文件`)
  for (const [name, content] of entries) {
    let summary: string
    if (typeof content === 'string') {
      summary = summarizeFileContent(content)
    } else if (content && typeof content === 'object') {
      summary = Array.isArray(content)
        ? `${content.length} 项`
        : truncate(JSON.stringify(content), FILE_SUMMARY_MAX)
    } else if (content == null) {
      summary = '-'
    } else {
      summary = String(content)
    }
    lines.push(`    - ${name}: ${summary || '(空)'}`)
  }
}

/** meta 对象：关键字段（degraded/last_updated/engine_version/note）优先，其余展平 */
function renderMetaObject(obj: Record<string, unknown>, lines: string[]): void {
  const keys = Object.keys(obj)
  if (keys.length === 0) {
    lines.push('  meta: (无字段)')
    return
  }
  const ordered = [
    ...META_PRIORITY_KEYS.filter((k) => k in obj),
    ...keys.filter((k) => !META_PRIORITY_KEYS.includes(k)),
  ]
  for (const key of ordered) {
    renderNestedEntry('meta', key, obj[key], lines, 1)
  }
}

/** Dashboard 摘要 */
export function renderDashboard(data: unknown): string {
  if (data == null || typeof data !== 'object' || Array.isArray(data)) return '(无数据)'
  const obj = data as Record<string, unknown>

  const lines: string[] = []
  for (const [key, value] of Object.entries(obj)) {
    if (value == null) {
      if (isHostPushField(key)) lines.push(`  ${key}: 平台无数据`)
      continue
    }
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase()
      const missing = normalized === '' || normalized === 'unknown'
      const displayed = isHostPushField(key) && missing ? '平台无数据' : value
      lines.push(`  ${key}: ${displayed}`)
      continue
    }
    const scalar = formatScalar(value)
    if (scalar !== null) {
      lines.push(`  ${key}: ${scalar}`)
      continue
    }
    if (Array.isArray(value)) {
      lines.push(`  ${key}: ${value.length} 项`)
      continue
    }
    if (typeof value === 'object') {
      const target = value as Record<string, unknown>
      if (key === 'files') {
        renderFilesObject(target, lines)
      } else if (key === 'meta') {
        renderMetaObject(target, lines)
      } else {
        flattenObject(key, target, lines, 1)
      }
    }
  }
  if (lines.length === 0) return '(无数据)'
  return lines.join('\n')
}

/** Issue 状态摘要（轻量） */
export function renderIssueStatus(data: unknown): string {
  const obj = data as Record<string, unknown>
  if (!obj || typeof obj !== 'object') return String(data)

  const status = extractStr(obj, 'status') || extractStr(obj, 'task_status') || '-'
  const stage = extractStr(obj, 'stage') || '-'
  const num = extractStr(obj, 'number') || extractStr(obj, 'issue_number') || '?'

  return `${statusIcon(status)} ${status} | 阶段: ${stage} | #${num}`
}