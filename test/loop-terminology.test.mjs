import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

import { renderIssueDetail, renderIssueTable, renderSceneTable } from '../lib/render/tables.js'
import { createPipelineTools } from '../lib/tools/pipeline.js'
import { createRepoTools } from '../lib/tools/repos.js'
import { createIssueTools } from '../lib/tools/issues.js'

const scene = {
  scene_id: 'default',
  name: 'default',
  display_name: 'Default Pipeline',
  version: 'v1',
  skills: ['vod', 'issue'],
  repo_count: 2,
}

test('场景表格使用 Loop 术语', () => {
  const empty = renderSceneTable({ scenes: [] })
  assert.equal(empty, '没有找到 Loop')

  const table = renderSceneTable({ scenes: [scene] })
  assert.match(table, /共 1 个 Loop$/)
  assert.doesNotMatch(table, /场景/)
})

test('Issue 表格与详情列名使用 Loop', () => {
  const issue = { number: 7, title: 'demo', scene_name: 'default', stage: 'coding' }
  const table = renderIssueTable({ issues: [issue] })
  assert.match(table, /\| # \| 标题 \| Loop \| 阶段 \|/)
  assert.doesNotMatch(table, /场景/)

  const detail = renderIssueDetail(issue)
  assert.match(detail, /Loop: default/)
  assert.doesNotMatch(detail, /场景/)
})

test('中英 locale 使用 Loop 术语', () => {
  const zh = JSON.parse(readFileSync(new URL('../locale/zh.json', import.meta.url), 'utf8'))
  const en = JSON.parse(readFileSync(new URL('../locale/en.json', import.meta.url), 'utf8'))
  assert.match(zh.meta.description, /Loop 管理/)
  assert.doesNotMatch(zh.meta.description, /场景/)
  assert.match(en.meta.description, /loops/)
  assert.doesNotMatch(en.meta.description, /\bscenes\b/)
})

test('流水线工具描述使用 Loop 术语', () => {
  const tools = createPipelineTools({})
  const byName = new Map(tools.map(t => [String(t.name), String(t.description)]))

  const info = byName.get('grape_get_pipeline_info')
  assert.ok(info, 'grape_get_pipeline_info 应注册')
  assert.match(info, /Returns loop name/)
  assert.doesNotMatch(info, /scene/i)

  const roadmap = byName.get('grape_get_pipeline_roadmap')
  assert.ok(roadmap, 'grape_get_pipeline_roadmap 应注册')
  assert.match(roadmap, /Shows the loop's node chain/)
  assert.doesNotMatch(roadmap, /scene/i)
})

test('机器接入面板文案使用 Loop 术语', () => {
  const src = readFileSync(new URL('../src/client/GrapeMachinePanel.tsx', import.meta.url), 'utf8')
  assert.match(src, /流水线可以按 Loop 把任务路由到本机引擎/)
  assert.doesNotMatch(src, /按场景/)
})

test('仓库/Issue 工具描述使用 Loop 术语（参数名不变）', () => {
  const repoInfo = createRepoTools({}).find(t => t.name === 'grape_get_repo_project_info')
  assert.ok(repoInfo, 'grape_get_repo_project_info 应注册')
  assert.match(String(repoInfo.description), /knowledge, loop, and project metadata/)
  assert.doesNotMatch(String(repoInfo.description), /scene/i)

  const createIssue = createIssueTools({}).find(t => t.name === 'grape_create_issue')
  assert.ok(createIssue, 'grape_create_issue 应注册')
  const sceneIdParam = createIssue.parameters.properties.scene_id
  assert.ok(sceneIdParam, '参数名 scene_id 必须保留（协议不变）')
  assert.match(String(sceneIdParam.description), /Loop to use/)
  assert.doesNotMatch(String(sceneIdParam.description), /Scene/)
})

test('src/tools 全量工具描述无 scene/场景 产品词残留', async () => {
  const toolsDir = new URL('../lib/tools/', import.meta.url)
  const scanned = []

  for (const file of readdirSync(toolsDir).sort()) {
    if (!file.endsWith('.js')) continue
    const mod = await import(new URL(file, toolsDir))
    for (const [exportName, factory] of Object.entries(mod)) {
      if (!exportName.startsWith('create') || typeof factory !== 'function') continue
      for (const tool of factory({})) {
        const texts = [['description', String(tool.description ?? '')]]
        const props = tool.parameters?.properties ?? {}
        for (const [param, spec] of Object.entries(props)) {
          texts.push([`parameters.${param}.description`, String(spec?.description ?? '')])
        }
        for (const [where, text] of texts) {
          scanned.push(text)
          assert.doesNotMatch(text, /场景/, `${file}#${tool.name} ${where} 残留「场景」：${text}`)
          assert.doesNotMatch(text, /\bscene\b/i, `${file}#${tool.name} ${where} 残留 scene 产品词：${text}`)
        }
      }
    }
  }

  // 兜底：确认扫描确实覆盖到全部工具工厂（防目录/导出变化导致断言空跑）
  assert.ok(scanned.length > 60, `应扫描到全部工具描述，实际仅 ${scanned.length} 条`)
})