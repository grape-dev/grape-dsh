/**
 * Issue 工具（13 个）：
 * list_issues / list_my_issues / get_issue_detail / create_issue /
 * cancel_issue / resume_issue / start_issue / get_issue_events /
 * list_repo_events / search /
 * upload_issue_attachment / create_issue_comment / list_issue_comments（2026-12-02 新增后 3 个）
 */

import type { ToolConfig } from './helper.js'
import type { GrapeCliConfig } from '../types.js'
import { makeToolFromConfig } from './helper.js'
import { DETAIL_TOOL_CACHE_MAX, DETAIL_TOOL_TTL_MS } from '../tool-cache.js'
import { pipelineFocus } from '../focus.js'
import { execGrape } from '../cli-client.js'

export function createIssueTools(cliConfig: GrapeCliConfig): Record<string, unknown>[] {
  return [

    // 1. grape_list_issues
    makeToolFromConfig({
      name: 'grape_list_issues',
      description: '[Grape-unique] List issues for a repository with pipeline status. ' +
        'Each issue includes agent_statuses, loop id and name, stage, and is_running.',
      parameters: {
        owner: { type: 'string', required: true, description: 'Repository owner' },
        repo: { type: 'string', required: true, description: 'Repository name' },
        status: { type: 'string', description: 'Filter: active/processing/awaiting_input/pending_review/completed' },
      },
      cliArgs: (args) => {
        const a = ['issues', 'list', '--owner', args.owner as string, '--repo', args.repo as string]
        if (args.status) a.push('--status', args.status as string)
        a.push('--json-out')
        return a
      },
      renderType: 'issueTable',
      presentCall: { title: '查询 Issue ${owner}/${repo}', kind: 'search' },
    }, cliConfig),

    // 2. grape_list_my_issues
    makeToolFromConfig({
      name: 'grape_list_my_issues',
      description: '[Grape-unique] List my issues across all repos. No need to specify owner/repo. ' +
        'Supports status filter and repo_key filter.',
      parameters: {
        status: { type: 'string', description: 'Filter: active/processing/awaiting_input/pending_review/completed' },
        repo_key: { type: 'string', description: 'Filter by repo key (e.g. gitcode:owner/repo)' },
      },
      cliArgs: (args) => {
        const a = ['issues', 'mine']
        if (args.status) a.push('--status', args.status as string)
        if (args.repo_key) a.push('--repo_key', args.repo_key as string)
        a.push('--json-out')
        return a
      },
      renderType: 'issueTable',
      presentCall: { title: '查询我的 Issue', kind: 'search' },
    }, cliConfig),

    // 3. grape_get_issue_detail
    //
    // Issue #65：详情是「AI 反复查同一条」的典型路径，原来每次都是实调
    // `issues detail --json-out`（1.0–1.5s + 一个 CLI 子进程）。这里挂 30s 短 TTL
    // LRU(50) 缓存；`fresh: true` 是显式逃生阀（要最新阶段时强制重取）。
    makeToolFromConfig({
      name: 'grape_get_issue_detail',
      description: '[Grape-unique] Get issue detail including stage, events, pipeline, and agent statuses. ' +
        'Results are cached for 30s; pass fresh=true to bypass the cache and re-fetch.',
      parameters: {
        owner: { type: 'string', required: true, description: 'Repository owner' },
        repo: { type: 'string', required: true, description: 'Repository name' },
        number: { type: 'string', required: true, description: 'Issue number' },
        fresh: {
          type: 'boolean',
          description: 'Bypass the 30s detail cache and re-fetch now (强制绕过短 TTL、立即重取)',
        },
      },
      cliArgs: (args) => ['issues', 'detail', '--owner', args.owner as string, '--repo', args.repo as string, '--number', args.number as string, '--json-out'],
      toolCache: { ttlMs: DETAIL_TOOL_TTL_MS, maxEntries: DETAIL_TOOL_CACHE_MAX, freshArg: 'fresh' },
      renderType: 'issueDetail',
      presentCall: { title: '查询 Issue 详情 ${owner}/${repo} #${number}', kind: 'read' },
    }, cliConfig),

    // 4. grape_create_issue
    makeToolFromConfig({
      name: 'grape_create_issue',
      description: '[Grape-unique] Create an issue AND automatically trigger the DevOps pipeline in one call. ' +
        'This is the PREFERRED way to create issues — do NOT use GitCode API or bash to create issues manually. ' +
        'Unlike GitCode API which only creates an empty issue, this tool: ' +
        '(1) creates the GitCode issue, (2) triggers the Grape multi-agent pipeline (VOD→Issue→Coding→QA→SRE), ' +
        '(3) returns issue_number + event_seq for pipeline tracking with grape_wait_task. ' +
        'Always use this tool when the user wants to create an issue, start a task, or begin a pipeline.',
      parameters: {
        owner: { type: 'string', required: true, description: 'Repository owner' },
        repo: { type: 'string', required: true, description: 'Repository name' },
        title: { type: 'string', required: true, description: 'Issue title' },
        description: { type: 'string', description: 'Issue description / task context' },
        scene_id: { type: 'string', description: 'Loop to use (default: repo recommended loop)' },
        assignee: { type: 'string', description: 'Assignee username' },
        is_subtask_mode: { type: 'boolean', description: 'Create as subtask (default: false)' },
      },
      cliArgs: (args) => {
        const body: Record<string, unknown> = { title: args.title }
        if (args.description) body.description = args.description
        if (args.scene_id) body.scene_id = args.scene_id
        if (args.assignee) body.assignee = args.assignee
        if (args.is_subtask_mode != null) body.is_subtask_mode = args.is_subtask_mode
        return ['issues', 'create', '--owner', args.owner as string, '--repo', args.repo as string, '--json', JSON.stringify(body), '--json-out']
      },
      renderType: 'action',
      actionName: 'Issue 已创建',
      presentCall: { title: '创建 Issue: ${title}', kind: 'execute' },
      // 焦点：创建后侧栏切到该 issue 的流水线
      focus: (args, result) => {
        const r = result as Record<string, unknown> | null
        const n = (r?.issue_number ?? r?.number ?? r?.issue_id) as string | number | undefined
        const owner = (args.owner ?? r?.owner) as string | undefined
        const repo = (args.repo ?? r?.repo) as string | undefined
        if (n === undefined || n === null || !owner || !repo) return null
        return pipelineFocus(cliConfig.baseUrl, owner, repo, n)
      },
    }, cliConfig),

    // 5. grape_cancel_issue
    makeToolFromConfig({
      name: 'grape_cancel_issue',
      description: '[Grape-unique] Cancel an issue — stops the pipeline. ' +
        'Has side effects (stops running pipeline). Use with caution.',
      parameters: {
        issue_id: { type: 'string', required: true, description: 'Issue ID (numeric, not issue_number)' },
      },
      cliArgs: (args) => ['issues', 'cancel', '--issue_id', args.issue_id as string, '--json-out'],
      renderType: 'action',
      actionName: 'Issue 已取消',
      presentCall: { title: '取消 Issue #${issue_id}', kind: 'delete' },
      // 焦点：结果里若带 owner/repo/number 则切到该 issue
      focus: (_args, result) => {
        const r = result as Record<string, unknown> | null
        const owner = r?.owner as string | undefined
        const repo = r?.repo as string | undefined
        const n = (r?.issue_number ?? r?.number) as string | number | undefined
        if (!owner || !repo || n === undefined || n === null) return null
        return pipelineFocus(cliConfig.baseUrl, owner, repo, n)
      },
    }, cliConfig),

    // 6. grape_resume_issue
    makeToolFromConfig({
      name: 'grape_resume_issue',
      description: '[Grape-unique] Resume a cancelled issue. Restarts the pipeline from where it stopped.',
      parameters: {
        issue_id: { type: 'string', required: true, description: 'Issue ID (numeric)' },
      },
      cliArgs: (args) => ['issues', 'resume', '--issue_id', args.issue_id as string, '--json-out'],
      renderType: 'action',
      actionName: 'Issue 已恢复',
      presentCall: { title: '恢复 Issue #${issue_id}', kind: 'execute' },
    }, cliConfig),

    // 7. grape_start_issue
    makeToolFromConfig({
      name: 'grape_start_issue',
      description: '[Grape-unique] Start/open an issue session. Advances the pipeline.',
      parameters: {
        issue_id: { type: 'string', required: true, description: 'Issue ID (numeric)' },
      },
      cliArgs: (args) => ['issues', 'start', '--issue_id', args.issue_id as string, '--json-out'],
      renderType: 'action',
      actionName: 'Issue 已启动',
      presentCall: { title: '启动 Issue #${issue_id}', kind: 'execute' },
    }, cliConfig),

    // 8. grape_get_issue_events
    makeToolFromConfig({
      name: 'grape_get_issue_events',
      description: '[Grape-unique] Get event history for an issue — agent executions, A2A handoffs, status changes. ' +
        'Grape\'s internal execution log, not available from GitCode.',
      parameters: {
        owner: { type: 'string', required: true, description: 'Repository owner' },
        repo: { type: 'string', required: true, description: 'Repository name' },
        number: { type: 'string', required: true, description: 'Issue number' },
      },
      cliArgs: (args) => ['issues', 'events', '--owner', args.owner as string, '--repo', args.repo as string, '--number', args.number as string, '--json-out'],
      renderType: 'eventTimeline',
      presentCall: { title: '查询事件历史 ${owner}/${repo} #${number}', kind: 'read' },
    }, cliConfig),

    // 9. grape_list_repo_events
    makeToolFromConfig({
      name: 'grape_list_repo_events',
      description: '[Grape-unique] List events for a repository (cross-issue). Shows recent agent executions.',
      parameters: {
        owner: { type: 'string', required: true, description: 'Repository owner' },
        repo: { type: 'string', required: true, description: 'Repository name' },
      },
      cliArgs: (args) => ['events', 'list', '--owner', args.owner as string, '--repo', args.repo as string, '--json-out'],
      renderType: 'eventTimeline',
      presentCall: { title: '查询仓库事件 ${owner}/${repo}', kind: 'read' },
    }, cliConfig),

    // 10. grape_search
    makeToolFromConfig({
      name: 'grape_search',
      description: '[Grape-unique] Global search across issues, repos, and skills.',
      parameters: {
        q: { type: 'string', required: true, description: 'Search query' },
      },
      cliArgs: (args) => ['search', 'global', '--q', args.q as string, '--json-out'],
      renderType: 'searchResults',
      presentCall: { title: '搜索: ${q}', kind: 'search' },
    }, cliConfig),

    // 11. grape_upload_issue_attachment（2026-12-02 新增）
    //
    // CLI: grape issues upload attachment --issue_id <平台内部id> --file <本地路径>
    // ⚠️ --issue_id 是 Grape 平台内部 id（`issues detail` 返回的 `id` 字段），
    //    既不是 issue_number 也不是 GitCode 数字 id —— 直接传错会 404「需求不存在」。
    //    工具层做解析：给了 issue_id 直接用；否则用 owner/repo/number 先查 detail。
    makeToolFromConfig({
      name: 'grape_upload_issue_attachment',
      description: '[Grape-unique] Upload a local file as an attachment to a Grape issue. ' +
        'Returns the stored filename (UUID) + a signed download URL. ' +
        'After uploading, use grape_create_issue_comment to post a comment describing the attachment ' +
        '(e.g. with the download URL), so pipeline agents can see it. ' +
        'Identify the issue EITHER by platform issue_id (the `id` field from grape_get_issue_detail) ' +
        'OR by owner/repo/number (resolved automatically).',
      parameters: {
        file_path: { type: 'string', required: true, description: 'Absolute local path of the file to upload' },
        issue_id: { type: 'string', description: 'Grape platform internal issue id (from grape_get_issue_detail `id`). Preferred when known' },
        owner: { type: 'string', description: 'Repository owner (alternative to issue_id)' },
        repo: { type: 'string', description: 'Repository name (alternative to issue_id)' },
        number: { type: 'string', description: 'Issue number (alternative to issue_id)' },
      },
      resolveCliArgs: async (args, cfg, signal) => {
        let issueId = args.issue_id as string | undefined
        if (!issueId) {
          const owner = args.owner as string | undefined
          const repo = args.repo as string | undefined
          const number = args.number as string | undefined
          if (!owner || !repo || !number) {
            throw new Error('需要 issue_id（grape_get_issue_detail 返回的 id），或 owner+repo+number 三件套')
          }
          const d = await execGrape(cfg, ['issues', 'detail', '--owner', owner, '--repo', repo, '--number', number, '--json-out'], signal)
          const r = d as Record<string, unknown> | null
          const id = (r?.id ?? r?.issue_id) as number | string | undefined
          if (id === undefined || id === null || String(id) === '') {
            throw new Error(`无法从 issues detail 解析平台内部 issue_id（${owner}/${repo} #${number}）：请直接传 issue_id`)
          }
          issueId = String(id)
        }
        return ['issues', 'upload', 'attachment', '--issue_id', issueId, '--file', args.file_path as string, '--json-out']
      },
      // cliArgs 为类型占位：resolveCliArgs 存在时运行时不会走到这里
      cliArgs: () => { throw new Error('unreachable: resolveCliArgs takes precedence') },
      // multipart 上传可能远超默认 30s：放宽到 10 分钟（与 install-command 同口径）
      timeoutSec: 600,
      renderType: 'action',
      actionName: '附件已上传',
      presentCall: { title: '上传附件 ${file_path}', kind: 'execute' },
    }, cliConfig),

    // 12. grape_create_issue_comment（2026-12-02 新增）
    //
    // CLI: grape git-repo issues comments create --owner --repo --number --json '{"body":"..."}'
    // 注：CLI help 标注 "session-only; API key → 403" 是**过时的** —— 2026-12-02
    //     实测 grape_ API key（用户 key）创建成功（issue 评论 id 206100768）。
    makeToolFromConfig({
      name: 'grape_create_issue_comment',
      description: '[Grape-unique] Create a comment on a GitCode issue (visible to humans and pipeline agents). ' +
        'Typical use: after grape_upload_issue_attachment, post a comment describing the attachment ' +
        '(filename + signed URL) so agents reading the issue see it.',
      parameters: {
        owner: { type: 'string', required: true, description: 'Repository owner' },
        repo: { type: 'string', required: true, description: 'Repository name' },
        number: { type: 'string', required: true, description: 'Issue number' },
        body: { type: 'string', required: true, description: 'Comment body (Markdown allowed)' },
      },
      cliArgs: (args) => [
        'git-repo', 'issues', 'comments', 'create',
        '--owner', args.owner as string,
        '--repo', args.repo as string,
        '--number', args.number as string,
        '--json', JSON.stringify({ body: args.body }),
        '--json-out',
      ],
      renderType: 'action',
      actionName: '评论已创建',
      presentCall: { title: '评论 ${owner}/${repo} #${number}', kind: 'execute' },
    }, cliConfig),

    // 13. grape_list_issue_comments（2026-12-02 新增）
    makeToolFromConfig({
      name: 'grape_list_issue_comments',
      description: '[Grape-unique] List comments on a GitCode issue (with pagination).',
      parameters: {
        owner: { type: 'string', required: true, description: 'Repository owner' },
        repo: { type: 'string', required: true, description: 'Repository name' },
        number: { type: 'string', required: true, description: 'Issue number' },
        page: { type: 'string', description: 'Page number (default 1)' },
        per_page: { type: 'string', description: 'Rows per page (default 20)' },
      },
      cliArgs: (args) => {
        const a = ['git-repo', 'issues', 'comments', 'list',
          '--owner', args.owner as string,
          '--repo', args.repo as string,
          '--number', args.number as string]
        if (args.page) a.push('--page', args.page as string)
        if (args.per_page) a.push('--per_page', args.per_page as string)
        a.push('--json-out')
        return a
      },
      renderType: 'action',
      actionName: '评论列表',
      presentCall: { title: '查询评论 ${owner}/${repo} #${number}', kind: 'search' },
    }, cliConfig),

  ]
}
