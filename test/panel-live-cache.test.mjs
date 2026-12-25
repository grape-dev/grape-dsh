/**
 * Issue #80：面板实时代理缓存新鲜度（panel-api）。
 *
 * 覆盖：
 *   · 实时/预览路由（/issues、/focus）短 TTL（15s）生效，静态路由仍 5min；
 *   · force=1 精确强制 miss；
 *   · 写操作后（POST /invalidate）精确失效 pipeline / events 缓存，不误伤其他路由；
 *   · 失败路径：invalid 参数 400、/invalidate 只接受 POST。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CACHE_TTL_MS,
  LIVE_TTL_MS,
  createPanelApiHandler,
} from '../lib/panel-api.js'
import * as panelApi from '../lib/panel-api.js'

const CONFIG = { bin: 'grape', baseUrl: 'https://grape.example.com', token: 'grape_secret_value', timeout: 30 }

function call(handler, path, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = { method, url: path }
    const res = {
      status: 0,
      headers: null,
      writeHead(status, headers) { this.status = status; this.headers = headers },
      end(text) {
        try { resolve({ status: this.status, body: JSON.parse(text) }) } catch (err) { reject(err) }
      },
    }
    handler(req, res).catch(reject)
  })
}

function tickingDeps() {
  const clock = { t: 1_000 }
  const calls = { issues: 0, pipeline: 0, events: 0, repos: 0, other: 0 }
  const deps = {
    now: () => clock.t,
    log: () => {},
    hostFetch: {
      issuesList: async () => { calls.issues += 1; return { data: { issues: [], total: 0 }, hostMs: 5 } },
      pipeline: async () => { calls.pipeline += 1; return { data: { segments: [] }, hostMs: 5 } },
      reposManaged: async () => { calls.repos += 1; return { data: { repos: [] }, hostMs: 5 } },
    },
    exec: async (_cfg, args) => {
      if (args[0] === 'issues' && args[1] === 'events') {
        calls.events += 1
        return { events: [{ seq: 1 }], segments: [{ seq: 1 }], total: 1 }
      }
      calls.other += 1
      throw new Error(`unexpected CLI: ${args.join(' ')}`)
    },
  }
  return { deps, clock, calls }
}

test('常量：实时/预览短 TTL=15s；静态基线仍是 5min', () => {
  assert.equal(LIVE_TTL_MS, 15_000, '实时/预览路由短 TTL 应为 15s')
  assert.equal(CACHE_TTL_MS, 300_000, '静态路由基线 5min 不得改动')
})

test('预览路由 /issues：14s 命中、16s 过期重取；force=1 强制 miss', async () => {
  const { deps, clock, calls } = tickingDeps()
  const handler = createPanelApiHandler(() => CONFIG, deps)

  const first = await call(handler, '/grape-panel-api/issues?owner=o&repo=r')
  assert.equal(first.status, 200)
  assert.equal(first.body.timing.cache, 'miss')
  assert.equal(calls.issues, 1)

  clock.t += 14_000
  const hit = await call(handler, '/grape-panel-api/issues?owner=o&repo=r')
  assert.equal(hit.body.timing.cache, 'hit', '15s 窗口内必须命中')
  assert.equal(calls.issues, 1)

  clock.t += 2_000 // 累计 16s，超过短 TTL
  const miss = await call(handler, '/grape-panel-api/issues?owner=o&repo=r')
  assert.equal(miss.body.timing.cache, 'miss', '超过 15s 必须重取，不能沿用 5min 陈旧数据')
  assert.equal(calls.issues, 2)

  const forced = await call(handler, '/grape-panel-api/issues?owner=o&repo=r&force=1')
  assert.equal(forced.body.timing.cache, 'miss', 'force=1 必须精确失效')
  assert.equal(calls.issues, 3)
})

test('实时路由 /focus：短 TTL 生效（14s hit / 16s miss）', async () => {
  const { deps, clock, calls } = tickingDeps()
  const handler = createPanelApiHandler(() => CONFIG, deps)

  const first = await call(handler, '/grape-panel-api/focus?owner=o&repo=r&number=1')
  assert.equal(first.status, 200)
  assert.equal(calls.pipeline, 1)

  clock.t += 14_000
  const hit = await call(handler, '/grape-panel-api/focus?owner=o&repo=r&number=1')
  assert.equal(hit.status, 200)
  assert.equal(calls.pipeline, 1, '15s 内二次打开命中')

  clock.t += 2_000
  const miss = await call(handler, '/grape-panel-api/focus?owner=o&repo=r&number=1')
  assert.equal(miss.status, 200)
  assert.equal(calls.pipeline, 2, '超过 15s 必须重取')
})

test('短 TTL 可注入覆盖（liveTtlMs）；未注入时默认 LIVE_TTL_MS', async () => {
  const clock = { t: 1_000 }
  let n = 0
  const handler = createPanelApiHandler(() => CONFIG, {
    now: () => clock.t,
    liveTtlMs: 5_000,
    log: () => {},
    hostFetch: {
      issuesList: async () => { n += 1; return { data: { issues: [] }, hostMs: 1 } },
    },
  })
  await call(handler, '/grape-panel-api/issues?owner=o&repo=r')
  clock.t += 4_000
  assert.equal((await call(handler, '/grape-panel-api/issues?owner=o&repo=r')).body.timing.cache, 'hit')
  clock.t += 2_000
  assert.equal((await call(handler, '/grape-panel-api/issues?owner=o&repo=r')).body.timing.cache, 'miss')
  assert.equal(n, 2)
})

test('写操作后失效：POST /invalidate 精确删 pipeline 缓存，不伤 issues 缓存', async () => {
  const { deps, clock, calls } = tickingDeps()
  const handler = createPanelApiHandler(() => CONFIG, deps)

  await call(handler, '/grape-panel-api/pipeline?owner=o&repo=r&number=1')
  await call(handler, '/grape-panel-api/issues?owner=o&repo=r')
  assert.equal(calls.pipeline, 1)
  assert.equal(calls.issues, 1)

  clock.t += 1_000
  const inv = await call(
    handler,
    '/grape-panel-api/invalidate?owner=o&repo=r&number=1&target=pipeline',
    'POST',
  )
  assert.equal(inv.status, 200, '本地缓存失效是合法写后动作')
  assert.equal(inv.body.ok, true)
  assert.deepEqual(inv.body.data.invalidated, ['pipeline:o/r#1'])

  const pipe = await call(handler, '/grape-panel-api/pipeline?owner=o&repo=r&number=1')
  assert.equal(pipe.body.timing.cache, 'miss', '写后下一次 pipeline 必须重取')
  assert.equal(calls.pipeline, 2)

  const issues = await call(handler, '/grape-panel-api/issues?owner=o&repo=r')
  assert.equal(issues.body.timing.cache, 'hit', '失效必须精确到 pipeline 键，不误伤 issues')
  assert.equal(calls.issues, 1)
})

test('POST /invalidate：target=events 删事件缓存；all 同时删两条；缺参数/非法值 400；GET 405', async () => {
  const { deps, calls } = tickingDeps()
  const handler = createPanelApiHandler(() => CONFIG, deps)
  await call(handler, '/grape-panel-api/events?owner=o&repo=r&number=1')
  assert.equal(calls.events, 1)

  const inv = await call(handler, '/grape-panel-api/invalidate?owner=o&repo=r&number=1&target=events', 'POST')
  assert.equal(inv.status, 200)
  assert.deepEqual(inv.body.data.invalidated, ['events:o/r#1'])
  const ev = await call(handler, '/grape-panel-api/events?owner=o&repo=r&number=1')
  assert.equal(ev.body.timing.cache, 'miss')
  assert.equal(calls.events, 2)

  const all = await call(handler, '/grape-panel-api/invalidate?owner=o&repo=r&number=1&target=all', 'POST')
  assert.equal(all.status, 200)
  assert.deepEqual(all.body.data.invalidated.sort(), ['events:o/r#1', 'pipeline:o/r#1'])

  for (const q of ['', 'owner=o', 'owner=o&repo=r', 'owner=o&repo=r&number=1&target=bogus']) {
    const bad = await call(handler, `/grape-panel-api/invalidate?${q}`, 'POST')
    assert.equal(bad.status, 400, `invalidate?${q} 应 400`)
    assert.equal(bad.body.code, 'invalid-param')
  }
  const get = await call(handler, '/grape-panel-api/invalidate?owner=o&repo=r&number=1&target=pipeline', 'GET')
  assert.equal(get.status, 405, 'GET 不得触发缓存失效（有副作用必须是 POST）')
})

test('/health 暴露 liveTtlMs，便于排障口径对齐', async () => {
  const handler = createPanelApiHandler(() => CONFIG, { now: () => 1_000, log: () => {}, hostFetch: {} })
  const r = await call(handler, '/grape-panel-api/health')
  assert.equal(r.body.data.liveTtlMs, LIVE_TTL_MS)
})