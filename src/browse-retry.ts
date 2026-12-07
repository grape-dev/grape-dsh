/**
 * 「这次渲染还要不要自动重取根视图」——纯判定，零依赖（可被单测直接钉死）。
 *
 * 历史教训（2026-12-02 实测）：这段判断原先内联在 browse-store 的 ensureRootLoaded 里，
 * 条件只有 `!current || (current.error && current.data == null)`，而该函数位于渲染路径上：
 *
 *   渲染 → 请求 → 502 → 写 error(无数据) → emit → 重渲染 → 再请求 → ∞
 *
 * 30 秒内打出 1200+ 次 502（DevTools 里肉眼可见的"一直在调接口"）。
 *
 * 现在的门（缺一不可）：
 * 1. 已有请求在飞 → 不再发起
 * 2. 有可展示数据 → 不自动取（交给 SWR / 手动刷新）
 * 3. 上次失败仍在冷却期 → 不自动取（用户仍可用 force 手动重试，不受此限）
 */

/** 根视图失败后的自动重取冷却（毫秒） */
export const ROOT_RETRY_COOLDOWN_MS = 30_000

export interface AutoRefetchInput {
  /** 是否有该视图的状态条目 */
  hasState: boolean
  /** 上次错误文案（null = 无错误） */
  error: string | null
  /** 是否有可展示数据 */
  hasData: boolean
  /** 是否有请求在飞 */
  inflight: boolean
  /** 距上次失败多少毫秒；从未失败传 null */
  sinceFailMs: number | null
  /** 冷却时长（默认 ROOT_RETRY_COOLDOWN_MS） */
  cooldownMs?: number
}

export function shouldAutoRefetchRoot(input: AutoRefetchInput): boolean {
  if (input.inflight) return false
  if (input.hasData) return false
  // 首次（无状态）→ 该取
  if (!input.hasState) return true
  // 有状态但无数据：只有「上次失败且已过冷却」才重取
  if (!input.error) return false
  const cooldown = input.cooldownMs ?? ROOT_RETRY_COOLDOWN_MS
  if (input.sinceFailMs == null) return true
  return input.sinceFailMs >= cooldown
}