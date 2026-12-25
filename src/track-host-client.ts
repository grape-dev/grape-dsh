/**
 * 宿主侧埋点客户端（Issue #86）。
 *
 * 与浏览器 client 半的 `src/client/track.ts` 分开：
 * - 浏览器走同源 `/grape-worker-api/track`（无凭据）；
 * - 宿主 Node 进程直连 `${baseUrl}/api/track/collect`，带 Authorization + x-grape-app/版本头
 *   （Node 宿主没有同源转发通道，不在 `grape-worker-api` 下）；
 * - device_id 持久化到 0700 目录下的 0600 文件（失败静默回落内存）；
 * - 默认开启，`GRAPE_TELEMETRY=0` 一票关；config.track.enabled=false 同样关闭；
 * - 无 token 丢样本（不创建 tracker、不抛错）；
 * - 401/403 由 Tracker 自禁用，同 token 不再重建；token 轮换后按新指纹重建。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

import { createTracker } from './track/index.js'
import { direct } from './track/index.js'
import { GRAPE_APP_ID, readPluginVersion } from './app-headers.js'

export type HostTracker = ReturnType<typeof createTracker>
export type ToolOutcome = 'ok' | 'error' | 'timeout'
export type ToolChannel = 'native' | 'cli' | 'run'

export interface EventStorage {
  get(key: string): string | null
  set(key: string, value: string): void
}

export interface HostTelemetryConfig {
  baseUrl: string
  token: string
  /** config.track.enabled；缺省视为 true */
  enabled?: boolean
  version?: string
  fetchImpl?: typeof fetch
  storage?: EventStorage
  deviceDir?: string
  now?: () => number
  flushIntervalMs?: number
  batchSize?: number
  timeoutMs?: number
  /** 测试注入；缺省读 process.env */
  env?: Record<string, string | undefined>
}

export interface ToolInvokeInfo {
  tool: string
  durationMs: number
  outcome?: ToolOutcome
  channel?: ToolChannel
  [k: string]: unknown
}

const DEFAULT_STORAGE_DIR = join(homedir(), '.grape-dsh', 'track')
const STORAGE_FILE = 'device.json'

function normalizeBase(baseUrl: string): string {
  const trimmed = String(baseUrl || '').trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  return /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
}

/** 0700 目录 + 0600 JSON 文件；任何磁盘读写失败都静默保留内存副本（回落 memoryStorage 语义）。 */
export function createNodeStorage(dir: string = DEFAULT_STORAGE_DIR): EventStorage {
  const targetDir = String(dir || DEFAULT_STORAGE_DIR)
  const file = join(targetDir, STORAGE_FILE)
  const mem = new Map<string, string>()
  let loaded = false

  const load = (): void => {
    if (loaded) return
    loaded = true
    try {
      const raw = readFileSync(file, 'utf8')
      const obj = JSON.parse(raw) as unknown
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
          if (typeof v === 'string') mem.set(k, v)
        }
      }
    } catch {
      // 首次运行/文件损坏/不可读：按空存储处理
    }
  }

  const persist = (): void => {
    try {
      if (!existsSync(targetDir)) mkdirSync(targetDir, { recursive: true, mode: 0o700 })
      try { chmodSync(targetDir, 0o700) } catch { /* Windows / 无权限 */ }
      const obj: Record<string, string> = {}
      for (const [k, v] of mem) obj[k] = v
      writeFileSync(file, JSON.stringify(obj), { mode: 0o600 })
      try { chmodSync(file, 0o600) } catch { /* Windows / 无权限 */ }
    } catch {
      // 落盘失败：内存副本仍在，本次会话 device_id 不抖动
    }
  }

  return {
    get(key: string): string | null {
      load()
      return mem.get(key) ?? null
    },
    set(key: string, value: string): void {
      load()
      mem.set(key, String(value))
      persist()
    },
  }
}

/** 默认开；config.track.enabled=false 关；GRAPE_TELEMETRY=0 一票关。 */
export function resolveTelemetryEnabled(opts: {
  configEnabled?: boolean
  env?: Record<string, string | undefined>
} = {}): boolean {
  if (opts.configEnabled === false) return false
  const env = opts.env ?? process.env
  return String(env.GRAPE_TELEMETRY ?? '').trim() !== '0'
}

export function classifyToolOutcome(err: unknown, signal?: { aborted?: boolean }): ToolOutcome {
  if (err === null || err === undefined) return 'ok'
  const e = err as { name?: string; code?: string; message?: string }
  const name = String(e?.name || '')
  const code = String(e?.code || '')
  const msg = String(e?.message ?? err ?? '')
  if (signal?.aborted || name === 'AbortError' || name === 'TimeoutError'
    || code === 'ETIMEDOUT' || /timeout|timed out|超时/i.test(msg)) return 'timeout'
  return 'error'
}

export function resolveToolChannel(opts: {
  isPoll?: unknown
  hasResolve?: boolean
  channel?: string
  explicit?: string
} = {}): ToolChannel {
  const explicit = opts.explicit ?? opts.channel
  if (explicit === 'native' || explicit === 'cli' || explicit === 'run') return explicit
  if (opts.isPoll) return 'run'
  if (opts.hasResolve) return 'cli'
  return 'native'
}

/** 创建宿主 tracker；开关关闭 / 无 baseUrl / 无 token 一律返回 null（丢样本不抛错）。 */
export function createHostTracker(cfg: HostTelemetryConfig): HostTracker | null {
  try {
    if (!resolveTelemetryEnabled({ configEnabled: cfg.enabled, env: cfg.env })) return null
    const base = normalizeBase(cfg.baseUrl)
    const token = String(cfg.token || '').trim()
    if (!base || !token) return null
    const version = String(cfg.version || readPluginVersion())
    const transport = direct({
      baseUrl: base,
      token,
      appVersion: version,
      fetchImpl: cfg.fetchImpl,
      timeoutMs: cfg.timeoutMs ?? 3000,
    })
    const storage = cfg.storage ?? createNodeStorage(cfg.deviceDir)
    return createTracker({
      app: { id: GRAPE_APP_ID, version, channel: 'dsh' },
      transport,
      storage,
      enabled: true,
      flushIntervalMs: cfg.flushIntervalMs ?? 5000,
      batchSize: cfg.batchSize ?? 20,
      now: cfg.now,
    })
  } catch {
    return null
  }
}

interface ActiveEntry {
  key: string
  tracker: HostTracker
}

type Provider = () => Partial<HostTelemetryConfig> | null

let active: ActiveEntry | null = null
let provider: Provider | null = null
const failedKeys = new Set<string>()

function tokenFingerprint(token: string): string {
  const value = String(token || '')
  if (!value) return ''
  try {
    return createHash('sha256').update(value).digest('hex').slice(0, 24)
  } catch {
    return `len${value.length}`
  }
}

function trackerKey(cfg: Partial<HostTelemetryConfig>, version: string, env: Record<string, string | undefined>): string {
  const enabled = resolveTelemetryEnabled({ configEnabled: cfg.enabled, env }) ? 'on' : 'off'
  return [normalizeBase(String(cfg.baseUrl || '')), version, tokenFingerprint(String(cfg.token || '')), enabled].join('|')
}

function disableTracker(tracker: HostTracker): void {
  try {
    (tracker as unknown as { disable?: () => unknown }).disable?.()
  } catch { /* 已禁用/已关闭 */ }
}

function isTrackerEnabled(tracker: HostTracker): boolean {
  const t = tracker as unknown as { enabled?: boolean; closed?: boolean }
  return t.enabled !== false && t.closed !== true
}

/** 取（或按配置指纹重建）宿主 tracker 单例。provider 优先于传入 cfg。 */
export function getHostTracker(cfg?: Partial<HostTelemetryConfig>): HostTracker | null {
  const provided = provider ? provider() : null
  const effective = provided ?? cfg
  if (!effective) return null
  const env = effective.env ?? process.env
  const version = String(effective.version || readPluginVersion())
  const key = trackerKey(effective, version, env)

  if (active && active.key === key) {
    if (!isTrackerEnabled(active.tracker)) {
      failedKeys.add(key)
      return null
    }
    return active.tracker
  }
  if (active) {
    if (!isTrackerEnabled(active.tracker)) failedKeys.add(active.key)
    disableTracker(active.tracker)
    active = null
  }
  if (failedKeys.has(key)) return null
  const tracker = createHostTracker({ ...effective, version, env } as HostTelemetryConfig)
  if (!tracker) return null
  active = { key, tracker }
  return tracker
}

/** 配置宿主 tracker provider（apply() 注入配置读取闭包；测试也可直接调用）。 */
export function configureHostTelemetry(fn: Provider | null): void {
  if (active) {
    disableTracker(active.tracker)
    active = null
  }
  provider = fn
}

export function resetHostTelemetry(): void {
  if (active) {
    disableTracker(active.tracker)
    active = null
  }
  failedKeys.clear()
  provider = null
}

export function getActiveHostTracker(): HostTracker | null {
  return active?.tracker ?? null
}

export async function flushHostTracker(): Promise<void> {
  const tracker = active?.tracker
  if (!tracker) return
  try { await tracker.flush() } catch { /* 静默 */ }
}

export async function shutdownHostTracker(): Promise<void> {
  const entry = active
  active = null
  if (!entry) return
  try { await entry.tracker.shutdown() } catch { /* 静默 */ }
}

/** fire-and-forget 上报一次工具调用（只带四个白名单字段，永不抛）。 */
export function reportToolInvoke(
  info: ToolInvokeInfo,
  fallbackCfg?: Partial<HostTelemetryConfig>,
): boolean {
  try {
    const tracker = getHostTracker(fallbackCfg)
    if (!tracker) return false
    const duration = Number.isFinite(Number(info.durationMs))
      ? Math.max(0, Math.round(Number(info.durationMs)))
      : 0
    const outcome: ToolOutcome = info.outcome === 'ok' || info.outcome === 'error' || info.outcome === 'timeout'
      ? info.outcome
      : 'error'
    const channel: ToolChannel = info.channel === 'native' || info.channel === 'cli' || info.channel === 'run'
      ? info.channel
      : 'native'
    return tracker.event('tool.invoke', {
      tool: String(info.tool || ''),
      duration_ms: duration,
      outcome,
      channel,
    })
  } catch {
    return false
  }
}
