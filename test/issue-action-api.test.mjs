/**
 * 写路由（issue-start / issue-confirm-done / issue-handoff*）的纯逻辑单测（Issue #42）。
 *
 * 测试 seam：`src/issue-action-api.ts` —— 入参解析 / 校验 / 错误映射 / handoff 结果分类。
 * 路由（`src/index.ts`）只做 `grapeApiCall` + 这些函数，和 #40 的 `create-issue.ts`
 * 同一分界线：任何映射回归都能被单测挡住，而不是靠人点按钮。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  classifyHandoffResult,
  classifyWriteConflict,
  isAlreadyStarted,
  parseIssueActionId,
  parseVersionExpectation,
  pickStatusConflictFields,
  runIssueWrite,
  toIssueActionError,
  validateHandoffInput,
  versionExpectationPayload,
} from '../lib/issue-action-api.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '..')

test('parseIssueActionId：id / issue_id 都接受，正整数字符串归一', () => {
  assert.deepEqual(parseIssueActionId({ id: 20864 }), { ok: true, id: 20864 })
  assert.deepEqual(parseIssueActionId({ issue_id: 20864 }), { ok: true, id: 20864 })
  assert.deepEqual(parseIssueActionId({ id: '20864' }), { ok: true, id: 20864 })
  assert.deepEqual(parseIssueActionId({ id: ' 20864 ' }), { ok: true, id: 20864 }, 'query 字符串会带空白')
})

test('parseIssueActionId：issue number / 0 / 负数 / 元字符 → invalid_id（不允许拿编号冒充分号）', () => {
  for (const bad of [{}, { id: 0 }, { issue_id: '0' }, { id: -1 }, { id: '#42' }, { id: '42.0' }, { id: 'IKXR3B' }, null, 'x', 42]) {
    const r = parseIssueActionId(bad)
    assert.equal(r.ok, false, `非法入参应拒绝：${JSON.stringify(bad)}`)
    if (!r.ok) {
      assert.equal(r.code, 'invalid_id')
      assert.match(r.message, /id/i)
    }
  }
})

test('validateHandoffInput：id + target_scene_id 白名单', () => {
  const ok = validateHandoffInput({ id: 20864, target_scene_id: 'custom-5f5c87a1' })
  assert.equal(ok.ok, true)
  if (ok.ok) assert.deepEqual(ok.value, { id: 20864, target_scene_id: 'custom-5f5c87a1' })

  for (const bad of ['', ' ', '-x', 'a b', 'a/b', 'a'.repeat(65), '../etc']) {
    const r = validateHandoffInput({ id: 20864, target_scene_id: bad })
    assert.equal(r.ok, false, `非法目标场景应拒绝：${JSON.stringify(bad)}`)
    if (!r.ok) assert.equal(r.code, 'invalid_target_scene')
  }

  const noId = validateHandoffInput({ target_scene_id: 'scene-1' })
  assert.equal(noId.ok, false)
  if (!noId.ok) assert.equal(noId.code, 'invalid_id', 'id 校验优先于场景校验')
})

test('错误映射：4xx 原状态透传（403 / 404 / 409），带平台 code / message / request_id', () => {
  const r403 = toIssueActionError({
    status: 403, data: { code: 'forbidden', message: '没有权限' }, requestId: 'req-h-1',
  })
  assert.equal(r403.status, 403)
  assert.equal(r403.body.code, 'forbidden')
  assert.equal(r403.body.message, '没有权限')
  assert.equal(r403.body.request_id, 'req-h-1')

  const r404 = toIssueActionError({ status: 404, data: { error: 'issue not found' } })
  assert.equal(r404.status, 404)
  assert.equal(r404.body.code, 'issue_action_failed', '平台没给 code 时用默认业务码')
  assert.equal(r404.body.message, 'issue not found')

  const r409 = toIssueActionError({ status: 409, data: { message: '状态冲突' } })
  assert.equal(r409.status, 409, '409 必须原状态透传（前端据此给「已处理」提示）')
  assert.equal(r409.body.message, '状态冲突')
})

test('错误映射：5xx / 网络层失败 → 502 upstream_unavailable + 可读文案', () => {
  const r500 = toIssueActionError({ status: 500, data: { message: '内部错误' } })
  assert.equal(r500.status, 502)
  assert.equal(r500.body.code, 'upstream_unavailable')
  assert.equal(r500.body.message, '内部错误')

  const offline = toIssueActionError({ status: 0 })
  assert.equal(offline.status, 502)
  assert.equal(offline.body.code, 'upstream_unavailable')
  assert.match(String(offline.body.message), /无法连接/)

  const bare = toIssueActionError({})
  assert.equal(bare.status, 502)
})

test('issue-start 的 409 视为已启动（继续打开深链，不报错）', () => {
  assert.equal(isAlreadyStarted(409), true)
  assert.equal(isAlreadyStarted(200), false)
  assert.equal(isAlreadyStarted(0), false)
})

test('classifyHandoffResult：seq>0 成功', () => {
  const r = classifyHandoffResult({ seq: 108900, handoff_id: 'x' })
  assert.equal(r.ok, true)
  if (r.ok) assert.equal(r.seq, 108900)
})

test('classifyHandoffResult：duplicate_handoff / target_scene_missing_node 两类 skipped', () => {
  const dup = classifyHandoffResult({ skipped: 'duplicate_handoff' })
  assert.equal(dup.ok, false)
  if (!dup.ok) assert.equal(dup.skipped, 'duplicate_handoff')

  const missing = classifyHandoffResult({ skipped: 'target_scene_missing_node' })
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.equal(missing.skipped, 'target_scene_missing_node')

  const viaCode = classifyHandoffResult({ code: 'duplicate_handoff' })
  assert.equal(viaCode.ok, false)
  if (!viaCode.ok) assert.equal(viaCode.skipped, 'duplicate_handoff', '平台也可能把 skipped 放进 code')
})

test('classifyHandoffResult：未知失败保留原文与 code，不伪装成 skipped', () => {
  const r = classifyHandoffResult({ message: '目标场景不存在', code: 'bad_target' })
  assert.equal(r.ok, false)
  if (!r.ok) {
    assert.equal(r.skipped, '')
    assert.equal(r.message, '目标场景不存在')
    assert.equal(r.code, 'bad_target')
  }

  const empty = classifyHandoffResult(null)
  assert.equal(empty.ok, false)
  if (!empty.ok) assert.equal(empty.skipped, '')
})
// ───── Issue #81：写路由版本期望透传 + 409 冲突分类 ─────

test('parseVersionExpectation：解析 expected_status / expected_updated_at，空值与非法类型忽略', () => {
  assert.deepEqual(
    parseVersionExpectation({ expected_status: 'processing', expected_updated_at: '2026-12-22T12:00:00Z' }),
    { expected_status: 'processing', expected_updated_at: '2026-12-22T12:00:00Z' },
  )
  assert.deepEqual(parseVersionExpectation({ id: 1 }), {})
  assert.deepEqual(parseVersionExpectation({ expected_status: '  ', expected_updated_at: null }), {})
  assert.deepEqual(parseVersionExpectation(null), {})
  assert.deepEqual(parseVersionExpectation({ expected_status: 123, expected_updated_at: 456 }), {
    expected_status: '123',
    expected_updated_at: '456',
  }, '数字型期望值归一为字符串（平台返回可能混用类型）')
})

test('versionExpectationPayload：只透传存在的期望字段，未提供时不污染请求体', () => {
  assert.deepEqual(versionExpectationPayload({}), {})
  assert.deepEqual(
    versionExpectationPayload({ expected_status: 'processing' }),
    { expected_status: 'processing' },
  )
  assert.deepEqual(
    versionExpectationPayload({ expected_status: 'processing', expected_updated_at: '2026-12-22T12:00:00Z' }),
    { expected_status: 'processing', expected_updated_at: '2026-12-22T12:00:00Z' },
  )
})

test('classifyWriteConflict：409 + 平台当前 status 与期望不一致 → status_conflict（携带平台当前值）', () => {
  const r = classifyWriteConflict({
    status: 409,
    data: { message: '状态冲突', current_status: 'failed', current_updated_at: '2026-12-22T12:05:00Z' },
    expected: { expected_status: 'processing', expected_updated_at: '2026-12-22T12:00:00Z' },
    requestId: 'req-1',
  })
  assert.equal(r.kind, 'status_conflict')
  assert.equal(r.status, 409)
  assert.equal(r.body.ok, false)
  assert.equal(r.body.code, 'status_conflict')
  assert.equal(r.body.current_status, 'failed')
  assert.equal(r.body.current_updated_at, '2026-12-22T12:05:00Z')
  assert.equal(r.body.expected_status, 'processing')
  assert.equal(r.body.expected_updated_at, '2026-12-22T12:00:00Z')
  assert.equal(r.body.request_id, 'req-1')
  assert.match(String(r.body.message), /平台.*变更|刷新/)
})

test('classifyWriteConflict：仅 updated_at 变更也算平台已变更（嵌套 issue/data/current 结构可读）', () => {
  const byTime = classifyWriteConflict({
    status: 409,
    data: { issue: { status: 'processing', updated_at: '2026-12-22T12:06:00Z' } },
    expected: { expected_status: 'processing', expected_updated_at: '2026-12-22T12:00:00Z' },
  })
  assert.equal(byTime.kind, 'status_conflict')
  assert.equal(byTime.body.current_updated_at, '2026-12-22T12:06:00Z')

  const nested = classifyWriteConflict({
    status: 409,
    data: { data: { status: 'completed', updated_at: '2026-12-22T12:06:00Z' } },
    expected: { expected_status: 'processing' },
  })
  assert.equal(nested.kind, 'status_conflict')
  assert.equal(nested.body.current_status, 'completed')
})

test('classifyWriteConflict：版本一致/未带期望/非 409 → not_conflict（保留已启动语义）', () => {
  const same = classifyWriteConflict({
    status: 409,
    data: { status: 'processing', updated_at: '2026-12-22T12:00:00Z' },
    expected: { expected_status: 'processing', expected_updated_at: '2026-12-22T12:00:00Z' },
  })
  assert.equal(same.kind, 'not_conflict')

  const legacy = classifyWriteConflict({ status: 409, data: { message: 'already started' }, expected: {} })
  assert.equal(legacy.kind, 'not_conflict')

  const ok200 = classifyWriteConflict({
    status: 200,
    data: { status: 'failed' },
    expected: { expected_status: 'processing' },
  })
  assert.equal(ok200.kind, 'not_conflict')

  // 平台未返回当前版本（老接口忽略期望字段）→ 不做无依据推断
  const noCurrent = classifyWriteConflict({
    status: 409,
    data: { message: 'conflict' },
    expected: { expected_status: 'processing' },
  })
  assert.equal(noCurrent.kind, 'not_conflict')
})

test('三条写路由均接入统一 runIssueWrite 执行器（源码接线补充，行为级断言见 runIssueWrite 用例）', () => {
  const src = readFileSync(join(repoRoot, 'src', 'index.ts'), 'utf8')
  for (const route of ['issue-start', 'issue-confirm-done', 'issue-handoff']) {
    const at = src.indexOf(`/grape-worker-api/${route}`)
    assert.ok(at >= 0, `缺少路由 ${route}`)
    // 锁住路由块：到下一个路由注释或结尾
    const span = src.slice(at, at + 5000)
    assert.match(span, /runIssueWrite\(/, `${route} 必须走统一写路由执行器`)
    assert.match(span, /route:\s*'[^']+'/, `${route} 必须声明 route 名`)
    assert.match(span, /rawBody:\s*body/, `${route} 必须把原始 body 交给执行器解析期望`)
    assert.match(span, /apiCall:/, `${route} 必须注入上游调用（便于行为级 mock 测试）`)
  }
})


test('pickStatusConflictFields：统一提取四字段，缺省不写入', () => {
  assert.deepEqual(
    pickStatusConflictFields({
      current_status: 'failed', current_updated_at: '2026-12-22T12:05:00Z',
      expected_status: 'processing', expected_updated_at: '2026-12-22T12:00:00Z',
    }),
    {
      current_status: 'failed', current_updated_at: '2026-12-22T12:05:00Z',
      expected_status: 'processing', expected_updated_at: '2026-12-22T12:00:00Z',
    },
  )
  assert.deepEqual(pickStatusConflictFields({ ok: false }), {})
  assert.deepEqual(pickStatusConflictFields(null), {})
})

test('runIssueWrite 行为：真实把 expected_* 透传进上游请求体，409 返回 status_conflict 回包', async () => {
  const calls = []
  const logs = []
  const result = await runIssueWrite({
    route: 'issue-confirm-done',
    id: 20864,
    upstreamPath: '/api/issues/20864/confirm-done',
    basePayload: { confirmation: 'user_confirmed' },
    rawBody: { expected_status: 'processing', expected_updated_at: '2026-12-22T12:00:00Z' },
    apiCall: async (path, body) => {
      calls.push({ path, body })
      return {
        ok: false,
        status: 409,
        data: { current_status: 'failed', current_updated_at: '2026-12-22T12:05:00Z' },
        requestId: 'req-route-1',
      }
    },
    log: (line) => logs.push(line),
  })

  assert.deepEqual(calls, [{
    path: '/api/issues/20864/confirm-done',
    body: {
      confirmation: 'user_confirmed',
      expected_status: 'processing',
      expected_updated_at: '2026-12-22T12:00:00Z',
    },
  }], '上游请求体必须携带客户端期望版本（不是空 body）')
  assert.equal(result.ok, false)
  assert.equal(result.status, 409)
  assert.equal(result.body.code, 'status_conflict')
  assert.equal(result.body.current_status, 'failed')
  assert.equal(result.body.current_updated_at, '2026-12-22T12:05:00Z')
  assert.equal(result.body.expected_status, 'processing')
  assert.equal(result.body.expected_updated_at, '2026-12-22T12:00:00Z')
  assert.equal(result.body.request_id, 'req-route-1')
  assert.ok(logs.some((line) => line.includes('issue-confirm-done') && line.includes('status_conflict')))
})

test('runIssueWrite 行为：start 的 409 未命中版本冲突时保留 already_started 成功语义', async () => {
  const result = await runIssueWrite({
    route: 'issue-start',
    id: 20864,
    upstreamPath: '/api/issues/20864/start',
    basePayload: {},
    rawBody: {},
    alreadyStartedIsOk: true,
    apiCall: async () => ({ ok: false, status: 409, data: { message: 'already started' } }),
  })
  assert.equal(result.ok, true)
  assert.equal(result.status, 200)
  assert.equal(result.body.already_started, true)

  const conflict = await runIssueWrite({
    route: 'issue-handoff',
    id: 20864,
    upstreamPath: '/api/issues/20864/handoff',
    basePayload: { target_scene_id: 'custom-1' },
    rawBody: { expected_status: 'processing' },
    apiCall: async () => ({ ok: false, status: 409, data: { status: 'completed', updated_at: '2026-12-22T12:05:00Z' } }),
  })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.status, 409)
  assert.equal(conflict.body.code, 'status_conflict')
})
