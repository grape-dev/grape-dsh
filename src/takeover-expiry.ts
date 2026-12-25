/**
 * 接管态过期判定（Issue #80，纯模块）。
 *
 * 服务端 active 会话带 `token_expires_at`（Unix 秒）。租约过期被 sweeper 回收重派后，
 * 前端若只等 15s 轮询/刷新，预览（无接管条）会长期残留「接管中」按钮。
 * 这里提供统一口径：`exp>0 && exp*1000 <= now` 即视为过期；无 exp（旧响应/未知）不判过期，
 * 避免把有效接管误清。
 */

export interface TakeoverExpiryInfo {
  /** 服务端 `token_expires_at`（Unix 秒）；缺省/0 表示未知 */
  exp?: number
}

/** 到期时间戳（毫秒）；未知/非法返回 null */
export function takeoverExpiresAtMs(info: TakeoverExpiryInfo | null | undefined): number | null {
  const exp = info?.exp
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp <= 0) return null
  return exp * 1000
}

/** 是否已过期：到期时刻 <= 当前时间 */
export function isTakeoverExpired(info: TakeoverExpiryInfo | null | undefined, nowMs: number = Date.now()): boolean {
  const at = takeoverExpiresAtMs(info)
  if (at === null) return false
  return at <= nowMs
}

/** 读取共享态时归一：过期 → null（视为无接管）；未过期/未知 → 原样 */
export function effectiveTakeoverInfo<T extends TakeoverExpiryInfo>(
  info: T | null | undefined,
  nowMs: number = Date.now(),
): T | null {
  if (!info) return null
  return isTakeoverExpired(info, nowMs) ? null : info
}