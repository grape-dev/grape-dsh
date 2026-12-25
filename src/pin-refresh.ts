/**
 * 观察卡（pin）刷新降级语义（Issue #81）。
 *
 * 原实现失败路径分叉：`fetchPin` 失败把 `data` 置 null（正在看的卡整块消失），
 * `fetchPinSilent` 静默 catch 保留旧值却没有任何过期标识；用户会把旧数据当现状。
 * 现在统一为「保留旧值 + stale 标记 + 可能过期」：
 *
 *   · 成功 → 换数据、清 stale、记采集时间（updatedAt）；
 *   · 失败 → 保留旧 `data`、标 `stale=true` 并记首次失败时间（`staleSince`），
 *     卡片据此展示「可能过期」；
 *   · 过期阈值与 #65 的 `EVENTS_STALE_MS` / 宿主 `CACHE_TTL_MS`（5min）同源，
 *     不重新引入已在 #65 复审撤回的 15s 短 TTL。
 *
 * 纯函数模块（随 tsc 产出 `lib/pin-refresh.js`，可 node:test 直接覆盖）；
 * `src/client/pins-store.ts` 只做接线。
 */

import { EVENTS_STALE_MS } from './event-page.js'

/** 「可能过期」阈值：与 #65 同源（5min） */
export const PIN_STALE_MS = EVENTS_STALE_MS

/** 刷新相关的最小 pin 视图 */
export interface PinRefreshState {
  data?: unknown
  /** 最后一次成功取数的时间戳（ms） */
  updatedAt?: number
  stale?: boolean
  /** 首次失败时间（ms）；成功即清空 */
  staleSince?: number | null
}

/** 采集时间 / 年龄 / 是否可能过期（纯函数，与 event-page.eventsFreshness 同口径） */
export function pinFreshness(
  pin: PinRefreshState | undefined,
  now: number,
): { ageMs: number | null; stale: boolean } {
  if (pin?.data == null) return { ageMs: null, stale: false }
  const at = typeof pin.updatedAt === 'number' && pin.updatedAt > 0 ? pin.updatedAt : null
  const ageMs = at === null ? null : Math.max(0, now - at)
  const expired = ageMs !== null && ageMs > PIN_STALE_MS
  return { ageMs, stale: pin.stale === true || expired }
}

/** 成功取数后的状态 patch（可直接并入 Pin） */
export interface PinSuccessPatch {
  loading: false
  error: null
  data: unknown
  updatedAt: number
  stale: false
  staleSince: null
}

/** 成功取数：换数据、清 stale / staleSince、记采集时间 */
export function pinSuccessPatch(data: unknown, now: number): PinSuccessPatch {
  return {
    loading: false,
    error: null,
    data,
    updatedAt: now,
    stale: false,
    staleSince: null,
  }
}

/** 失败后的状态 patch（**不含 data**：保留旧值，不覆盖） */
export interface PinFailurePatch {
  loading: false
  error: string | null
  stale: boolean
  staleSince: number | null
}

/**
 * 取数失败：保留旧 data（patch 里不写 data），有过旧数据才标 stale 并记首次失败时间；
 * 从未成功过（data == null）不假装存在过期数据。
 *
 * `error` 传 null 表示静默失败（轮询 catch）：不改写已有的可读错误文案。
 */
export function pinFailurePatch(
  prev: PinRefreshState | undefined,
  opts: { error: string | null; now: number },
): PinFailurePatch {
  const hasData = prev?.data != null
  return {
    loading: false,
    error: opts.error,
    stale: hasData,
    staleSince: hasData ? (prev?.staleSince ?? opts.now) : null,
  }
}