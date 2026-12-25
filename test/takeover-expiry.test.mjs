/**
 * Issue #80：接管态过期字段 / 过期与空列表清理 / 可见性校验。
 *
 * 覆盖：
 *   · 纯判定：exp 过期即视为无效（无 exp 视为未知 → 不判过期）；
 *   · 共享态：过期写入/读取即清，空列表（setTakeoverSession(null)）清共享态并删 localStorage 底稿；
 *   · pruneExpiredTakeovers：批量清过期态+底稿；
 *   · reconcileTakeoverState：服务端空列表/不含本会话 → 清；takeover-list 失败(null) → 保留；
 *   · 源码接线：FocusBody 挂载/visibilitychange 校验（含 bare 预览）、TakeoverBar 传 exp。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { isTakeoverExpired, effectiveTakeoverInfo } from '../lib/takeover-expiry.js'
import { installBrowserGlobals, loadClientModule } from './client-bundle.mjs'

const nowSec = () => Math.floor(Date.now() / 1000)

test('isTakeoverExpired：exp 到期（<=now）为过期；无 exp 不判过期', () => {
  const now = 1_700_000_000_000
  assert.equal(isTakeoverExpired({ exp: 1_700_000_000 }, now), true, 'exp*1000 === now 视为已过期')
  assert.equal(isTakeoverExpired({ exp: 1_700_000_001 }, now), false)
  assert.equal(isTakeoverExpired({ exp: 0 }, now), false)
  assert.equal(isTakeoverExpired({}, now), false)
  assert.equal(isTakeoverExpired(null, now), false)
})

test('effectiveTakeoverInfo：过期返回 null，未过期原样返回', () => {
  const now = 1_700_000_000_000
  assert.equal(effectiveTakeoverInfo({ id: 't1', exp: 1_699_999_999 }, now), null)
  const live = { id: 't2', exp: 1_700_000_010 }
  assert.deepEqual(effectiveTakeoverInfo(live, now), live)
  assert.deepEqual(effectiveTakeoverInfo(null, now), null)
})

test('takeover-store：空列表/过期清共享态与 localStorage 底稿；prune 按过期清理', async () => {
  installBrowserGlobals()
  const mod = await loadClientModule(
    "export * from './src/client/takeover-store.ts'\n",
    { cacheKey: 'takeover-store' },
  )
  const key = 'o/r#5'
  const draftKey = 'grape.takeover.o/r#5'
  localStorage.setItem(draftKey, JSON.stringify({ id: 'tkos_1', agent: 'coding', issue: '5' }))

  // 空列表（服务端无 active）→ 清共享态 + 删底稿
  mod.setTakeoverSession('o/r', '5', { id: 'tkos_1', agent: 'coding', local: '', ready: false, exp: nowSec() + 3600 })
  assert.equal(mod.takeoverEntry('o/r', '5').info.id, 'tkos_1')
  assert.ok(localStorage.getItem(draftKey), '未清前底稿存在')
  mod.setTakeoverSession('o/r', '5', null)
  assert.equal(mod.takeoverEntry('o/r', '5').info, null, '空列表必须清除节点「接管中」')
  assert.equal(localStorage.getItem(draftKey), null, '空列表必须清除 localStorage 底稿')

  // 过期写入即清（exp 已过期）
  localStorage.setItem(draftKey, '{"id":"tkos_1"}')
  mod.setTakeoverSession('o/r', '5', { id: 'tkos_1', agent: 'coding', local: '', ready: false, exp: nowSec() - 10 })
  assert.equal(mod.takeoverEntry('o/r', '5').info, null, '过期接管态不得写入')
  assert.equal(localStorage.getItem(draftKey), null, '过期写入也必须清底稿')

  // 保存时未过期，但读取时已过期
  localStorage.setItem(draftKey, '{"id":"tkos_2"}')
  const exp = nowSec() + 60
  mod.setTakeoverSession('o/r', '5', { id: 'tkos_2', agent: 'coding', local: '', ready: false, exp })
  assert.ok(mod.takeoverEntry('o/r', '5', exp * 1000 + 1000).info === null, '读取时已过期必须视为无接管')
  const cleared = mod.pruneExpiredTakeovers(exp * 1000 + 1000)
  assert.deepEqual(cleared, [key], 'prune 返回被清理的键')
  assert.equal(mod.takeoverEntry('o/r', '5', exp * 1000 + 1000).info, null)
  assert.equal(localStorage.getItem(draftKey), null, 'prune 同时删 localStorage 底稿')
})

async function loadReconcile(fetchImpl) {
  installBrowserGlobals()
  globalThis.fetch = fetchImpl
  return loadClientModule(
    "export { setTakeoverSession, takeoverEntry, pruneExpiredTakeovers } from './src/client/takeover-store.ts'\n" +
      "export { reconcileTakeoverState } from './src/client/takeover-flow.ts'\n",
    { cacheKey: 'takeover-reconcile' },
  )
}

function takeoverListResponse(sessions) {
  return async () => ({ ok: true, status: 200, json: async () => ({ ok: true, sessions }) })
}

test('reconcileTakeoverState：服务端返回空列表 → 清除共享态与底稿（预览无接管条也生效）', async () => {
  const mod = await loadReconcile(takeoverListResponse([]))
  const exp = nowSec() + 3600
  localStorage.setItem('grape.takeover.o/r#5', '{"id":"tkos_1"}')
  mod.setTakeoverSession('o/r', '5', { id: 'tkos_1', agent: 'coding', local: '', ready: false, exp })
  assert.ok(mod.takeoverEntry('o/r', '5').info)

  await mod.reconcileTakeoverState('o/r', '5', 'gitcode')
  assert.equal(mod.takeoverEntry('o/r', '5').info, null)
  assert.equal(localStorage.getItem('grape.takeover.o/r#5'), null)
})

test('reconcileTakeoverState：takeover-list 失败(null) 不得误清有效接管', async () => {
  const mod = await loadReconcile(async () => ({ ok: false, status: 502, json: async () => ({ ok: false }) }))
  mod.setTakeoverSession('o/r', '5', { id: 'tkos_keep', agent: 'coding', local: '', ready: false, exp: nowSec() + 3600 })
  await mod.reconcileTakeoverState('o/r', '5', 'gitcode')
  assert.equal(mod.takeoverEntry('o/r', '5').info?.id, 'tkos_keep', '查询失败不能当作「没有接管」')
})

test('reconcileTakeoverState：服务端仍含该会话 → 保留', async () => {
  const mod = await loadReconcile(takeoverListResponse([{ id: 'tkos_live' }]))
  mod.setTakeoverSession('o/r', '5', { id: 'tkos_live', agent: 'coding', local: '', ready: false, exp: nowSec() + 3600 })
  await mod.reconcileTakeoverState('o/r', '5', 'gitcode')
  assert.equal(mod.takeoverEntry('o/r', '5').info?.id, 'tkos_live')
})

test('reconcileTakeoverState：本地 exp 已过期 → 直接清态，不依赖服务端', async () => {
  let fetched = 0
  const mod = await loadReconcile(async () => { fetched += 1; return { ok: false, status: 500, json: async () => ({}) } })
  mod.setTakeoverSession('o/r', '5', { id: 'tkos_old', agent: 'coding', local: '', ready: false, exp: nowSec() - 1 })
  assert.equal(mod.takeoverEntry('o/r', '5').info, null)
  await mod.reconcileTakeoverState('o/r', '5', 'gitcode')
  assert.equal(mod.takeoverEntry('o/r', '5').info, null)
  assert.equal(fetched, 0, '本地已过期无需再请求服务端')
})

test('接线：TakeoverBar 同步共享态时带 exp；FocusBody 挂载/可见性校验（bare 预览同样生效）', () => {
  const panel = readFileSync(new URL('../src/client/GrapeFocusPanel.tsx', import.meta.url), 'utf8')
  const barStart = panel.indexOf('function TakeoverBar')
  const barEnd = panel.indexOf('\nfunction ', barStart + 10)
  const bar = panel.slice(barStart, barEnd === -1 ? undefined : barEnd)
  assert.match(bar, /setTakeoverSession\(repoStr, issueNum,[\s\S]*?exp:\s*Number\(one\.token_expires_at \|\| 0\)/,
    'TakeoverBar 写共享态必须带服务端 token_expires_at 作为 exp')
  assert.match(panel, /reconcileTakeoverState/, 'FocusBody 必须调用共享态校验（含无接管条的 bare 预览）')
  assert.match(panel, /visibilitychange/, '面板可见性变化时必须校验接管态')
  assert.match(panel, /<FocusBody focus=\{props\.focus\} bare \/>/, 'bare 预览渲染保持不变')
})