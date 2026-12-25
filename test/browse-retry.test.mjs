/**
 * 根视图重取判定（防"请求风暴"）单测。
 *
 * 背景：2026-12-02 实测删 token 后，浏览页 30 秒内打出 1200+ 次 502 ——
 * 原因是"失败且无数据"被当成"应该重取"，而判定位于渲染路径上，形成自激循环。
 * 这组用例把三道门钉死：在飞 / 有数据 / 冷却期。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { ROOT_RETRY_COOLDOWN_MS, shouldAutoRefetchRoot } from '../lib/browse-retry.js'

const base = {
  hasState: true,
  error: null,
  hasData: false,
  inflight: false,
  sinceFailMs: null,
}

test('首次（无状态）→ 应该去取', () => {
  assert.equal(shouldAutoRefetchRoot({ ...base, hasState: false }), true)
})

test('请求在飞 → 不取（防重入）', () => {
  assert.equal(shouldAutoRefetchRoot({ ...base, hasState: false, inflight: true }), false)
  assert.equal(shouldAutoRefetchRoot({ ...base, error: 'boom', sinceFailMs: 60_000, inflight: true }), false)
})

test('有可展示数据 → 不自动取（交给 SWR / 手动刷新）', () => {
  assert.equal(shouldAutoRefetchRoot({ ...base, hasData: true }), false)
  assert.equal(shouldAutoRefetchRoot({ ...base, hasData: true, error: 'old', sinceFailMs: 60_000 }), false)
})

test('有状态、无数据、且没有错误 → 不取（加载中或从未开始）', () => {
  assert.equal(shouldAutoRefetchRoot({ ...base }), false)
})

test('失败后在冷却期内 → 不取（这就是那条风暴的直接原因）', () => {
  assert.equal(
    shouldAutoRefetchRoot({ ...base, error: 'token 未配置', sinceFailMs: 0 }),
    false,
  )
  assert.equal(
    shouldAutoRefetchRoot({ ...base, error: 'token 未配置', sinceFailMs: ROOT_RETRY_COOLDOWN_MS - 1 }),
    false,
  )
})

test('失败且冷却已过 → 允许再试一次', () => {
  assert.equal(
    shouldAutoRefetchRoot({ ...base, error: 'token 未配置', sinceFailMs: ROOT_RETRY_COOLDOWN_MS }),
    true,
  )
})

test('有错误但不知失败时间（sinceFailMs=null）→ 允许取一次', () => {
  assert.equal(shouldAutoRefetchRoot({ ...base, error: 'boom', sinceFailMs: null }), true)
})

test('冷却时长可注入', () => {
  const input = { ...base, error: 'boom', sinceFailMs: 5_000 }
  assert.equal(shouldAutoRefetchRoot({ ...input, cooldownMs: 10_000 }), false)
  assert.equal(shouldAutoRefetchRoot({ ...input, cooldownMs: 1_000 }), true)
})

test('模拟渲染循环：连续 200 次判定最多只放行冷却后的一两次', () => {
  // 场景：一次失败后，渲染路径被反复调用（真实的 1200+ 次就是这个形状）
  let allowed = 0
  const sinceFailMs = 0
  for (let i = 0; i < 200; i++) {
    if (shouldAutoRefetchRoot({ ...base, error: 'token 未配置', sinceFailMs })) allowed++
  }
  assert.equal(allowed, 0, '冷却期内一次都不该放行')
})