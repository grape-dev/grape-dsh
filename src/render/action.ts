/**
 * 动作类渲染函数。
 * 用于 trigger/create/cancel/resume/start/host/sync/apply/terminate 等工具。
 */

import { normalizeIssueNumber } from '../issue-number.js'
import { extractStr, extractNum } from './helpers.js'

function nodeLabel(item: unknown): string {
  if (typeof item === 'string') return item
  if (typeof item === 'number') return String(item)
  if (!item || typeof item !== 'object' || Array.isArray(item)) return '?'
  const node = item as Record<string, unknown>
  return extractStr(node, 'tag') || extractStr(node, 'id') || extractStr(node, 'agent') || extractStr(node, 'skill') || '?'
}

function engineBinding(node: Record<string, unknown>): string {
  const ids = Array.isArray(node.engine_runtime_ids)
    ? node.engine_runtime_ids.filter((v) => v !== null && v !== undefined && v !== '').map((v) => String(v))
    : []
  if (ids.length > 0) return ids.join(',')
  const uids = Array.isArray(node.engine_runtime_uids)
    ? node.engine_runtime_uids.filter((v) => v !== null && v !== undefined && v !== '').map((v) => String(v))
    : []
  if (uids.length > 0) return uids.join(',')
  const selector = node.engine_selector
  if (selector && typeof selector === 'object' && !Array.isArray(selector)
    && Object.keys(selector as Record<string, unknown>).length > 0) {
    return JSON.stringify(selector)
  }
  return '-'
}

/** 场景详情 */
export function renderSceneDetail(data: unknown): string {
  if (data == null) return 'Loop 详情: (无数据)'
  if (typeof data !== 'object' || Array.isArray(data)) return String(data)
  const raw = data as Record<string, unknown>
  const nested = raw.scene
  const scene = nested && typeof nested === 'object' && !Array.isArray(nested)
    ? (nested as Record<string, unknown>)
    : raw

  const displayName = extractStr(scene, 'display_name') || extractStr(scene, 'name')
    || extractStr(scene, 'scene_id') || extractStr(scene, 'id') || '-'
  const sceneId = extractStr(scene, 'scene_id') || extractStr(scene, 'id') || '-'
  const sceneType = extractStr(scene, 'scene_type') || '-'
  const nodes = Array.isArray(scene.nodes) ? scene.nodes : []
  const availableNodes = Array.isArray(scene.available_nodes) ? scene.available_nodes : []
  const validTargets = Array.isArray(scene.valid_targets)
    ? scene.valid_targets.map(nodeLabel).filter((v) => v !== '?')
    : []

  const nodeLines = nodes.map((item) => {
    const node = item && typeof item === 'object' && !Array.isArray(item)
      ? (item as Record<string, unknown>)
      : {}
    const tag = nodeLabel(item)
    const skill = extractStr(node, 'skill') || '-'
    const next = extractStr(node, 'next') || '-'
    const bits = [`skill=${skill}`, `next=${next}`]
    const skillId = extractStr(node, 'skill_id')
    if (skillId) bits.push(`skill_id=${skillId}`)
    bits.push(`engine=${engineBinding(node)}`)
    const disabled = node.enabled === false ? ' [已禁用]' : ''
    return `- ${tag}${disabled} | ${bits.join(' | ')}`
  })
  const nodeSection = nodeLines.length > 0 ? nodeLines.join('\n') : '(无节点数据)'

  const availableTags = availableNodes.map(nodeLabel).filter((v) => v !== '?')
  const availableLine = `可用节点 (${availableNodes.length})${availableTags.length ? `: ${availableTags.join(', ')}` : ''}`
  const validLine = validTargets.length > 0 ? validTargets.join(' → ') : '-'

  return `**Loop 详情: ${displayName}**

- 场景 ID: ${sceneId}
- 类型: ${sceneType}
- 节点数: ${nodes.length}
- ${availableLine}
- 合法目标: ${validLine}

**节点清单:**
${nodeSection}`
}

/** 一行动作确认 */
export function renderActionConfirm(data: unknown, action: string): string {
  const obj = data as Record<string, unknown>
  if (!obj || typeof obj !== 'object') {
    return `✅ ${action} 完成`
  }

  const status = extractStr(obj, 'status')
  const ok = status === 'ok' || extractStr(obj, 'ok') === 'true'
  const icon = ok ? '✅' : '⚠️'

  // 尝试提取常见字段
  const seq = extractNum(obj, 'seq')
  const agent = extractStr(obj, 'agent')
  // 编号按字符串取（Gitee 字母数字 `IKXR3B` 经 parseInt 会变成 0，Issue #39）；
  // 归一仍走共享口径：`"0"` 占位/空/非法一律不展示，绝不伪造 `#0`。
  const number = normalizeIssueNumber(extractStr(obj, 'number')) || normalizeIssueNumber(extractStr(obj, 'issue_number'))
  const message = extractStr(obj, 'message')

  const parts: string[] = [icon, action]
  if (number) parts.push(`#${number}`)
  if (seq) parts.push(`seq=${seq}`)
  if (agent) parts.push(`agent=${agent}`)
  if (message) parts.push(`| ${message}`)

  return parts.join(' ')
}
