/**
 * 动作确认行的编号展示（Issue #39 复审 Optional）。
 *
 * `renderActionConfirm` 原先用 `extractNum`（`parseInt`）取编号，Gitee 字母数字编号
 * `IKXR3B` 会被 parseInt 成 `NaN` → 0 → 整段编号消失，确认行只剩「✅ 创建 Issue 完成」。
 * 编号本身是字符串后，展示层也必须按字符串取值，且仍拒绝 `"0"` 占位与非法形态。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { renderActionConfirm, renderSceneDetail } from '../lib/render/action.js'
import { createSceneTools } from '../lib/tools/scenes.js'

const sceneDetailFixture = {
  id: 'default',
  name: '通用开发',
  display_name: '通用开发',
  scene_type: 'standard',
  nodes: [
    { id: 'vod', tag: 'vod', skill: 'vod', mode: 'emit', next: 'issue', handoff: 'a2a', skill_id: 2585, resolvable: true },
    { id: 'issue', tag: 'issue', skill: 'issue-advance', mode: 'emit', next: 'coding', handoff: 'a2a', skill_id: 2587, resolvable: true },
    { id: 'coding', tag: 'coding', skill: 'implementation', mode: 'emit', next: 'qa', handoff: 'a2a', skill_id: 2588, engine_runtime_ids: [12] },
    { id: 'qa', tag: 'qa', skill: 'pr', mode: 'emit', next: 'sre', handoff: 'a2a', skill_id: 2589 },
    { id: 'sre', tag: 'sre', skill: 'cloud-deploy', mode: 'emit', next: 'done', handoff: 'complete', skill_id: 2593, engine_runtime_uids: ['u-1'] },
  ],
  available_nodes: [
    { id: 'vod', tag: 'vod', skill: 'vod' },
    { id: 'issue', tag: 'issue', skill: 'issue-advance' },
    { id: 'coding', tag: 'coding', skill: 'implementation' },
    { id: 'qa', tag: 'qa', skill: 'pr' },
    { id: 'sre', tag: 'sre', skill: 'cloud-deploy' },
  ],
  valid_targets: ['vod', 'issue', 'coding', 'qa', 'sre'],
}

test('renderActionConfirm: 字母数字编号显示为 #编号', () => {
  assert.equal(
    renderActionConfirm({ status: 'ok', issue_number: 'IKXR3B' }, '创建 Issue 完成'),
    '✅ 创建 Issue 完成 #IKXR3B',
  )
})

test('renderActionConfirm: 数字编号（number / issue_number）照旧显示', () => {
  assert.equal(
    renderActionConfirm({ status: 'ok', number: 32 }, '创建 Issue 完成'),
    '✅ 创建 Issue 完成 #32',
  )
  assert.equal(
    renderActionConfirm({ status: 'ok', issue_number: '32' }, '创建 Issue 完成'),
    '✅ 创建 Issue 完成 #32',
  )
})

test('renderActionConfirm: "0"/空/非法编号不显示（不伪造 #0）', () => {
  for (const bad of ['0', 0, '', null, undefined, 'a b']) {
    assert.equal(
      renderActionConfirm({ status: 'ok', issue_number: bad }, '创建 Issue 完成'),
      '✅ 创建 Issue 完成',
      `编号 ${String(bad)} 不应出现在确认行`,
    )
  }
})

test('renderActionConfirm: 其余字段的展示顺序不变', () => {
  assert.equal(
    renderActionConfirm({ status: 'ok', issue_number: 'IKXR3B', seq: 7, agent: 'qa', message: 'done' }, '推进'),
    '✅ 推进 #IKXR3B seq=7 agent=qa | done',
  )
})

test('renderSceneDetail: CLI 0.3.4 原始场景详情 → 保留 display_name/nodes/available_nodes/valid_targets/scene_type', () => {
  const text = renderSceneDetail(sceneDetailFixture)
  assert.match(text, /通用开发/)
  assert.match(text, /default/)
  assert.match(text, /standard/)
  assert.match(text, /可用节点 \(5\)/)
  assert.match(text, /vod → issue → coding → qa → sre/)
  assert.match(text, /skill=vod/)
  assert.match(text, /skill=issue-advance/)
  assert.match(text, /engine=12/)
  assert.match(text, /engine=u-1/)
  assert.match(text, /next=done/)
  assert.notEqual(text, '⚠️ Loop 详情')
})

test('grape_get_scene_detail: 工具渲染走场景详情，不再落 action 确认行', () => {
  const tool = createSceneTools({}).find((t) => t.name === 'grape_get_scene_detail')
  assert.ok(tool, 'grape_get_scene_detail 应注册')
  const rendered = tool.output.render({ scene_id: 'default', repo: 'grape-dev/grape-dsh' }, sceneDetailFixture)
  assert.equal(rendered.length, 1)
  const text = rendered[0].text
  assert.match(text, /通用开发/)
  assert.match(text, /vod/)
  assert.match(text, /sre/)
  assert.doesNotMatch(text, /^⚠️ Loop 详情\s*$/)
})

test('renderSceneDetail: 缺失场景/节点与缺省列表输出可读空态不崩溃', () => {
  const empty = renderSceneDetail({})
  assert.match(empty, /Loop 详情/)
  assert.match(empty, /节点清单/)
  assert.match(empty, /无节点数据/)
  const noNodes = renderSceneDetail({ display_name: '空场景', nodes: [] })
  assert.match(noNodes, /空场景/)
  assert.match(noNodes, /无节点数据/)
  assert.equal(typeof renderSceneDetail(null), 'string')
  assert.equal(typeof renderSceneDetail(undefined), 'string')
})