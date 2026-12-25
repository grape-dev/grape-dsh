/**
 * 需求卡动作的纯判定（Issue #42 P2/P3/P4/P5）。
 *
 * 测试 seam：`src/issue-actions.ts` —— 深链 / 预检 / 终态 / 复制预填 / skipped 文案。
 * 这些判定**不碰 DOM**，所以能放进 `lib/` 用 `node:test` 覆盖；
 * `src/client/issue-actions.ts` 只负责 fetch / window.open 接线。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { installBrowserGlobals, loadClientModule } from './client-bundle.mjs'

import {
  canConfirmDone,
  canHandoff,
  chatDeepLink,
  copyPrefill,
  handoffSkipText,
  isRunningStatus,
  issueWebUrl,
  needsPreflightStart,
  actionReplyMessage,
  versionExpectationFromTask,
  handleWriteConflict,
} from '../lib/issue-actions.js'

const PROCESSING = { id: 20864, issue_number: '42', status: 'processing', is_running: true, scene_id: 'custom-5f5c87a1' }

test('深链形态：#chat/issue%3A<number>%3A<repo_key>，base 尾斜杠归一', () => {
  assert.equal(
    chatDeepLink('https://www.grapedev.cn/', {
      owner: 'grape-dev', repo: 'grape-dsh', number: 42, platform: 'gitcode',
    }),
    'https://www.grapedev.cn/app/grape-dev/grape-dsh/#chat/issue%3A42%3Agitcode%3Agrape-dev%2Fgrape-dsh',
  )
  // 官网真实地址（用户 2026-11-25 给的样例）：hash 段整体 encodeURIComponent
  assert.equal(
    chatDeepLink('https://www.grapedev.cn', {
      owner: 'developer_ch', repo: 'tf-infra', number: 4, platform: 'gitcode',
    }),
    'https://www.grapedev.cn/app/developer_ch/tf-infra/#chat/issue%3A4%3Agitcode%3Adeveloper_ch%2Ftf-infra',
  )
})

test('深链：Gitee 字母数字编号原样保留，repo_key 不串平台', () => {
  const url = chatDeepLink('https://gitee.example.com', {
    owner: 'acme', repo: 'svc', number: 'IKXR3B', platform: 'gitee',
  })
  assert.equal(url, 'https://gitee.example.com/app/acme/svc/#chat/issue%3AIKXR3B%3Agitee%3Aacme%2Fsvc')
  assert.ok(!url.includes('gitcode'), 'Gitee 需求不得落 GitCode 的 repo_key')
})

test('深链：显式 repo_key 优先；缺 base / 仓库 / 编号 → 空串（调用方只提示，不打开坏链接）', () => {
  assert.equal(
    chatDeepLink('https://x.test', { owner: 'o', repo: 'r', number: '1', repoKey: 'github:o/r' }),
    'https://x.test/app/o/r/#chat/issue%3A1%3Agithub%3Ao%2Fr',
  )
  assert.equal(chatDeepLink('', { owner: 'o', repo: 'r', number: '1', platform: 'gitcode' }), '')
  assert.equal(chatDeepLink('https://x.test', { owner: '', repo: 'r', number: '1', platform: 'gitcode' }), '')
  assert.equal(chatDeepLink('https://x.test', { owner: 'o', repo: 'r', number: '0', platform: 'gitcode' }), '')
})

test('运行中谓词：active / processing / running 或 is_running；终态不是运行中', () => {
  assert.equal(isRunningStatus({ status: 'active' }), true)
  assert.equal(isRunningStatus({ status: 'processing' }), true)
  assert.equal(isRunningStatus({ status: ' RUNNING ' }), true)
  assert.equal(isRunningStatus({ status: '', is_running: true }), true)
  assert.equal(isRunningStatus({ status: 'completed' }), false)
  assert.equal(isRunningStatus({ status: 'cancelled' }), false)
  assert.equal(isRunningStatus(null), false)
})

test('预检 /start：只有运行中且拿得到内部 id 才调（否则直接开深链）', () => {
  assert.equal(needsPreflightStart(PROCESSING), true)
  assert.equal(needsPreflightStart({ ...PROCESSING, id: 0 }), false, '没有内部 id 时只开深链')
  assert.equal(needsPreflightStart({ ...PROCESSING, status: 'completed', is_running: false }), false)
  assert.equal(needsPreflightStart(null), false)
})

test('终态与缺 id 时确认完成/移交不可用（终态 = completed / cancelled / closed / stage=done）', () => {
  assert.equal(canConfirmDone(PROCESSING), true)
  assert.equal(canHandoff(PROCESSING), true)

  for (const status of ['completed', 'cancelled', 'canceled', 'closed']) {
    assert.equal(canConfirmDone({ ...PROCESSING, status, is_running: false }), false, `终态 ${status} 应禁点`)
    assert.equal(canHandoff({ ...PROCESSING, status, is_running: false }), false, `终态 ${status} 应禁点`)
  }
  assert.equal(canConfirmDone({ ...PROCESSING, stage: 'done' }), false, 'stage=done 也是终态')

  assert.equal(canConfirmDone({ ...PROCESSING, id: 0 }), false, 'id 缺失时必须禁用（移交不能用编号兜底）')
  assert.equal(canHandoff({ ...PROCESSING, id: 0 }), false)
  assert.equal(canConfirmDone(null), false)
})

test('copy 预填：标题 +「（副本）」、描述 + 空行 + Issue 链接', () => {
  const p = copyPrefill({
    title: '需求卡片 4 个按钮',
    task_description: '## 背景\n\n原始描述',
    url: 'https://www.grapedev.cn/app/grape-dev/grape-dsh/issues/42',
  })
  assert.equal(p.title, '需求卡片 4 个按钮（副本）')
  assert.equal(p.description, '## 背景\n\n原始描述\n\nIssue 链接: https://www.grapedev.cn/app/grape-dev/grape-dsh/issues/42')
})

test('issueWebUrl：GitCode / Gitee 各走自己的需求页，不拿流水线深链顶替', () => {
  assert.equal(
    issueWebUrl('gitcode', 'grape-dev', 'grape-dsh', 42),
    'https://gitcode.com/grape-dev/grape-dsh/issues/42',
  )
  assert.equal(
    issueWebUrl('gitee', 'acme', 'svc', 'IKXR3B'),
    'https://gitee.com/acme/svc/issues/IKXR3B',
  )
  assert.equal(issueWebUrl(undefined, 'o', 'r', '7'), 'https://gitcode.com/o/r/issues/7', '平台未知默认 GitCode')
  assert.equal(issueWebUrl('gitcode', '', 'r', 7), '')
  assert.equal(issueWebUrl('gitcode', 'o', 'r', 0), '')
})

test('copy 预填：描述为空时只留 Issue 链接；标题超 200 截断后再加后缀', () => {
  const noDesc = copyPrefill({ title: 't', task_description: '   ', url: 'https://x.test/i/1' })
  assert.equal(noDesc.description, 'Issue 链接: https://x.test/i/1')
  assert.equal(noDesc.title, 't（副本）')

  const long = copyPrefill({ title: 'a'.repeat(300), task_description: '', url: 'https://x.test/i/1' })
  assert.equal([...long.title].length, 200, '标题总长必须 ≤ 200（平台上限）')
  assert.ok(long.title.endsWith('（副本）'))

  const empty = copyPrefill({ title: '', task_description: '', url: '' })
  assert.equal(empty.title, '需求副本（副本）', '没有标题时给可编辑的占位标题')
  assert.equal(empty.description, '')
})

test('skipped 文案：两类 skip 各自可读，未知错误不吞', () => {
  const dup = handoffSkipText('duplicate_handoff')
  const missing = handoffSkipText('target_scene_missing_node')
  assert.ok(dup.includes('已移交'))
  assert.ok(missing.includes('目标流水线'))
  assert.notEqual(dup, missing)
  assert.equal(handoffSkipText(''), '移交失败', '未知/空 code 用兜底文案，不显示空串')
  assert.equal(handoffSkipText('boom'), '移交失败')
})
test('写冲突回执文案：status_conflict 携带平台当前值，优先展示服务端 message', () => {
  assert.equal(
    actionReplyMessage({ code: 'status_conflict', message: '平台状态已变更（当前：failed），请刷新后重试' }, '确认完成失败'),
    '平台状态已变更（当前：failed），请刷新后重试',
  )
  const fallback = actionReplyMessage(
    { code: 'status_conflict', current_status: 'completed', current_updated_at: '2026-12-22T12:00:00Z' },
    '确认完成失败',
  )
  assert.match(fallback, /status_conflict|平台状态已变更/, '缺 message 时也给出可读冲突文案')
  assert.match(fallback, /completed/)
  assert.equal(actionReplyMessage({ code: 'upstream_unavailable' }, '确认完成失败'), '确认完成失败')
  assert.equal(actionReplyMessage(null, '移交失败'), '移交失败')
})


test('写操作版本期望来自 TaskView：status + updated_at 透传，缺失字段不传空串', () => {
  assert.deepEqual(
    versionExpectationFromTask({ status: 'processing', updated_at: '2026-12-22T12:00:00Z' }),
    { expected_status: 'processing', expected_updated_at: '2026-12-22T12:00:00Z' },
  )
  assert.deepEqual(versionExpectationFromTask({ status: 'processing', updated_at: '' }), { expected_status: 'processing' })
  assert.deepEqual(versionExpectationFromTask({ updated_at: '2026-12-22T12:00:00Z' }), { expected_updated_at: '2026-12-22T12:00:00Z' })
  assert.deepEqual(versionExpectationFromTask(null), {})
})

test('409 status_conflict：触发本地快照回写 + task/pin 刷新（接线行为可断言）', () => {
  const calls = []
  const handled = handleWriteConflict(
    { code: 'status_conflict', current_status: 'failed', current_updated_at: '2026-12-22T12:05:00Z' },
    {
      applyTaskPatch: (patch) => calls.push(['patch', patch]),
      refreshTask: () => calls.push(['refreshTask']),
      refreshPin: () => calls.push(['refreshPin']),
    },
  )
  assert.equal(handled, true)
  assert.deepEqual(calls, [
    ['patch', { status: 'failed', updated_at: '2026-12-22T12:05:00Z' }],
    ['refreshTask'],
    ['refreshPin'],
  ], '冲突后必须以平台当前值更新快照并刷新 task 与 pin')

  const none = []
  const notConflict = handleWriteConflict({ code: 'upstream_unavailable' }, {
    applyTaskPatch: () => none.push('patch'),
    refreshTask: () => none.push('task'),
    refreshPin: () => none.push('pin'),
  })
  assert.equal(notConflict, false)
  assert.deepEqual(none, [], '非冲突失败不触发刷新接线')
})


test('面板写动作接线：传任务版本期望，冲突分支走 handleWriteConflict 并刷新 task/pin（源码补充）', () => {
  const panel = readFileSync(new URL('../src/client/GrapeFocusPanel.tsx', import.meta.url), 'utf8')
  assert.match(panel, /confirmDone\(t\.id,\s*versionExpectationFromTask\(t\)\)/, '确认完成必须带任务版本期望')
  assert.match(panel, /submitHandoff\(task\.id,\s*targetScene,\s*versionExpectationFromTask\(task\)\)/, '移交必须带任务版本期望')
  assert.match(panel, /handleWriteConflict\(reply,/, '409 冲突必须走统一刷新接线')
  assert.match(panel, /refreshTask:\s*\(\)\s*=>\s*\{\s*reloadTask\(\)/, '冲突后必须立即 force 刷新 task 快照')
  assert.match(panel, /refreshPin:\s*\(\)\s*=>\s*\{\s*onChanged\?\.\(\)/, '冲突后必须触发 onChanged→refreshPin')

  const clientActions = readFileSync(new URL('../src/client/issue-actions.ts', import.meta.url), 'utf8')
  assert.match(clientActions, /startIssue\(Number\(task\.id\),\s*versionExpectationFromTask\(task\)\)/, '预检 start 也要带任务版本期望')
  assert.match(panel, /enterChat\(target,\s*task,\s*base,\s*\{[\s\S]*?onConflict:/, '面板进入对话必须把冲突刷新接线传给预检 start')
})

test('issue-start 预检 409 status_conflict：回写平台当前值并刷新 task/pin，仍打开对话（行为级）', async () => {
  installBrowserGlobals()
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null })
    if (String(url).includes('grape-worker-api/issue-start')) {
      return {
        status: 409,
        json: async () => ({
          ok: false,
          code: 'status_conflict',
          message: '平台状态已变更（当前：failed），请刷新后重试',
          current_status: 'failed',
          current_updated_at: '2026-12-22T12:05:00Z',
          expected_status: 'processing',
          expected_updated_at: '2026-12-22T12:00:00Z',
        }),
      }
    }
    return { status: 404, json: async () => ({}) }
  }
  const mod = await loadClientModule(
    "export { enterChat } from './src/client/issue-actions.ts'\n" +
      "export { setChatPanelOpener } from './src/client/chat-store.ts'\n",
    { cacheKey: 'enter-chat-preflight-conflict' },
  )
  let opened = null
  mod.setChatPanelOpener((t) => { opened = t; return true })
  const patches = []
  let taskRefreshes = 0
  let pinRefreshes = 0
  const result = await mod.enterChat(
    { owner: 'o', repo: 'r', number: '42', platform: 'gitcode' },
    { id: 20864, issue_number: '42', status: 'processing', updated_at: '2026-12-22T12:00:00Z', repo_key: 'gitcode:o/r' },
    'https://www.grapedev.cn',
    {
      onConflict: {
        applyTaskPatch: (patch) => patches.push(patch),
        refreshTask: () => { taskRefreshes += 1 },
        refreshPin: () => { pinRefreshes += 1 },
      },
    },
  )
  assert.equal(result.ok, true, '预检冲突不得阻断打开对话')
  assert.ok(opened, '对话必须照常打开')
  assert.deepEqual(patches, [{ status: 'failed', updated_at: '2026-12-22T12:05:00Z' }], '冲突后回写平台当前 status/updated_at')
  assert.equal(taskRefreshes, 1, '冲突后必须立即触发 task force 刷新')
  assert.equal(pinRefreshes, 1, '冲突后必须触发 pin 刷新')
  const start = calls.find((c) => c.url.includes('grape-worker-api/issue-start'))
  assert.ok(start, '必须调用预检 start 接口')
  assert.equal(start.body.id, 20864)
  assert.equal(start.body.expected_status, 'processing')
  assert.equal(start.body.expected_updated_at, '2026-12-22T12:00:00Z')
  mod.setChatPanelOpener(null)
})
