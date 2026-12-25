/**
 * grape CLI `--json-out` 输出契约消费端（Issue #75）。
 *
 * grape-cli 0.3.5b2 / 0.3.5 起 `--json-out` 改为 v2 信封：
 *   - 列表：`{data: [...], _pagination: {...}, _command, _schema_version: 2}`
 *   - 单对象：`{data: {...}, _command, _schema_version: 2}`
 *   - 错误：`{_error: {code, message, ...}, _command, _schema_version: 2}`
 * 0.3.4 / 0.3.5b1 仍输出旧形态（裸对象 / 裸数组 / `{files,_pagination}`），
 * 插件需同时兼容两者，且契约不兼容时显式报错（绝不静默返回空数据）。
 *
 * 本模块是纯逻辑单点：`cli-client.ts` 的 `execGrape()`、`index.ts` 直接解析
 * `--json-out` 的位置与 `host-fetch.ts` 的响应归一化共用这里的实现。
 * 不追加 `--legacy-json`（0.3.4 不支持该参数）——旧格式靠无信封直通兼容。
 */

/** v2 信封当前唯一支持的 schema 版本 */
export const SUPPORTED_CLI_SCHEMA_VERSION = 2

/** 最低兼容的 grape CLI 版本（与 CI 兼容矩阵基线一致） */
export const MIN_COMPATIBLE_CLI_VERSION = '0.3.5'

const COMPATIBLE_CLI_VERSION_SAMPLES = ['0.3.5b1', '0.3.5b2', '0.3.5', '0.4.0rc1']

const rec = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null

/** v2 `_error` 字段的结构化载荷（字段集跟随 grape-cli output.py） */
export interface CliErrorPayload {
  code?: number | string
  message?: string
  error_code?: string
  http_status?: number
  url?: string
  suggestion?: string
  [key: string]: unknown
}

export type CliOutputErrorCode =
  | 'parse_failed'
  | 'unsupported_schema'
  | 'missing_data'
  | 'cli_error'
  | 'version_incompatible'

/** 输出契约/解析/信封错误：保留结构化信息，供上层映射或展示可读文案 */
export class CliOutputError extends Error {
  readonly code: CliOutputErrorCode
  readonly cliError?: CliErrorPayload
  readonly command?: string
  readonly schemaVersion?: number

  constructor(
    code: CliOutputErrorCode,
    message: string,
    info: { cliError?: CliErrorPayload; command?: string; schemaVersion?: number } = {},
  ) {
    super(message)
    this.name = 'CliOutputError'
    this.code = code
    this.cliError = info.cliError
    this.command = info.command
    this.schemaVersion = info.schemaVersion
  }
}

export interface UnwrappedCliOutput {
  /** 解包后的业务值（v2 为 `data`；旧格式为原始值） */
  value: unknown
  /** v2 信封的 `_pagination`（旧格式为 undefined；旧形态的 `_pagination` 原样留在 value 里） */
  pagination?: unknown
  /** v2 信封的 `_command` */
  command?: string
  /** v2 信封的 `_schema_version` */
  schemaVersion?: number
  /** 是否检测到 v2 信封 */
  hadEnvelope: boolean
}

function asCliErrorPayload(raw: unknown): CliErrorPayload {
  const o = rec(raw)
  return o ? { ...(o as CliErrorPayload) } : { message: String(raw) }
}

function envelopeError(raw: Record<string, unknown>): CliOutputError {
  const payload = asCliErrorPayload(raw._error)
  const detail = payload.message || payload.error_code || String(payload.code ?? 'unknown error')
  const extras = [
    payload.error_code ? `error_code=${payload.error_code}` : '',
    payload.http_status != null ? `http_status=${payload.http_status}` : '',
    payload.suggestion ? `suggestion=${payload.suggestion}` : '',
  ].filter(Boolean)
  const suffix = extras.length ? `（${extras.join(', ')}）` : ''
  const command = typeof raw._command === 'string' ? raw._command : undefined
  return new CliOutputError('cli_error', `grape CLI 返回错误（${command || 'unknown'}）：${detail}${suffix}`, {
    cliError: payload,
    command,
    schemaVersion: typeof raw._schema_version === 'number' ? raw._schema_version : undefined,
  })
}

function isEnvelopeLike(o: Record<string, unknown>): boolean {
  // 双条件识别：`_schema_version` + `data`；另把「带版本/命令标记但缺 data」与
  // `_error` 信封纳入契约校验（避免静默按旧格式透传空对象）。
  return '_schema_version' in o && ('data' in o || '_command' in o || '_error' in o)
}

/**
 * v2 信封把「单数组域 + 分页元信息」的旧 wrapper 对象（如 `issues list` 的
 * `{issues,total,page,per_page,has_more}`）提升为 `data` 裸数组 + `_pagination`。
 * 消费端在单点解包时按 `_command` 归一回旧 wrapper 形状，保证 total/has_more
 * 在顶层可见且所有既有消费者（工具渲染/面板投影/前端）无需分支。
 */
const LEGACY_LIST_WRAPPER_DOMAINS: Record<string, string> = {
  'issues list': 'issues',
}

function normalizeLegacyListValue(
  command: string | undefined,
  data: unknown,
  pagination: unknown,
): Record<string, unknown> | null {
  if (!Array.isArray(data)) return null
  const domain = command ? LEGACY_LIST_WRAPPER_DOMAINS[command] : undefined
  if (!domain) return null
  const p = rec(pagination) ?? {}
  return {
    [domain]: data,
    // 与旧 shape 同口径：total 缺失/null 输出 null（搜索响应 total 为 null 的三态语义）
    total: typeof p.total === 'number' && Number.isFinite(p.total) ? p.total : null,
    page: typeof p.page === 'number' && Number.isFinite(p.page) ? p.page : 1,
    per_page: typeof p.per_page === 'number' && Number.isFinite(p.per_page) ? p.per_page : null,
    has_more: typeof p.has_more === 'boolean' ? p.has_more : null,
  }
}

/**
 * 解包 `--json-out` 的 JSON 值：
 * - `_error` → 抛结构化 `CliOutputError`
 * - `_schema_version` + `data`（v2）→ 返回 `data`，`_pagination` 走辅助字段保留
 * - 无信封（0.3.4 / 0.3.5b1 旧格式）→ 原样直通
 * - 不支持的版本 / 缺 data → 抛 `CliOutputError`（显式报错）
 */
export function unwrapCliOutput(raw: unknown): UnwrappedCliOutput {
  const o = rec(raw)
  if (!o) return { value: raw, hadEnvelope: false }

  // `_error` 优先：错误信封没有 `data` 字段
  if ('_error' in o && o._error != null) throw envelopeError(o)

  if (!isEnvelopeLike(o)) {
    return { value: raw, hadEnvelope: false }
  }

  const schemaVersion = o._schema_version
  if (schemaVersion !== SUPPORTED_CLI_SCHEMA_VERSION) {
    throw new CliOutputError(
      'unsupported_schema',
      `不支持的 grape CLI 输出契约版本：_schema_version=${String(schemaVersion)}（仅支持 ${SUPPORTED_CLI_SCHEMA_VERSION}）；`
      + '请升级 grape-dsh 或回退 grape-cli 到兼容版本',
      {
        command: typeof o._command === 'string' ? o._command : undefined,
        schemaVersion: typeof schemaVersion === 'number' ? schemaVersion : undefined,
      },
    )
  }

  if (!('data' in o)) {
    throw new CliOutputError(
      'missing_data',
      `grape CLI 输出契约不符：_schema_version=${SUPPORTED_CLI_SCHEMA_VERSION} 缺少 data 字段`
      + (typeof o._command === 'string' ? `（command=${o._command}）` : ''),
      {
        command: typeof o._command === 'string' ? o._command : undefined,
        schemaVersion: SUPPORTED_CLI_SCHEMA_VERSION,
      },
    )
  }

  const command = typeof o._command === 'string' ? o._command : undefined
  const normalizedLegacy = normalizeLegacyListValue(command, o.data, o._pagination)
  return {
    value: normalizedLegacy ?? o.data,
    pagination: normalizedLegacy ? undefined : o._pagination,
    command,
    schemaVersion: SUPPORTED_CLI_SCHEMA_VERSION,
    hadEnvelope: true,
  }
}

/**
 * 把 v2 信封的 `_pagination` 附加回结果：
 * - 对象结果：合并出新的 `_pagination` 字段（不改原对象）；
 * - 数组结果：保持裸数组 JSON 形态，仅以非枚举属性挂载 `_pagination`（可访问、不入 JSON）。
 */
export function attachPagination(value: unknown, pagination: unknown): unknown {
  if (pagination === undefined || pagination === null) return value
  if (Array.isArray(value)) {
    try {
      Object.defineProperty(value, '_pagination', {
        value: pagination,
        enumerable: false,
        configurable: true,
        writable: true,
      })
    } catch {
      /* frozen array：无法附加，保留原始值 */
    }
    return value
  }
  const o = rec(value)
  if (o) return { ...o, _pagination: pagination }
  return value
}

export interface ParseCliOutputOptions {
  /** 是否期望 JSON（调用方带 `--json-out`）：true 时解析失败抛可读错误 */
  expectJson?: boolean
  /** `--raw` 模式：跳过 JSON 解析，直接返回文本 */
  raw?: boolean
}

/**
 * 解析 CLI stdout 文本为解包后的结果。
 * - `raw=true` → 文本直通；
 * - 解析成功 → 走 {@link unwrapCliOutput}；
 * - 解析失败 → `expectJson` 时抛 `parse_failed`，否则按文本返回（旧行为）。
 */
export function parseCliOutputText(stdout: string, opts: ParseCliOutputOptions = {}): UnwrappedCliOutput {
  const text = stdout.trim()
  if (opts.raw) return { value: text, hadEnvelope: false }
  if (!text) return { value: null, hadEnvelope: false }
  try {
    return unwrapCliOutput(JSON.parse(text))
  } catch (err) {
    if (err instanceof CliOutputError) throw err
    if (opts.expectJson) {
      throw new CliOutputError(
        'parse_failed',
        `grape CLI --json-out 输出解析失败（期望合法 JSON）：${text.slice(0, 160)}`,
      )
    }
    return { value: text, hadEnvelope: false }
  }
}

const VERSION_RE = /(\d+)\.(\d+)\.(\d+)((?:[a-zA-Z.-]*\d*)?)/

/** 从 `grape --version` 文本提取版本号（如 `grape 0.3.4` → `0.3.4`） */
export function parseCliVersion(output: string): string | null {
  const m = String(output || '').match(VERSION_RE)
  if (!m) return null
  return `${m[1]}.${m[2]}.${m[3]}${m[4] || ''}`
}

function versionTriple(version: string): [number, number, number] | null {
  const m = String(version || '').trim().match(/^(\d+)\.(\d+)\.(\d+)(?:$|[a-zA-Z.-])/)
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

function cmpTriple(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
  }
  return 0
}

export interface CliCompatCheck {
  ok: boolean
  version: string | null
  reason?: string
  supported: string[]
}

/**
 * 校验 grape CLI 版本是否在输出契约兼容范围（≥ 0.3.5；覆盖 0.3.5b1 /
 * 0.3.5b2 / 0.3.5 / 0.4.0rc1 及同主次版本补丁）。版本号缺失/不可解析同样视为不兼容。
 */
export function checkCliOutputCompat(version: string | null): CliCompatCheck {
  const supported = [...COMPATIBLE_CLI_VERSION_SAMPLES]
  if (!version) {
    return { ok: false, version: null, reason: '无法解析 grape CLI 版本号', supported }
  }
  const cur = versionTriple(version)
  const min = versionTriple(MIN_COMPATIBLE_CLI_VERSION)!
  if (!cur) {
    return { ok: false, version, reason: `无法解析 grape CLI 版本号：${version}`, supported }
  }
  if (cmpTriple(cur, min) < 0) {
    return {
      ok: false,
      version,
      reason: `grape CLI 版本 ${version} 低于最低兼容版本 ${MIN_COMPATIBLE_CLI_VERSION}`,
      supported,
    }
  }
  return { ok: true, version, supported }
}

/** 不兼容时抛出可读 `CliOutputError` */
export function assertCliOutputCompat(version: string | null): void {
  const res = checkCliOutputCompat(version)
  if (!res.ok) {
    throw new CliOutputError(
      'version_incompatible',
      `${res.reason || 'grape CLI 版本不兼容'}（兼容矩阵：${res.supported.join(' / ')}）；请升级 grape CLI：pip install --upgrade "grape-cli>=0.3.5"`,
      { schemaVersion: undefined },
    )
  }
}