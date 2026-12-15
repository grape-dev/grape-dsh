/**
 * 客户端埋点入口（client 半）。
 *
 * 约定（方案 §7.3 / §7.4）：
 * - 页面 PV 统一走 `useTrackPage(pageId)`，由 SDK 做 1.5s 同页去重；
 * - 动作事件在每个 handler 第一行显式 `track(...)`；
 * - 不读配置、不持凭据：网络只经宿主的 `/grape-worker-api/track`；
 * - 任何异常都吞掉——埋点绝不能影响面板。
 */
import { createTracker, hostRoute } from '../track/index.js'
import { useEffect, useRef } from 'react'

const ENABLED_KEY = 'grape.track.enabled.v1'
/**
 * 插件版本：由 `scripts/build-client.mjs` 用 esbuild define 从 package.json 注入。
 * 不要再硬编码——硬编码必然在发版后过期，把「版本分布」永久钉在旧版本上（实测踩过）。
 * 本地 ts 直接跑（不经 esbuild）时兜底 'dev'，不会把 undefined 送进埋点。
 */
declare const __PLUGIN_VERSION__: string | undefined
export const PLUGIN_VERSION: string =
  typeof __PLUGIN_VERSION__ === 'string' && __PLUGIN_VERSION__ ? __PLUGIN_VERSION__ : 'dev'

type Tracker = ReturnType<typeof createTracker>

let singleton: Tracker | null = null

/** 用户级开关：配置页写入；缺省开启（方案决策 10）。 */
export function isTrackEnabled(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true
    return localStorage.getItem(ENABLED_KEY) !== '0'
  } catch {
    return true
  }
}

export function setTrackEnabled(enabled: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ENABLED_KEY, enabled ? '1' : '0')
    }
  } catch {
    /* 隐私模式等：忽略 */
  }
  if (!enabled) singleton?.disable()
  else singleton?.enable()
}

/** 取（或惰性创建）单例。创建失败一律返回 null，调用方必须容忍。 */
export function getTracker(): Tracker | null {
  if (singleton) return singleton
  try {
    if (typeof window === 'undefined' || !isTrackEnabled()) return null
    singleton = createTracker({
      app: { id: 'grape-dsh', version: PLUGIN_VERSION, channel: 'dsh' },
      transport: hostRoute('grape-worker-api/track', { timeoutMs: 2000 }),
      enabled: true,
      flushIntervalMs: 5000,
      batchSize: 20,
    })
  } catch (err) {
    console.warn(`[grape-dsh] track init failed: ${String(err).slice(0, 120)}`)
    singleton = null
  }
  return singleton
}

/** 动作事件：在 handler 第一行调用，永不抛。 */
export function track(
  name: string,
  props?: Record<string, unknown>,
  opts?: { repoRef?: string },
): void {
  try {
    getTracker()?.event(name, props, opts)
  } catch {
    /* 静默 */
  }
}

/**
 * 页面 PV：视图挂载 / 模式切换时调用一次。
 * 同页 1.5s 去重由 SDK 内部完成，这里只负责"每次进入计一次"。
 */
export function useTrackPage(pageId: string): void {
  useEffect(() => {
    try {
      getTracker()?.pageview(pageId)
    } catch {
      /* 静默 */
    }
  }, [pageId])
}

/** 卸载时冲刷（面板关闭前把队列发出去）。 */
export async function shutdownTracking(): Promise<void> {
  try {
    await singleton?.shutdown()
  } catch {
    /* 静默 */
  }
  singleton = null
}

/** 把错误文案归一到枚举（方案 §5.4 `ui.error.code`）——不把原文上报。 */
function classifyErrorCode(message: string): string {
  const m = message.toLowerCase()
  if (/\b5\d\d\b|server error|bad gateway|网关/.test(m)) return 'HTTP_5XX'
  if (/\b4\d\d\b|unauthorized|forbidden|未配置|no_token|token/.test(m)) {
    return /401|403|unauthorized|forbidden|token|未配置/.test(m) ? 'NO_TOKEN' : 'HTTP_4XX'
  }
  if (/timeout|超时|timed out/.test(m)) return 'TIMEOUT'
  if (/schema|解析|unexpected token|json/.test(m)) return 'SCHEMA'
  return 'UNKNOWN'
}

/**
 * 阻断性错误上报：同一个错误文案只记一次（重复渲染不刷量）。
 * surface 取值见事件目录：panel / browse / live / machine / chat / config / takeover。
 */
export function useTrackError(surface: string, message: string | null | undefined): void {
  const last = useRef<string>('')
  useEffect(() => {
    const m = String(message || '').trim()
    if (!m || m === last.current) return
    last.current = m
    track('ui.error', { surface, code: classifyErrorCode(m) })
  }, [surface, message])
}