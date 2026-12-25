/**
 * Loop 工具（6 个）：
 * list_scenes / apply_scene / list_scenes_for_repo /
 * get_scene_detail / copy_scene / update_scene
 *
 * copy/update/detail 是 2026-12-02 新增（修复「失效引擎绑定」缺工具的问题）：
 *   · copy：把既有场景复制为可编辑副本（官方场景 immutable，改前必须先复制）
 *   · update：改副本的 nodes（引擎绑定就存在 nodes 的 engine 字段里）/名称/描述
 *   · detail：读单个场景全量配置（拿 nodes / engine 绑定做对照）
 * CLI 端点（grape 0.3.4 实测可用，API key 鉴权）：
 *   grape scenes copy   --scene_id X --repo o/r [--json '{...}']
 *   grape scenes update --scene_id X [--repo o/r] --json '{"name":...,"nodes":[...]}'
 *   grape scenes detail --scene_id X [--repo o/r]
 */

import type { GrapeCliConfig } from '../types.js'
import { makeToolFromConfig } from './helper.js'

export function createSceneTools(cliConfig: GrapeCliConfig): Record<string, unknown>[] {
  return [

    // 1. grape_list_scenes
    makeToolFromConfig({
      name: 'grape_list_scenes',
      description: '[Grape-unique] List all available pipeline loops (workflow types) in Grape loop market. ' +
        'Each loop defines a multi-agent pipeline (e.g. default=VOD→Issue→Coding→QA→SRE).',
      parameters: {},
      cliArgs: () => ['scenes', 'market', 'list', '--json-out'],
      renderType: 'sceneTable',
      presentCall: { title: '查询可用流水线 Loop', kind: 'search' },
    }, cliConfig),

    // 2. grape_apply_scene
    makeToolFromConfig({
      name: 'grape_apply_scene',
      description: '[Grape-unique] Apply (switch) a pipeline loop to a managed repository. ' +
        'Changes which multi-agent pipeline the repo uses.',
      parameters: {
        owner: { type: 'string', required: true, description: 'Repository owner' },
        repo: { type: 'string', required: true, description: 'Repository name' },
        scene: { type: 'string', required: true, description: 'Loop ID to apply (e.g. "default", "blog-publish")' },
      },
      cliArgs: (args) => ['scenes', 'apply', '--owner', args.owner as string, '--repo', args.repo as string, '--json', JSON.stringify({ scene_id: args.scene }), '--json-out'],
      renderType: 'action',
      actionName: 'Loop 已切换',
      presentCall: { title: '切换仓库 Loop → ${scene}', kind: 'execute' },
    }, cliConfig),

    // 3. grape_list_scenes_for_repo
    makeToolFromConfig({
      name: 'grape_list_scenes_for_repo',
      description: '[Grape-unique] List loops available for a specific repository (includes pipeline config). ' +
        'Alternative to the removed repo-level loop lookup.',
      parameters: {
        owner: { type: 'string', required: true, description: 'Repository owner' },
        repo: { type: 'string', required: true, description: 'Repository name' },
      },
      cliArgs: (args) => ['scenes', 'with', 'pipeline', '--repo', `${args.owner}/${args.repo}`, '--json-out'],
      renderType: 'sceneTable',
      presentCall: { title: '查询仓库可用 Loop ${owner}/${repo}', kind: 'search' },
    }, cliConfig),

    // 4. grape_get_scene_detail
    makeToolFromConfig({
      name: 'grape_get_scene_detail',
      description: '[Grape-unique] Get full detail of one pipeline loop (nodes, engine bindings, skills, linked repos). ' +
        'Use before grape_update_scene to inspect current `nodes` (engine bindings live there), ' +
        'and before grape_copy_scene to confirm the source loop ID.',
      parameters: {
        scene_id: { type: 'string', required: true, description: 'Loop ID to inspect' },
        repo: { type: 'string', description: 'Repository as "owner/repo" — required for user/repo-scoped loops' },
      },
      cliArgs: (args) => {
        const a = ['scenes', 'detail', '--scene_id', args.scene_id as string]
        if (args.repo) a.push('--repo', args.repo as string)
        a.push('--json-out')
        return a
      },
      renderType: 'sceneDetail',
      presentCall: { title: '查询 Loop 详情 ${scene_id}', kind: 'read' },
    }, cliConfig),

    // 5. grape_copy_scene
    makeToolFromConfig({
      name: 'grape_copy_scene',
      description: '[Grape-unique] Copy a loop into a new editable copy under a repository (POST /api/scenes/{scene_id}/copy). ' +
        'Official loops are immutable — to change engine bindings, first copy the loop with this tool, ' +
        'then edit the copy via grape_update_scene, then grape_apply_scene to switch the repo to it. ' +
        'The loop creator copies all custom-field values; other users only copy field declarations ' +
        '(values cleared, unavailable engines/skills/linked repos are dropped).',
      parameters: {
        scene_id: { type: 'string', required: true, description: 'Source loop ID to copy' },
        repo: { type: 'string', required: true, description: 'Target repository as "owner/repo" where the copy is created' },
        name: { type: 'string', description: 'Optional new loop name for the copy' },
      },
      cliArgs: (args) => {
        const body: Record<string, unknown> = {}
        if (args.name) body.name = args.name
        const a = ['scenes', 'copy', '--scene_id', args.scene_id as string, '--repo', args.repo as string]
        if (Object.keys(body).length > 0) a.push('--json', JSON.stringify(body))
        a.push('--json-out')
        return a
      },
      renderType: 'action',
      actionName: 'Loop 已复制',
      presentCall: { title: '复制 Loop ${scene_id} → ${repo}', kind: 'execute' },
    }, cliConfig),

    // 6. grape_update_scene
    makeToolFromConfig({
      name: 'grape_update_scene',
      description: '[Grape-unique] Update a user/repo-scoped loop (PUT /api/scenes/{scene_id}) — fix stale engine bindings ' +
        'by passing a corrected `nodes` array (engine bindings live in each node). Official loops are immutable and return an error. ' +
        'Workflow: grape_get_scene_detail → edit nodes/engines → grape_update_scene → grape_apply_scene. ' +
        'Only provided fields are updated (name/description/icon/linked_repos/nodes).',
      parameters: {
        scene_id: { type: 'string', required: true, description: 'Loop ID to update (must be a user/repo-scoped copy, not official)' },
        repo: { type: 'string', description: 'Repository as "owner/repo" — needed to disambiguate repo-scoped loops' },
        name: { type: 'string', description: 'New loop name' },
        description: { type: 'string', description: 'New loop description' },
        nodes: { type: 'string', description: 'Full replacement nodes array as a JSON string (from grape_get_scene_detail, edit engine bindings here)' },
        linked_repos: { type: 'string', description: 'Linked repositories (as server expects; see loop detail)' },
      },
      cliArgs: (args) => {
        const body: Record<string, unknown> = {}
        if (args.name) body.name = args.name
        if (args.description) body.description = args.description
        if (args.nodes) {
          // nodes 是 JSON 字符串入参 —— 先校验可解析，坏输入在工具层报可读错误而不是 CLI 报 Usage
          try { body.nodes = JSON.parse(args.nodes as string) }
          catch { throw new Error('nodes 参数不是合法 JSON：请传 grape_get_scene_detail 返回的 nodes 数组的 JSON 字符串') }
        }
        if (args.linked_repos) body.linked_repos = args.linked_repos
        if (Object.keys(body).length === 0) {
          throw new Error('至少提供 name / description / nodes / linked_repos 之一')
        }
        const a = ['scenes', 'update', '--scene_id', args.scene_id as string]
        if (args.repo) a.push('--repo', args.repo as string)
        a.push('--json', JSON.stringify(body), '--json-out')
        return a
      },
      renderType: 'action',
      actionName: 'Loop 已更新',
      presentCall: { title: '更新 Loop ${scene_id}', kind: 'execute' },
    }, cliConfig),

  ]
}
