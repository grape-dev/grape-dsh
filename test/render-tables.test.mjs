import test from 'node:test'
import assert from 'node:assert/strict'

import { renderSceneTable } from '../lib/render/tables.js'
import { createSceneTools } from '../lib/tools/scenes.js'

const scenesFixture = {
  total: 2,
  scenes: [
    {
      id: 'default',
      scene_id: 'default',
      name: 'default',
      display_name: '通用开发',
      version: 'v1',
      skills: ['vod', 'issue'],
      repo_count: 2,
      pipeline: {
        name: '通用开发',
        nodes: [
          { id: 'vod', tag: 'vod', skill: 'vod-cli', next: 'issue' },
          { id: 'issue', tag: 'issue', skill: 'issue-cli', next: 'coding' },
          { id: 'coding', tag: 'coding', skill: 'coding-cli', next: 'qa' },
          { id: 'qa', tag: 'qa', skill: 'qa-cli', next: 'sre' },
          { id: 'sre', tag: 'sre', skill: 'cloud-deploy', next: 'done' },
        ],
      },
    },
    {
      scene_id: 'legacy-nodes',
      name: 'legacy-nodes',
      display_name: '兼容 nodes',
      version: 'v2',
      nodes: [{ tag: 'vod' }, { tag: 'issue' }],
      repo_count: 1,
    },
  ],
}

test('renderSceneTable：节点数取 scenes[].pipeline.nodes 长度（报告仓库=5），不再用 skills', () => {
  const table = renderSceneTable(scenesFixture)
  assert.match(table, /\| default \| 通用开发 \| v1 \| 5 \| 2 \|/)
  assert.doesNotMatch(table, /\| default \| 通用开发 \| v1 \| 2 \|/)
})

test('renderSceneTable：兼容 scenes[].nodes 字段', () => {
  const table = renderSceneTable(scenesFixture)
  assert.match(table, /\| legacy-nodes \| 兼容 nodes \| v2 \| 2 \| 1 \|/)
})

test('renderSceneTable：只有 skills 没有 nodes 时节点数为 0（技能数不冒充节点数）', () => {
  const table = renderSceneTable({
    scenes: [{ name: 'skills-only', display_name: '仅技能', version: 'v1', skills: ['a', 'b', 'c'], repo_count: 1 }],
  })
  assert.match(table, /\| skills-only \| 仅技能 \| v1 \| 0 \| 1 \|/)
})

test('grape_list_scenes_for_repo：CLI 原始 pipeline.nodes 信封 → 工具渲染节点数一致', () => {
  const tool = createSceneTools({}).find((t) => t.name === 'grape_list_scenes_for_repo')
  assert.ok(tool, 'grape_list_scenes_for_repo 应注册')
  const rendered = tool.output.render({ owner: 'grape-dev', repo: 'grape-dsh' }, scenesFixture)
  assert.equal(rendered.length, 1)
  assert.match(rendered[0].text, /\| default \| 通用开发 \| v1 \| 5 \| 2 \|/)
})

test('renderSceneTable：缺省 pipeline/nodes 输出 0，不崩溃', () => {
  const table = renderSceneTable({
    scenes: [{ name: 'empty', display_name: '空场景', repo_count: 0 }],
  })
  assert.match(table, /\| empty \| 空场景 \| - \| 0 \| 0 \|/)
  assert.equal(renderSceneTable({ scenes: [] }), '没有找到 Loop')
})