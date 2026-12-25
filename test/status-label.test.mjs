import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import {
  STATUS_LABEL,
  STATUS_MAP,
  STATUS_NUM_MAP,
  STATUS_UNKNOWN_LABEL,
  statusLabel,
  statusLabelTitle,
  statusNumLabel,
  statusNumTone,
  statusTone,
} from '../lib/status-label.js'
import { statusNumText, statusToNum } from '../lib/focus.js'
import { nodeStatusLabel } from '../lib/pipeline-model.js'
import { mentionDescription, mentionStatusText } from '../lib/mention-candidate.js'

test('别名与数字码/主值共用同一标签（单一词汇源，不再各叫各的）', () => {
  for (const [alias, num] of [['active', 1], ['processing', 1], ['takeover', 1], ['in_progress', 1], ['awaiting_input', 0], ['queued', 0], ['done', 2], ['error', 3], ['canceled', 4]]) {
    assert.equal(statusLabel(alias), statusNumLabel(num), `${alias} 必须与数字码 ${num} 共用同一标签`)
    assert.equal(statusToNum(alias), num, `${alias} 的数字映射必须由同一词汇表派生`)
  }
  assert.equal(STATUS_LABEL.takeover, statusLabel('takeover'))
})

test('known statuses keep their labels and unknown values fall back to 未知状态', () => {
  assert.equal(statusLabel('cancelled'), '已取消')
  assert.equal(statusLabel('active'), statusNumLabel(1))
  assert.equal(statusLabel('pending_review'), '待审核')
  assert.equal(statusLabel('awaiting_input'), statusNumLabel(0))
  assert.equal(statusLabel('weird_new_status'), STATUS_UNKNOWN_LABEL)
  assert.equal(STATUS_UNKNOWN_LABEL, '未知状态')
  assert.equal(statusLabelTitle('weird_new_status'), 'weird_new_status', '原文保留给 title 排查')
  assert.equal(statusLabelTitle('pending_review'), '')
  assert.equal(statusLabel(''), STATUS_UNKNOWN_LABEL)
})

test('STATUS_MAP 显式对照表包含字符串 + 阶段 + tone；STATUS_LABEL 兼容导出同源', () => {
  for (const word of [
    'active', 'processing', 'pending', 'running', 'awaiting_input',
    'pending_review', 'completed', 'cancelled', 'failed', 'takeover',
  ]) {
    const entry = STATUS_MAP[word]
    assert.ok(entry, `STATUS_MAP 应显式收录 ${word}`)
    assert.ok(entry.label, `${word} 应有中文标签`)
    assert.ok(entry.phase, `${word} 应有生命周期阶段`)
    assert.ok(entry.tone, `${word} 应有 tone`)
    assert.equal(STATUS_LABEL[word], entry.label, 'STATUS_LABEL 必须与 STATUS_MAP 同源')
    assert.equal(statusNumLabel(statusToNum(word)), entry.label, `${word} 的字符串标签必须与数字码标签同源`)
  }
})

test('STATUS_MAP 全部词条都满足 statusNumLabel(statusToNum(word)) 同源（含历史别名）', () => {
  for (const [word, entry] of Object.entries(STATUS_MAP)) {
    assert.equal(statusNumLabel(statusToNum(word)), entry.label, `${word} 字符串/数字标签漂移`)
    assert.equal(STATUS_NUM_MAP[entry.num].label, entry.label, `${word} 的数字码条目未指向同一 entry`)
  }
})

test('mention 候选描述复用唯一词汇源：未知值兜底「未知状态」，不再原样透传英文', () => {
  assert.equal(mentionStatusText('active'), statusLabel('active'))
  assert.equal(mentionStatusText('weird_new_status'), STATUS_UNKNOWN_LABEL)
  assert.equal(mentionStatusText(''), '')
  assert.equal(mentionDescription('o', 'r', 'weird_new_status'), `o/r · ${STATUS_UNKNOWN_LABEL}`)
  assert.equal(mentionDescription('o', 'r', 'processing'), `o/r · ${statusLabel('processing')}`)
  assert.equal(mentionDescription('o', 'r', ''), 'o/r')
})

test('status_num 0–6 显式对照，数字码与字符串码同标签（消除运行中/进行中并存）', () => {
  const pairs = [
    [0, 'pending'],
    [1, 'running'],
    [2, 'completed'],
    [3, 'failed'],
    [4, 'cancelled'],
    [5, 'skipped'],
    [6, 'pending_review'],
  ]
  for (const [num, word] of pairs) {
    assert.equal(statusNumLabel(num), statusLabel(word), `${num} 与 ${word} 必须共用同一个词汇源`)
    assert.equal(statusNumText(num), statusNumLabel(num), 'focus.statusNumText 必须委托统一词汇源')
    assert.equal(nodeStatusLabel(num), statusNumLabel(num), 'pipeline-model 节点标签必须委托统一词汇源')
    assert.equal(statusLabel(word), statusNumLabel(num))
  }
  assert.equal(statusNumLabel(9), STATUS_UNKNOWN_LABEL, '未知数字码稳定兜底')
  assert.equal(statusNumText(99), STATUS_UNKNOWN_LABEL)
})

test('statusToNum：字符串向数字映射与词汇源一致，未知回 0', () => {
  assert.equal(statusToNum('pending_review'), 6)
  assert.equal(statusToNum('running'), 1)
  assert.equal(statusToNum('completed'), 2)
  assert.equal(statusToNum('unknown_future_status'), 0)
})
test('UI 色调由唯一状态词汇源派生：别名/数字码/未知值口径一致', () => {
  assert.equal(statusTone('awaiting_input'), 'quiet', 'awaiting_input 与数字码 0 同源（不再单独 warning）')
  assert.equal(statusTone('pending_review'), 'warning', '待审核 tone 由词汇源给出')
  assert.equal(statusTone('takeover'), 'info', 'takeover 别名 tone 由词汇源给出')
  assert.equal(statusTone('active'), STATUS_NUM_MAP[1].tone)
  assert.equal(statusTone('weird_new_status'), 'neutral')
  for (const [num, entry] of Object.entries(STATUS_NUM_MAP)) {
    assert.equal(statusNumTone(Number(num)), entry.tone, `数字码 ${num} 的 tone 必须与 STATUS_NUM_MAP 同源`)
  }
  assert.equal(statusNumTone(99), 'neutral', '未知数字码稳定兜底')
})

test('UI 面板消费 status-label 色调查询，不再维护第二份状态色调映射（源码补充）', () => {
  const browse = readFileSync(new URL('../src/client/GrapeBrowsePanel.tsx', import.meta.url), 'utf8')
  const focus = readFileSync(new URL('../src/client/GrapeFocusPanel.tsx', import.meta.url), 'utf8')
  assert.match(browse, /statusTone\(status\)/, '资源浏览按字符串状态取色调必须委托词汇源')
  assert.match(browse, /statusNumTone\(pipeView\.overallCode\)/, '资源浏览整体状态色调必须委托词汇源')
  assert.doesNotMatch(browse, /TONE_BY_STATUS|TONE_BY_CODE/, '资源浏览不得保留第二份状态色调表')
  assert.match(focus, /statusNumTone\(node\.status\)/, '节点标签色调必须委托词汇源')
  assert.match(focus, /statusNumTone\(focus\.overallCode/, '整体状态色调必须委托词汇源')
  assert.doesNotMatch(focus, /STATUS_TONE/, '实时面板不得保留第二份状态色调表')
})
