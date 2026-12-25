/**
 * 埋点（grape-track）的宿主转发器（方案 §7.1）。
 *
 * 为什么在宿主做：凭据只在这一侧。浏览器（client 半）发来的请求没有任何凭证，
 * 由宿主决定走哪条通道，并给请求补上 `Authorization` / `x-grape-app`。
 *
 * 两条通道：
 * - **有 token** → `/api/track/collect`（认证通道，计 `uv_login`）
 * - **无 token** → `/api/track/collect-anon`（匿名通道，只放行 pageview / sys，
 *   且必须带服务端签发的 `device_token`；动作事件在这里直接丢弃）
 *
 * 这里只做三件事：形状裁剪（≤50 条）、注入安装渠道、分流。
 * 校验、幂等、配额、脱敏全在服务端做——客户端与服务端各一道，是纵深防御不是重复。
 */
import { normalizeBaseUrl } from './host-fetch.js'
import { appHeaders } from './app-headers.js'

export interface TrackHostDeps {
  /** 服务地址（来自 config.baseUrl） */
  baseUrl: string
  /** 用户级凭据（来自 config.token）；空串 = 未配置 */
  token: string
  /** 安装渠道：同一份插件在 DSH 桌面端 / AI Shell 里 */
  channel: 'dsh' | 'aishell'
  /** 测试注入 */
  fetchImpl?: typeof fetch
  now?: () => number
}

export interface TrackHostResult {
  status: number
  body: Record<string, unknown>
}

const MAX_BATCH = 50
const MAX_BODY = 64 * 1024
const TIMEOUT_MS = 2500
/** 设备令牌本地缓存：device_id → { token, exp }（服务端默认 24h） */
const DEVICE_TOKENS = new Map<string, { token: string; exp: number }>()

function rec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function str(v: unknown, max = 64): string {
  return typeof v === 'string' ? v.slice(0, max) : ''
}

async function postJson(
  url: string,
  payload: unknown,
  headers: Record<string, string>,
  fetchImpl?: typeof fetch,
): Promise<{ ok: boolean; status: number; json: Record<string, unknown> }> {
  const impl = fetchImpl ?? globalThis.fetch
  if (typeof impl !== 'function') return { ok: false, status: 0, json: { code: 'NO_FETCH' } }
  const ac = typeof AbortController === 'function' ? new AbortController() : null
  const timer = ac ? setTimeout(() => ac.abort(), TIMEOUT_MS) : null
  try {
    const res = await impl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(payload),
      signal: ac?.signal,
    })
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
    return { ok: res.ok, status: res.status, json }
  } catch (e) {
    return { ok: false, status: 0, json: { code: 'NETWORK', message: String((e as Error)?.message ?? e).slice(0, 120) } }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** 取（或复用缓存的）设备令牌。失败返回空串，调用方按"匿名不可用"处理。 */
async function deviceToken(
  base: string,
  deviceId: string,
  deps: TrackHostDeps,
): Promise<string> {
  const now = deps.now ? deps.now() : Date.now()
  const hit = DEVICE_TOKENS.get(deviceId)
  if (hit && hit.exp > now + 60_000) return hit.token

  const r = await postJson(
    `${base}/api/track/device-token`,
    { device_id: deviceId },
    appHeaders(),
    deps.fetchImpl,
  )
  const token = str(r.json?.device_token, 200)
  if (!r.ok || !token) return ''
  const ttl = typeof r.json?.expires_in === 'number' ? (r.json.expires_in as number) : 86_400
  DEVICE_TOKENS.set(deviceId, { token, exp: now + ttl * 1000 })
  return token
}

/** 仅测试用：清空设备令牌缓存 */
export function _resetDeviceTokenCache(): void {
  DEVICE_TOKENS.clear()
}

/**
 * 处理一次 `/grape-worker-api/track` 请求。
 *
 * ⚠️ 端点**不带版本段**：服务端 2026-12-03 把 `/api/track/v1/*` 改成了 `/api/track/*`
 * （实测 `/api/track/v1/*` 全部 404）。nginx 侧 `location /api/track/` 前缀匹配两者，无需改。
 * 若将来服务端再加版本段，这里要同步改，并注意旧版本客户端的兼容。
 * 任何异常都转成结构化的 { status, body }，绝不抛出（埋点失败不能影响面板）。
 */
export async function handleTrack(input: unknown, deps: TrackHostDeps): Promise<TrackHostResult> {
  const base = normalizeBaseUrl(deps.baseUrl || '')
  if (!base) return { status: 400, body: { ok: false, code: 'NO_BASE_URL' } }

  const body = rec(input)
  if (!body) return { status: 400, body: { ok: false, code: 'BAD_REQUEST' } }

  const rawBatch = Array.isArray(body.batch) ? body.batch : []
  const batch = rawBatch.slice(0, MAX_BATCH)
  if (batch.length === 0) return { status: 400, body: { ok: false, code: 'EMPTY_BATCH' } }

  const app = rec(body.app) ?? {}
  const device = rec(body.device) ?? {}
  const deviceId = str(device.device_id, 40)

  // ── 认证通道 ────────────────────────────────────────────────
  if (deps.token) {
    const r = await postJson(
      `${base}/api/track/collect`,
      { sdk: body.sdk, app: { ...app, channel: deps.channel }, device, batch },
      { authorization: `Bearer ${deps.token}`, ...appHeaders() },
      deps.fetchImpl,
    )
    return { status: r.status || 502, body: { ok: r.ok, ...r.json } }
  }

  // ── 匿名通道 ────────────────────────────────────────────────
  // 无 token 时只放行页面事件与心跳；动作事件直接丢弃（方案 §7.1 第 6 条）
  const allowed = batch.filter((e) => {
    const t = rec(e)?.type
    return t === 'pageview' || t === 'sys'
  })
  const dropped = batch.length - allowed.length
  if (allowed.length === 0) {
    return { status: 200, body: { ok: true, accepted: 0, dropped } }
  }
  if (!deviceId) {
    return { status: 200, body: { ok: true, accepted: 0, dropped: batch.length } }
  }

  const token = await deviceToken(base, deviceId, deps)
  if (!token) {
    // 服务端没配签发密钥 / 网络失败：静默丢弃，不打扰面板
    return { status: 200, body: { ok: true, accepted: 0, dropped: batch.length } }
  }

  const r = await postJson(
    `${base}/api/track/collect-anon`,
    { sdk: body.sdk, app: { ...app, channel: deps.channel }, device, device_token: token, batch: allowed },
    appHeaders(),
    deps.fetchImpl,
  )
  // 匿名端用 204 表达"静默丢弃"，对客户端按成功处理
  const ok = r.ok || r.status === 204
  return { status: ok ? 200 : r.status || 502, body: { ok, ...r.json, dropped } }
}

export const TRACK_MAX_BODY = MAX_BODY