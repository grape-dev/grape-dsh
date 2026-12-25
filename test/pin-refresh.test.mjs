/**
 * 观察卡刷新降级（Issue #81）。
 *
 * seam：`src/pin-refresh.ts` —— 纯函数（旧值保留 / stale 标记 / 过期阈值），
 * client 侧 `pins-store.ts` 只做接线；阈值与 #65 的 `EVENTS_STALE_MS`（5min）同源，
 * 不重新引入已在 #65 复审撤回的 15s 短 TTL。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  PIN_STALE_MS,
  pinFailurePatch,
  pinFreshness,
  pinSuccessPatch,
} from '../lib/pin-refresh.js'
import { EVENTS_STALE_MS } from '../lib/event-page.js'
import { CACHE_TTL_MS as PANEL_CACHE_TTL_MS } from '../lib/panel-api.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '..')

test('过期阈值沿用 #65 口径（5min），不重新引入 15s 短 TTL', () => {
  assert.equal(PIN_STALE_MS, EVENTS_STALE_MS)
  assert.equal(PIN_STALE_MS, PANEL_CACHE_TTL_MS)
  assert.equal(PIN_STALE_MS, 300_000)
  assert.ok(PIN_STALE_MS > 15_000, '不得回退到 15s 短 TTL')
})

test('pinFreshness：采集时间可见，超过阈值标 stale；失败标记立即 stale', () => {
  const fresh = pinFreshness({ data: { a: 1 }, updatedAt: 1_000, stale: false }, 2_000)
  assert.deepEqual(fresh, { ageMs: 1_000, stale: false })
  const late = pinFreshness({ data: { a: 1 }, updatedAt: 1_000, stale: false }, 1_000 + PIN_STALE_MS + 1)
  assert.equal(late.stale, true, '超过阈值必须提前标可能过期')
  assert.equal(pinFreshness({ data: {}, updatedAt: 1_000 }, 1_000 + PIN_STALE_MS).stale, false, '恰好等于阈值不算过期')
  const failed = pinFreshness({ data: { a: 1 }, updatedAt: 1_000, stale: true }, 2_000)
  assert.equal(failed.stale, true, '刷新失败保留的旧值必须标 stale（不等阈值）')
  assert.deepEqual(pinFreshness({ data: null, updatedAt: 0, stale: true }, 2_000), { ageMs: null, stale: false },
    '从未取到数据时不假装有旧数据')
})

test('pinSuccessPatch：成功取数重置 stale/staleSince/error 并刷新 updatedAt', () => {
  const patch = pinSuccessPatch({ a: 1 }, 5_000)
  assert.equal(patch.loading, false)
  assert.equal(patch.error, null)
  assert.deepEqual(patch.data, { a: 1 })
  assert.equal(patch.updatedAt, 5_000)
  assert.equal(patch.stale, false)
  assert.equal(patch.staleSince, null)
})

test('pinFailurePatch：失败保留旧值 + stale + 记首次失败时间（不清空 data）', () => {
  const first = pinFailurePatch({ data: { a: 1 }, stale: false, staleSince: null }, { error: 'CLI 超时', now: 7_000 })
  assert.equal(first.loading, false)
  assert.equal(first.error, 'CLI 超时')
  assert.equal(first.stale, true)
  assert.equal(first.staleSince, 7_000)
  assert.equal('data' in first, false, '失败 patch 不得携带 data:null 覆盖旧值')

  const again = pinFailurePatch({ data: { a: 1 }, stale: true, staleSince: 7_000 }, { error: null, now: 9_000 })
  assert.equal(again.stale, true)
  assert.equal(again.staleSince, 7_000, '连续失败保留首次失败时间')
  assert.equal(again.error, null, '静默失败不改写可读 error')

  const empty = pinFailurePatch({ data: null, stale: false, staleSince: null }, { error: '失败', now: 7_000 })
  assert.equal(empty.stale, false, '从未成功过的卡不标 stale')
  assert.equal(empty.staleSince, null)
})

test('pins-store 接线：fetchPin/fetchPinSilent 失败不清空 data，统一标 stale；卡片展示「可能过期」', () => {
  const store = readFileSync(join(repoRoot, 'src', 'client', 'pins-store.ts'), 'utf8')
  assert.match(store, /from '\.\.\/pin-refresh\.js'/, 'pins-store 必须消费纯函数刷新降级模块')
  assert.doesNotMatch(store, /data:\s*null\s*\}\)/, '失败路径不得再清空 data（fetchPin/fetchPinSilent 同口径）')
  assert.match(store, /pinFailurePatch\(/, '失败路径统一走 pinFailurePatch（保留旧值 + stale）')
  assert.match(store, /pinSuccessPatch\(/, '成功路径统一走 pinSuccessPatch（清 stale + 记采集时间）')
  assert.match(store, /fetchPinSilent[\s\S]*?catch[\s\S]*?pinFailurePatch|catch[\s\S]*?pinFailurePatch/,
    'fetchPinSilent 静默 catch 也要标 stale')
  assert.match(store, /pinFreshness\(/, 'pinSummary 必须给出过期判定')

  const panel = readFileSync(join(repoRoot, 'src', 'client', 'GrapeFocusPanel.tsx'), 'utf8')
  assert.match(panel, /可能过期/, '卡片必须展示「可能过期」标识')
})