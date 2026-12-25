/**
 * 需求卡写路由（`issue-start` / `issue-confirm-done` / `issue-handoff*`）的纯逻辑（Issue #42）。
 *
 * 职责边界与 #40 的 `create-issue.ts` 完全一致：宿主路由只做 `grapeApiCall` 接线，
 * 入参解析、白名单校验、上游错误映射、handoff 结果分类全部落在可 `node:test` 覆盖的纯函数上。
 *
 * 三条硬口径：
 *   ① **只认内部数字 id** —— 移交用 issue number 实测 404，编号绝不冒充分号；
 *   ② 4xx 原状态透传（403 / 404 / 409 的语义各不相同），5xx / 网络 → 502；
 *   ③ handoff 的 `skipped` 是正常业务结果，不能当成异常抛给用户。
 *
 * 纯模块：不 import React / DOM / Node 内置。
 */

function rec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function pickText(row: Record<string, unknown>, keys: readonly string[]): string {
  for (const k of keys) {
    const v = row[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
    if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  }
  return ''
}

/** 内部 issue id 归一：正整数或纯数字字符串，其余 0（不截断、不四舍五入） */
function toPositiveId(v: unknown): number {
  const n = typeof v === 'number'
    ? v
    : typeof v === 'string' && /^\d{1,20}$/.test(v.trim()) ? Number(v.trim()) : Number.NaN
  return Number.isSafeInteger(n) && n > 0 ? n : 0
}

/** 目标场景 id 白名单（与平台场景 id 形态一致：首字符字母数字，≤64） */
export const TARGET_SCENE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

export type IssueActionInvalidCode = 'invalid_id' | 'invalid_target_scene'

export type ParsedIssueActionId =
  | { ok: true; id: number }
  | { ok: false; code: IssueActionInvalidCode; message: string }

/**
 * 解析写路由的内部 id（`{ id }` 或 `{ issue_id }`，也接受 query 字符串形态）。
 *
 * 接受数字与纯数字字符串；`0` / 负数 / `#42` / `42.0` / `IKXR3B` 一律拒绝 ——
 * 后者是 issue number 形态，拿它打 `/api/issues/{id}/...` 必然 404。
 */
export function parseIssueActionId(raw: unknown): ParsedIssueActionId {
  const row = rec(raw)
  // 只接受对象形态：裸数字/字符串没有字段语义，放行会让「编号冒充分号」重新有口子
  const value = row ? (row.id ?? row.issue_id) : undefined
  const id = toPositiveId(value)
  if (!id) {
    return { ok: false, code: 'invalid_id', message: '需要内部 issue id（正整数），不能使用 issue 编号' }
  }
  return { ok: true, id }
}

/** handoff 入参归一结果 */
export interface HandoffValue {
  id: number
  target_scene_id: string
}

export type HandoffValidation =
  | { ok: true; value: HandoffValue }
  | { ok: false; code: IssueActionInvalidCode; message: string }

/**
 * 校验移交入参：`{ id, target_scene_id }`。
 *
 * id 先校验（错误码优先级与守卫一致：越靠前的错误越先报），
 * `target_scene_id` 必须命中白名单 —— 它会被拼进平台请求体，不能让任意字符串进。
 */
export function validateHandoffInput(raw: unknown): HandoffValidation {
  const row = rec(raw) ?? {}
  const id = parseIssueActionId(row)
  if (!id.ok) return id

  const target = typeof row.target_scene_id === 'string' ? row.target_scene_id.trim() : ''
  if (!TARGET_SCENE_ID_RE.test(target)) {
    return { ok: false, code: 'invalid_target_scene', message: '目标流水线 id 不合法（字母数字开头，允许 _ -，≤64 字）' }
  }
  return { ok: true, value: { id: id.id, target_scene_id: target } }
}

/** 错误映射入参（与 `create-issue.ts` 同形，便于路由复用同一套取值） */
export interface IssueActionErrorInput {
  status?: number | null
  data?: unknown
  requestId?: string
}

export interface IssueActionErrorMapped {
  status: number
  body: Record<string, unknown>
}

/**
 * 上游失败 → 宿主可读错误。
 *
 * - 4xx 原状态透传（403 权限 / 404 找不到 / 409 状态冲突的处置完全不同）；
 * - 5xx / 网络层失败 → `502 upstream_unavailable`（不把裸 500 丢给用户）；
 * - message 只取 `message/error/msg`，**不透出 `raw`**（截断的原始响应体可能含内部堆栈）；
 * - `request_id` 先 body 后响应头。
 */
export function toIssueActionError(input: IssueActionErrorInput): IssueActionErrorMapped {
  const rawStatus = typeof input.status === 'number' && Number.isFinite(input.status)
    ? Math.trunc(input.status)
    : 0
  const upstream5xx = rawStatus === 0 || rawStatus >= 500
  const status = upstream5xx ? 502 : rawStatus

  const row = rec(input.data) ?? {}
  const upstreamCode = pickText(row, ['code', 'error_code'])
  const code = upstream5xx ? 'upstream_unavailable' : (upstreamCode || 'issue_action_failed')

  const fallback = rawStatus
    ? `操作失败（HTTP ${rawStatus}）`
    : '操作失败（无法连接 Grape 服务）'
  const message = pickText(row, ['message', 'error', 'msg']) || fallback

  const bodyRequestId = pickText(row, ['request_id'])
  const requestId = bodyRequestId || (typeof input.requestId === 'string' ? input.requestId.trim() : '')

  const body: Record<string, unknown> = { ok: false, code, message }
  if (requestId) body.request_id = requestId
  return { status, body }
}

/** `POST /api/issues/{id}/start` 的 409 = 已经启动过：按成功处理（继续打开深链） */
export function isAlreadyStarted(status: number | null | undefined): boolean {
  return status === 409
}

/** 已识别的 handoff 业务结果 */
export type HandoffSkipCode = 'duplicate_handoff' | 'target_scene_missing_node' | ''

export type HandoffOutcome =
  | { ok: true; seq: number }
  | { ok: false; skipped: HandoffSkipCode; message: string; code: string }

const KNOWN_SKIP: readonly HandoffSkipCode[] = ['duplicate_handoff', 'target_scene_missing_node']

/**
 * handoff 成功 / 跳过 / 失败分类。
 *
 * 平台口径：`seq > 0` 表示真的移交了（产生新事件）；`skipped`（或等价放在 `code` 里）
 * 是**正常业务结果** —— `duplicate_handoff`（已经移交过）、`target_scene_missing_node`
 * （目标场景没有可接手节点）。其它一律保留原文 + code，不伪装成 skipped。
 */
export function classifyHandoffResult(data: unknown): HandoffOutcome {
  const row = rec(data) ?? {}
  const seq = typeof row.seq === 'number'
    ? row.seq
    : typeof row.seq === 'string' && /^\d{1,20}$/.test(row.seq.trim()) ? Number(row.seq.trim()) : 0
  if (Number.isSafeInteger(seq) && seq > 0) return { ok: true, seq }

  const rawSkip = pickText(row, ['skipped'])
  const rawCode = pickText(row, ['code', 'error_code'])
  const skip = ([rawSkip, rawCode].find((v) => KNOWN_SKIP.includes(v as HandoffSkipCode)) ?? '') as HandoffSkipCode
  const message = pickText(row, ['message', 'error', 'msg'])
    || (skip === '' ? '移交失败' : '')
  return { ok: false, skipped: skip, message, code: rawCode }
}
/** ── 写路由版本对齐（Issue #81）──
 *
 * 平台写接口（start / confirm-done / handoff）除业务参数外，附加透传
 * `expected_status` / `expected_updated_at`：平台支持则做乐观锁，不支持则忽略
 *（字段为附加项，不阻断旧平台）。409 时按响应里的平台当前值比对本地期望：
 * 平台已变更 → `status_conflict`（携带平台当前值）；版本一致/未带期望 → 保留
 * 各动作原有 409 语义（如 start 的「已启动」）。
 */

/** 解析后的版本期望（字段缺省即不传，避免把空串塞进平台请求体） */
export interface VersionExpectation {
  expected_status?: string
  expected_updated_at?: string
}

/** 从写路由入参解析版本期望（只认白名单字段；空值/非法类型忽略） */
export function parseVersionExpectation(raw: unknown): VersionExpectation {
  const row = rec(raw) ?? {}
  const status = pickText(row, ['expected_status'])
  const updatedAt = pickText(row, ['expected_updated_at'])
  const out: VersionExpectation = {}
  if (status) out.expected_status = status
  if (updatedAt) out.expected_updated_at = updatedAt
  return out
}

/** 版本期望 → 可透传的请求体字段（未提供则不出现，保持旧请求体形态） */
export function versionExpectationPayload(expected: VersionExpectation): Record<string, string> {
  const out: Record<string, string> = {}
  if (expected.expected_status) out.expected_status = expected.expected_status
  if (expected.expected_updated_at) out.expected_updated_at = expected.expected_updated_at
  return out
}

/** 409 冲突回包/回执共用四字段（单一类型，避免 server/client 各拷一份） */
export interface StatusConflictFields {
  current_status?: string
  current_updated_at?: string
  expected_status?: string
  expected_updated_at?: string
}

/** 从任意回包/任务行提取冲突四字段（只收非空字符串，避免 undefined 污染 JSON） */
export function pickStatusConflictFields(raw: unknown): StatusConflictFields {
  const row = rec(raw)
  if (!row) return {}
  const out: StatusConflictFields = {}
  const currentStatus = pickText(row, ['current_status'])
  const currentUpdatedAt = pickText(row, ['current_updated_at'])
  const expectedStatus = pickText(row, ['expected_status'])
  const expectedUpdatedAt = pickText(row, ['expected_updated_at'])
  if (currentStatus) out.current_status = currentStatus
  if (currentUpdatedAt) out.current_updated_at = currentUpdatedAt
  if (expectedStatus) out.expected_status = expectedStatus
  if (expectedUpdatedAt) out.expected_updated_at = expectedUpdatedAt
  return out
}

/** 平台版本已变更导致的 409 冲突（路由按此原样回 409 + 体） */
export interface StatusConflict {
  kind: 'status_conflict'
  status: number
  body: Record<string, unknown>
}

export type WriteConflictClassification = StatusConflict | { kind: 'not_conflict' }

/** 从 409 响应体提取平台当前版本（顶层 / current / issue / data 嵌套都认） */
function extractPlatformVersion(data: unknown): { status: string; updatedAt: string } {
  const row = rec(data)
  if (!row) return { status: '', updatedAt: '' }
  const nested = rec(row.current) ?? rec(row.issue) ?? rec(row.data)
  const cur = nested ?? row
  const status = pickText(cur, ['status', 'current_status']) || pickText(row, ['current_status', 'status'])
  const updatedAt = pickText(cur, ['updated_at', 'updatedAt', 'current_updated_at'])
    || pickText(row, ['current_updated_at', 'updated_at', 'updatedAt'])
  return { status, updatedAt }
}

/**
 * 统一 409 冲突判定（Issue #81）。
 *
 * 仅当同时满足：`status === 409`、本地带了期望字段、平台响应给出当前版本、
 * 且至少一项与期望不一致 → 判「平台已变更」返回 `status_conflict`。
 * 其余（非 409 / 版本一致 / 平台未回当前版本）→ `not_conflict`，由路由沿用
 * 原有 409 语义（start 视作已启动、其它按常规错误映射）。
 */
export function classifyWriteConflict(input: {
  status?: number | null
  data?: unknown
  expected?: VersionExpectation
  requestId?: string
}): WriteConflictClassification {
  if (input.status !== 409) return { kind: 'not_conflict' }
  const expected = input.expected ?? {}
  const expectedStatus = expected.expected_status ?? ''
  const expectedUpdatedAt = expected.expected_updated_at ?? ''
  if (!expectedStatus && !expectedUpdatedAt) return { kind: 'not_conflict' }

  const current = extractPlatformVersion(input.data)
  if (!current.status && !current.updatedAt) return { kind: 'not_conflict' }

  const statusMismatch = Boolean(expectedStatus && current.status)
    && expectedStatus.trim().toLowerCase() !== current.status.trim().toLowerCase()
  const timeMismatch = Boolean(expectedUpdatedAt && current.updatedAt)
    && expectedUpdatedAt.trim() !== current.updatedAt.trim()
  if (!statusMismatch && !timeMismatch) return { kind: 'not_conflict' }

  const curText = current.status || '未知'
  const timeText = current.updatedAt ? ` @ ${current.updatedAt}` : ''
  const fields = pickStatusConflictFields({
    current_status: current.status,
    current_updated_at: current.updatedAt,
    expected_status: expectedStatus,
    expected_updated_at: expectedUpdatedAt,
  })
  const body: Record<string, unknown> = {
    ok: false,
    code: 'status_conflict',
    message: `平台状态已变更（当前：${curText}${timeText}），请刷新后重试`,
    ...fields,
  }
  const requestId = typeof input.requestId === 'string' ? input.requestId.trim() : ''
  if (requestId) body.request_id = requestId
  return { kind: 'status_conflict', status: 409, body }
}


/** 写路由上游调用结果（与 index.ts 的 grapeApiCall 同形，测试可注入 mock） */
export interface IssueWriteApiResult {
  ok: boolean
  status?: number | null
  data?: unknown
  requestId?: string
}

export interface IssueWriteRunInput {
  /** 路由名（日志用：issue-start / issue-confirm-done / issue-handoff） */
  route: string
  id: number
  upstreamPath: string
  /** 动作业务参数（confirmation / target_scene_id 等） */
  basePayload: Record<string, unknown>
  /** 路由收到的原始 body（解析 expected_*） */
  rawBody: unknown
  apiCall: (path: string, body: Record<string, unknown>) => Promise<IssueWriteApiResult>
  /** start 路由的 409 未命中版本冲突时按已启动成功处理 */
  alreadyStartedIsOk?: boolean
  log?: (line: string) => void
  requestId?: string
}

export interface IssueWriteRunResult {
  ok: boolean
  status: number
  body: Record<string, unknown>
  /** 上游成功原始数据（handoff 等继续分类用） */
  data?: unknown
  expected: VersionExpectation
}

/**
 * 三条写路由共用的执行器（Issue #81 D6）：
 * 解析期望 → 组装透传请求体 → 调上游 → 409 统一冲突判定/日志/回包 → 其余错误映射。
 * 失败分支统一收敛，避免 start / confirm-done / handoff 三处逻辑漂移。
 */
export async function runIssueWrite(input: IssueWriteRunInput): Promise<IssueWriteRunResult> {
  const expected = parseVersionExpectation(input.rawBody)
  const payload: Record<string, unknown> = {
    ...input.basePayload,
    ...versionExpectationPayload(expected),
  }
  const api = await input.apiCall(input.upstreamPath, payload)
  if (!api.ok) {
    const conflict = classifyWriteConflict({
      status: api.status,
      data: api.data,
      expected,
      requestId: api.requestId ?? input.requestId,
    })
    if (conflict.kind === 'status_conflict') {
      input.log?.(`[grape-dsh] ${input.route} #${input.id} -> 409 status_conflict`)
      return { ok: false, status: conflict.status, body: conflict.body, expected }
    }
    if (input.alreadyStartedIsOk === true && isAlreadyStarted(api.status)) {
      input.log?.(`[grape-dsh] ${input.route} #${input.id} -> 409 already started`)
      return { ok: true, status: 200, body: { ok: true, already_started: true }, expected }
    }
    const mapped = toIssueActionError({
      status: api.status,
      data: api.data,
      requestId: api.requestId ?? input.requestId,
    })
    input.log?.(`[grape-dsh] ${input.route} #${input.id} -> HTTP ${String(api.status ?? 0)} code=${String(mapped.body.code)}`)
    return { ok: false, status: mapped.status, body: mapped.body, expected }
  }
  return { ok: true, status: 200, body: { ok: true }, data: api.data, expected }
}
