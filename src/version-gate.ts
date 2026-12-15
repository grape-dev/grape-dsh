/**
 * 版本更新闸门（纯逻辑，零 IO）。
 *
 * 服务端 `GET /api/version-gate` 只下发门限，**不做判定**（接口文档 §4）；判定全在这里：
 *   installed < required_min_version  → required（功能不可用 + 持续提醒）
 *   installed < recommend_min_version → recommend（提示，可关闭，约 12h 后再现）
 *   两档都空串                        → ok
 * 等于阈值放行；两档同时命中只按 required。
 *
 * 设计约束（都与"绝不把用户关在门外"有关）：
 * - `installed` 自己非法（package.json 被写坏）→ ok + reason=unknown_installed，不拦人
 * - 门限值非法 → 该档视为不设限（服务端也会下发空串，这里再兜一层）
 * - 不引入 semver 依赖：只取前三段数字，`1.1` 按 `1.1.0`、`1.1.9-rc1`/`1.1.9+track2` 按 `1.1.9`
 */

export type GateLevel = 'ok' | 'recommend' | 'required'
export type GateReason = 'ok' | 'required' | 'recommend' | 'unknown_installed'

/** 三段版本号 */
export type VersionTriple = [number, number, number]

/**
 * 版本串 → 三段数字；非法返回 null。
 *
 * `0.5.5-rc1` / `0.5.5+track2` → [0,5,5]；`v0.5.5` → [0,5,5]；
 * `0.5` → [0,5,0]；`0.5.5.1` → [0,5,5]（第 4 段起忽略）；`abc` / `1.x.9` / `''` → null。
 */
export function parseVersion(v: unknown): VersionTriple | null {
  if (v === null || v === undefined) return null
  let s = String(v).trim()
  if (!s) return null
  if (s[0] === 'v' || s[0] === 'V') s = s.slice(1).trim()
  if (!s) return null
  // 预发布/构建元数据不参与比较
  const core = s.split(/[-+]/, 1)[0].trim()
  if (!core) return null
  const parts = core.split('.')
  const out: VersionTriple = [0, 0, 0]
  for (let i = 0; i < 3; i++) {
    const p = parts[i]
    if (p === undefined || p === '') { out[i] = 0; continue }
    if (!/^\d+$/.test(p)) return null
    out[i] = Number(p)
  }
  return out
}

/** 三段比较：-1 / 0 / 1；任一侧非法 → null */
export function compareVersion(a: unknown, b: unknown): -1 | 0 | 1 | null {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) return null
  for (let i = 0; i < 3; i++) {
    if (x[i] > y[i]) return 1
    if (x[i] < y[i]) return -1
  }
  return 0
}

/**
 * 门限判定。
 *
 * @param installed 当前安装版本（通常来自 package.json）
 * @param recommendMin / requiredMin 服务端下发的门限；空串 = 该档不设限
 */
export function decideGate(input: {
  installed: string
  recommendMin?: string
  requiredMin?: string
}): { level: GateLevel; reason: GateReason } {
  const installed = parseVersion(input?.installed)
  // 门禁工具自己坏掉不该把用户关在门外
  if (!installed) return { level: 'ok', reason: 'unknown_installed' }
  // required 优先：两档同时命中只按必须升级
  const required = parseVersion(input?.requiredMin)
  if (required && compareTriple(installed, required) < 0) {
    return { level: 'required', reason: 'required' }
  }
  const recommend = parseVersion(input?.recommendMin)
  if (recommend && compareTriple(installed, recommend) < 0) {
    return { level: 'recommend', reason: 'recommend' }
  }
  return { level: 'ok', reason: 'ok' }
}

/**
 * 该引导用户升到哪个版本。
 *
 * required 命中时取 max(required, recommend)：运维若把推荐版本配得比必须版本更高，
 * 只提示 required 会让用户「升到 required 之后又被 recommend 追着再升一次」——两轮升级。
 * 取两者较大值可以一轮到位。
 */
export function upgradeTarget(input: {
  level: GateLevel
  requiredMin?: string
  recommendMin?: string
}): string {
  const req = String(input?.requiredMin || '').trim()
  const rec = String(input?.recommendMin || '').trim()
  if (input?.level !== 'required') return rec || req
  const a = parseVersion(req)
  const b = parseVersion(rec)
  if (a && b) return compareTriple(a, b) >= 0 ? req : rec
  return a ? req : (b ? rec : '')
}

function compareTriple(a: VersionTriple, b: VersionTriple): -1 | 0 | 1 {
  for (let i = 0; i < 3; i++) {
    if (a[i] > b[i]) return 1
    if (a[i] < b[i]) return -1
  }
  return 0
}

/**
 * 从 `/api/version-gate` 响应里取本服务（默认 grape-dsh）的两档门限。
 *
 * 响应形状：`{ services: { 'grape-dsh': { recommend_min_version, required_min_version }, ... } }`
 * 缺键 / 非对象 / 值非字符串 → 一律当空串（= 该档不设限），不抛。
 */
export function pickServiceGate(data: unknown, service = 'grape-dsh'): {
  recommendMin: string
  requiredMin: string
} {
  const empty = { recommendMin: '', requiredMin: '' }
  if (!data || typeof data !== 'object') return empty
  const services = (data as Record<string, unknown>).services
  if (!services || typeof services !== 'object') return empty
  const svc = (services as Record<string, unknown>)[service]
  if (!svc || typeof svc !== 'object') return empty
  const raw = svc as Record<string, unknown>
  return {
    recommendMin: asVersionText(raw.recommend_min_version),
    requiredMin: asVersionText(raw.required_min_version),
  }
}

/** 只接受字符串；有限数字容错转成字符串；其余（null/对象/NaN）→ 空串 */
function asVersionText(v: unknown): string {
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return ''
}

/**
 * 工具被拦时的错误文案（固定前缀，agent 可原样转述给用户）。
 *
 * 与服务端无关的地方：只说"需要哪个版本 + 怎么升 + 升完要重启"，不暴露内部判定细节。
 */
export function gateBlockedMessage(input: {
  installed: string
  /** 引导升级到的目标版本（由 upgradeTarget 计算，已含 max(required, recommend)） */
  targetMin: string
  /** 当前应用的 CLI（aishell / dsh），用于给出可执行的升级命令 */
  cli?: string
  /** 当前 profile 名 */
  profile?: string
}): string {
  const installed = String(input?.installed || '').trim() || 'unknown'
  const need = String(input?.targetMin || '').trim() || '更高版本'
  const cli = String(input?.cli || '').trim() || 'dsh'
  const profile = String(input?.profile || '').trim()
  // 与横幅同一口径：用应用自己的 CLI；`pnpm add` 依赖 DSH 内部包会 404
  const cmd = `${cli} plugin ${profile ? `--profile ${profile} ` : ''}add @grape-dev/grape-dsh@${need}`
  return `[grape-dsh] 当前版本 ${installed} 低于必须升级的版本 ${need}：Grape 工具已停用。`
    + `请升级 @grape-dev/grape-dsh 到 ${need} 及以上（插件市场 → 更新，或 ${cmd}），升级后重启客户端生效。`
}