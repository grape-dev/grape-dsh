import test from 'node:test'
import assert from 'node:assert/strict'

import { renderDashboard } from '../lib/render/status.js'
import { createDashboardTools } from '../lib/tools/dashboard.js'
import { createRepoTools } from '../lib/tools/repos.js'

const dashboardFixture = {
  repo: 'gitcode:grape-dev/grape-dsh',
  role: 'Member',
  dev_scene: 'custom-9b64fb7f',
  metrics: { total_issues: 81 },
  _scenes: [{ id: 'custom-9b64fb7f' }],
  scene_nodes: [{ tag: 'vod' }, { tag: 'issue' }, { tag: 'coding' }, { tag: 'qa' }, { tag: 'sre' }],
  host_status: '',
  push_credential_health: 'unknown',
  expires_at: '',
  checked_at: '',
  webhook_state: 'ok',
  host_step: '',
  host_error: '',
}

test('renderDashboard：空/unknown 的 host/push 字段标注平台无数据，不虚构', () => {
  const text = renderDashboard(dashboardFixture)
  for (const key of [
    'host_status', 'push_credential_health', 'expires_at',
    'checked_at', 'host_step', 'host_error',
  ]) {
    assert.match(text, new RegExp(`${key}: 平台无数据`), `${key} 应标注平台无数据`)
  }
  assert.match(text, /webhook_state: ok/)
  assert.match(text, /repo: gitcode:grape-dev\/grape-dsh/)
  assert.match(text, /scene_nodes: 5 项/)
  assert.doesNotMatch(text, /host_status:\s*$/m)
})

test('renderDashboard：大写 UNKNOWN 与 null 的 host/push 字段同样标注平台无数据', () => {
  const text = renderDashboard({
    host_status: 'UNKNOWN',
    push_state: '',
    host_error: null,
  })
  assert.match(text, /host_status: 平台无数据/)
  assert.match(text, /push_state: 平台无数据/)
  assert.match(text, /host_error: 平台无数据/)
})

test('grape_get_repo_dashboard：CLI 原始 dashboard repo 信封 → 工具渲染标注平台无数据', () => {
  const tool = createDashboardTools({}).find((t) => t.name === 'grape_get_repo_dashboard')
  assert.ok(tool, 'grape_get_repo_dashboard 应注册')
  const rendered = tool.output.render({ owner: 'grape-dev', repo: 'grape-dsh' }, dashboardFixture)
  assert.equal(rendered.length, 1)
  assert.match(rendered[0].text, /push_credential_health: 平台无数据/)
  assert.match(rendered[0].text, /scene_nodes: 5 项/)
})

test('renderDashboard：缺省/非对象数据返回可读结果不崩溃', () => {
  assert.equal(renderDashboard({}), '(无数据)')
  assert.equal(typeof renderDashboard(null), 'string')
  assert.equal(typeof renderDashboard(undefined), 'string')
  assert.equal(typeof renderDashboard([]), 'string')
})

// 真实 grape repos project info --json-out 形状（Issue #88）
const projectInfoFixture = {
  repo_key: 'gitcode:grape-dev/grape-dsh',
  files: {
    'project-capabilities.md': '# Project Capabilities: grape-dev/grape-dsh\n\n' +
      '> Last updated: 2026-12-25T09:33:15.460318+08:00\n\n' +
      '## Tech Stack\n**Exploration: tech stack dependencies**\n\n' +
      'Found 69 symbols across 4 files.\n' + 'x'.repeat(600) + '\n',
    'project-graph.md': '# Project Graph: grape-dev/grape-dsh\n\n' +
      '## Architecture Overview\n**Exploration: main entry point application startup**\n',
    '.metadata.json': '{"last_updated": "2026-12-25T09:33:15.460318+08:00", "graph_version": 2, "engine_version": "1.5.0"}',
  },
  meta: {
    last_updated: '2026-12-25T09:33:15.460318+08:00',
    graph_version: 2,
    engine_version: '1.5.0',
    last_commit_sha: '4b940b0fcfc3bb534e74b0d2941a95c15831acb1',
    branches_analyzed: ['main', 'dev-zrr', 'feat/issue-88'],
    default_branch: 'main',
    degraded: true,
    note: '引擎降级：codegraph 不可用',
    baseline_kind: 'code',
    build_ms: 14186,
    sections_char_counts: { graph_arch: 100, caps_tech: 200 },
  },
}

test('renderDashboard：project_info 嵌套对象 files 输出文件名与正文摘要，不再只剩 repo_key', () => {
  const text = renderDashboard(projectInfoFixture)
  assert.match(text, /repo_key: gitcode:grape-dev\/grape-dsh/)
  // files 逐文件：文件名 + 截断摘要（取正文首个非标题行）
  assert.match(text, /- project-capabilities\.md: Exploration: tech stack dependencies/)
  assert.match(text, /- project-graph\.md: Exploration: main entry point application startup/)
  assert.match(text, /- \.metadata\.json: \{"last_updated"/)
  assert.match(text, /files: 3 个文件/)
  // 摘要截断，不整段输出正文（600 个 x 不得整段出现）
  assert.doesNotMatch(text, /x{200,}/)
  assert.ok(text.length < 2000, `输出应受控，实际 ${text.length}`)
})

test('renderDashboard：project_info meta 关键字段展平，degraded=true 显式可见且保留 note', () => {
  const text = renderDashboard(projectInfoFixture)
  assert.match(text, /meta\.degraded: true/)
  assert.match(text, /meta\.last_updated: 2026-12-25T09:33:15\.460318\+08:00/)
  assert.match(text, /meta\.engine_version: 1\.5\.0/)
  assert.match(text, /meta\.note: 引擎降级：codegraph 不可用/)
  assert.match(text, /meta\.graph_version: 2/)
  assert.match(text, /meta\.last_commit_sha: 4b940b0fcfc3bb534e74b0d2941a95c15831acb1/)
  assert.match(text, /meta\.branches_analyzed: 3 项/)
  assert.match(text, /meta\.sections_char_counts\.graph_arch: 100/)
})

test('renderDashboard：degraded=false 同样显式输出，不误报降级', () => {
  const text = renderDashboard({
    repo_key: 'gitcode:grape-dev/grape-dsh',
    meta: { degraded: false, last_updated: 't', engine_version: '1.5.0', note: '' },
  })
  assert.match(text, /meta\.degraded: false/)
  assert.doesNotMatch(text, /meta\.degraded: true/)
})

test('renderDashboard：其他普通对象字段（如 metrics）展平输出，既有标量/数组/平台无数据行为保持', () => {
  const text = renderDashboard({
    metrics: { total_issues: 81, nested: { open: 3 } },
    empty_obj: {},
    scene_nodes: [{ tag: 'vod' }, { tag: 'qa' }],
    host_status: '',
  })
  assert.match(text, /metrics\.total_issues: 81/)
  assert.match(text, /metrics\.nested\.open: 3/)
  assert.match(text, /empty_obj: \(无字段\)/)
  assert.match(text, /scene_nodes: 2 项/)
  assert.match(text, /host_status: 平台无数据/)
})

test('grape_get_repo_project_info：工具输出渲染包含 files 摘要与 meta 关键字段', () => {
  const tool = createRepoTools({}).find((t) => t.name === 'grape_get_repo_project_info')
  assert.ok(tool, 'grape_get_repo_project_info 应注册')
  const rendered = tool.output.render({ owner: 'grape-dev', repo: 'grape-dsh' }, projectInfoFixture)
  assert.equal(rendered.length, 1)
  assert.match(rendered[0].text, /files: 3 个文件/)
  assert.match(rendered[0].text, /project-capabilities\.md: Exploration: tech stack dependencies/)
  assert.match(rendered[0].text, /meta\.degraded: true/)
  assert.match(rendered[0].text, /meta\.engine_version: 1\.5\.0/)
})