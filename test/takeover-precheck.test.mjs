/**
 * Issue #80：接管前服务端状态预检（takeover-flow + 纯判定 takeover-plan）。
 *
 * 覆盖：
 *   · 目标节点已流转（服务端当前运行节点是 qa，用户点的是 coding）→ 预检拦截，不发 POST；
 *   · 服务端当前节点一致 → 正常发起一到两次接管；
 *   · 服务端状态刷新失败 → 不盲发写请求（state_unavailable）；
 *   · takeover-list 查询失败（null）不判为「无接管」→ 不误报冲突；
 *   · 拦截/成功都刷新卡片数据（force 请求 + 写后失效）。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { evaluateTakeoverPrecheck, takeoverFailureText } from '../lib/takeover-plan.js'
import { installBrowserGlobals, loadClientModule } from './client-bundle.mjs'

function pipelineData(runningTag) {
  // 原始 `issues pipeline` 形态：segments 带状态；derivePipelineViewFromData 统一推导节点链
  return {
    segments: [
      { tag: 'vod', status: 'completed', seq: 1 },
      { tag: 'coding', status: runningTag === 'coding' ? 'running' : 'completed', seq: 2 },
      ...(runningTag && runningTag !== 'coding' ? [{ tag: runningTag, status: 'running', seq: 3 }] : []),
    ],
  }
}

test('evaluateTakeoverPrecheck：目标节点为当前运行节点 → 通过', () => {
  const r = evaluateTakeoverPrecheck({
    pipeline: pipelineData('coding'),
    sessions: [],
    agent: 'coding',
  })
  assert.equal(r.ok, true, 'coding 正在跑，点 coding 接管应放行')
})

test('evaluateTakeoverPrecheck：目标节点已流转 → agent_mismatch 拦截（不靠服务端拒绝）', () => {
  const r = evaluateTakeoverPrecheck({
    pipeline: pipelineData('qa'),
    sessions: [],
    agent: 'coding',
  })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'agent_mismatch')
  assert.equal(r.runningAgent, 'qa')
  assert.match(r.message, /qa/, '提示必须指出服务端当前运行节点')
})

test('evaluateTakeoverPrecheck：无运行节点 → no_running_node 拦截', () => {
  const r = evaluateTakeoverPrecheck({
    pipeline: { segments: [{ tag: 'coding', status: 'completed', seq: 1 }] },
    sessions: [],
    agent: 'coding',
  })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'no_running_node')
})

test('evaluateTakeoverPrecheck：状态刷新失败/数据缺失 → state_unavailable（不盲发写请求）', () => {
  for (const pipeline of [null, undefined, {}, { segments: [] }]) {
    const r = evaluateTakeoverPrecheck({ pipeline, sessions: [], agent: 'coding' })
    assert.equal(r.ok, false, `pipeline=${JSON.stringify(pipeline)} 应拦截`)
    assert.equal(r.code, 'state_unavailable', '取不到服务端状态时不得视为一致')
  }
})

test('evaluateTakeoverPrecheck：存在 active 接管 → taken_by_other；列表查询失败(null)不判冲突', () => {
  const conflict = evaluateTakeoverPrecheck({
    pipeline: pipelineData('coding'),
    sessions: [{ id: 'tkos_1' }],
    agent: 'coding',
  })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.code, 'taken_by_other')

  const unknown = evaluateTakeoverPrecheck({
    pipeline: pipelineData('coding'),
    sessions: null,
    agent: 'coding',
  })
  assert.equal(unknown.ok, true, 'takeover-list 失败（null）不得判成无接管/冲突，交给服务端兜底')
})

test('takeoverFailureText：agent_mismatch 保留可读原名/原消息', () => {
  const text = takeoverFailureText({ code: 'agent_mismatch', message: '当前运行节点是 qa' })
  assert.match(text, /qa/)
})

function makeApiResponse(url, method, pipeline, opts, body) {
  const target = String(url)
  if (target.includes('grape-panel-api/pipeline')) {
    opts.log.push(`GET pipeline force=${target.includes('force=1')}`)
    if (opts.pipelineFail) {
      return { ok: false, status: 502, json: async () => ({ ok: false, message: 'boom' }) }
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, data: pipeline }) }
  }
  if (target.includes('grape-worker-api/takeover-list')) {
    opts.log.push('POST takeover-list')
    if (opts.sessionsFail) return { ok: false, status: 502, json: async () => ({ ok: false }) }
    return { ok: true, status: 200, json: async () => ({ ok: true, sessions: opts.sessions ?? [] }) }
  }
  if (/grape-worker-api\/takeover(\?|$)/.test(target)) {
    opts.log.push('POST takeover')
    opts.takeoverBody = body ? JSON.parse(String(body)) : undefined
    return { ok: true, status: 200, json: async () => ({ ok: true, prompt: 'take over', takeoverId: 'tkos_new' }) }
  }
  if (target.includes('grape-panel-api/invalidate')) {
    opts.log.push('POST invalidate')
    return { ok: true, status: 200, json: async () => ({ ok: true, data: { invalidated: [] } }) }
  }
  opts.log.push(`other ${method} ${target}`)
  return { ok: true, status: 200, json: async () => ({ ok: true }) }
}

async function loadFlowWithFetch(opts) {
  installBrowserGlobals()
  opts.log = []
  globalThis.fetch = async (url, init = {}) => {
    if (/grape-worker-api\/takeover(\?|$)/.test(String(url)) && init.body) {
      try { opts.takeoverBody = JSON.parse(String(init.body)) } catch { /* ignore */ }
    }
    return makeApiResponse(url, init.method || 'GET', opts.pipeline, opts, init.body)
  }
  const mod = await loadClientModule(
    "export * from './src/client/takeover-flow.ts'\nexport { getNotice } from './src/client/pins-store.ts'\n",
    { cacheKey: 'takeover-flow' },
  )
  return mod
}

test('确认完成/放弃接管写后刷新：target=all 失效缓存 + pipeline force 刷新；面板两分支均接线', async () => {
  installBrowserGlobals()
  const log = []
  globalThis.fetch = async (url, init = {}) => {
    log.push(`${init.method || 'GET'} ${url}`)
    return { ok: true, status: 200, json: async () => ({ ok: true, data: {} }) }
  }
  const mod = await loadClientModule(
    "export { invalidateAfterTakeoverWrite } from './src/client/takeover-flow.ts'\n",
    { cacheKey: 'takeover-write-invalidate' },
  )
  assert.equal(typeof mod.invalidateAfterTakeoverWrite, 'function')
  mod.invalidateAfterTakeoverWrite('o', 'r', '5', 'gitcode')
  await new Promise((r) => setTimeout(r, 0))

  const inv = log.filter((l) => l.includes('grape-panel-api/invalidate'))
  assert.equal(inv.length, 1, '写操作后必须调用一次宿主缓存失效')
  assert.match(inv[0], /target=all/, '确认完成/放弃写后失效目标必须是 all（pipeline+events）')
  const pipe = log.filter((l) => l.includes('grape-panel-api/pipeline'))
  assert.equal(pipe.length, 1, '写操作后必须强制刷新 pipeline 视图')
  assert.match(pipe[0], /force=1/, '写后刷新必须带 force=1')

  const panel = readFileSync(new URL('../src/client/GrapeFocusPanel.tsx', import.meta.url), 'utf8')
  const finishAt = panel.indexOf("'takeover-finish'")
  const abortAt = panel.indexOf("'takeover-abort'")
  assert.ok(finishAt > 0 && abortAt > 0)
  const finishBlock = panel.slice(finishAt, abortAt)
  const abortBlock = panel.slice(abortAt, panel.indexOf('>放弃接管</button>', abortAt))
  assert.match(finishBlock, /invalidateAfterTakeoverWrite\(/, '确认完成成功后必须调用写后失效+刷新入口')
  assert.match(abortBlock, /invalidateAfterTakeoverWrite\(/, '放弃接管成功后必须调用写后失效+刷新入口')
})

test('requestTakeover：目标节点已流转 → 预检拦截，不发 POST takeover，并刷新卡片数据', async () => {
  const opts = { pipeline: pipelineData('qa'), sessions: [] }
  const mod = await loadFlowWithFetch(opts)

  const r = await mod.requestTakeover({
    owner: 'o', repo: 'r', number: '5', agentType: 'coding', platform: 'gitcode',
  })

  assert.equal(r.ok, false)
  assert.equal(r.code, 'agent_mismatch')
  assert.equal(opts.log.includes('POST takeover'), false, '预检不通过绝不能发出写请求')
  assert.ok(opts.log.includes('POST invalidate'), '拦截后刷新卡片数据（写后失效/重取）')
  assert.ok(opts.log.some((l) => l.startsWith('GET pipeline force=true')), '预检必须强制刷新 pipeline')
  assert.match(String(mod.getNotice()), /接管失败/)
  assert.equal(opts.takeoverBody, undefined)
})

test('requestTakeover：服务端节点一致 → 正常发起接管，并通过 /invalidate 失效缓存', async () => {
  const opts = { pipeline: pipelineData('coding'), sessions: [] }
  const mod = await loadFlowWithFetch(opts)

  const r = await mod.requestTakeover({
    owner: 'o', repo: 'r', number: '5', agentType: 'coding', platform: 'gitcode',
  })

  assert.equal(r.ok, true, '节点一致时应正常发起接管')
  assert.equal(opts.takeoverBody.agent_type, 'coding')
  assert.equal(opts.log.filter((l) => l === 'POST takeover').length, 1, '只发一次接管写请求')
  assert.ok(opts.log.includes('POST invalidate'), '接管成功后的写操作应失效对应 pipeline 缓存')
})

test('requestTakeover：预检刷新失败 → 不发写请求（state_unavailable）', async () => {
  const opts = { pipeline: pipelineData('coding'), sessions: [], pipelineFail: true }
  const mod = await loadFlowWithFetch(opts)

  const r = await mod.requestTakeover({
    owner: 'o', repo: 'r', number: '5', agentType: 'coding', platform: 'gitcode',
  })

  assert.equal(r.ok, false)
  assert.equal(r.code, 'state_unavailable')
  assert.equal(opts.log.includes('POST takeover'), false, '取不到最新状态时不得盲发接管')
  assert.match(String(mod.getNotice()), /接管失败/)
})

test('requestTakeover：takeover-list 失败(null) 不误判冲突；有 active 接管才拦', async () => {
  const opts = { pipeline: pipelineData('coding'), sessions: [], sessionsFail: true }
  const mod = await loadFlowWithFetch(opts)
  const allowed = await mod.requestTakeover({
    owner: 'o', repo: 'r', number: '5', agentType: 'coding', platform: 'gitcode',
  })
  assert.equal(allowed.ok, true, '列表查询失败不得判为「无接管」而误拦截')

  const opts2 = { pipeline: pipelineData('coding'), sessions: [{ id: 'tkos_active' }] }
  const mod2 = await loadFlowWithFetch(opts2)
  const blocked = await mod2.requestTakeover({
    owner: 'o', repo: 'r', number: '5', agentType: 'coding', platform: 'gitcode',
  })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.code, 'taken_by_other')
  assert.equal(opts2.log.includes('POST takeover'), false)
})