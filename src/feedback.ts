/**
 * 「反馈」纯逻辑（Issue #45）：输入校验 / 环境归一 / 描述模板 / 错误映射。
 *
 * 与 create-issue.ts 同思路：宿主路由（`/grape-worker-api/feedback`）与面板只做接线，
 * 判定全部落在可 `node:test` 覆盖的纯函数上。
 *
 * 服务端写死仓库 `grape-dev/grape-dsh`（忽略客户端传值，防越权/串库）；
 * 建单**不传 `scene_id`**（反馈不走流水线场景选择）；标题加 `[反馈] ` 前缀后
 * 总长 ≤200，与 create-issue 校验同口径（故本模块标题上限 195）。
 *
 * 纯模块：不 import React / DOM / Node 内置。
 */

/** 反馈建单目标仓库（服务端唯一真源，客户端传什么都不认） */
export const FEEDBACK_OWNER = 'grape-dev'
export const FEEDBACK_REPO = 'grape-dsh'

/** 标题前缀（加前缀后总长须 ≤ create-issue 的 200 上限） */
export const FEEDBACK_TITLE_PREFIX = '[反馈] '

/** 标题上限（不含前缀；195 + 5 = 200） */
export const FEEDBACK_TITLE_MAX = 195
/** 描述上限（按码点计数，与 CreateIssueForm 同口径） */
export const FEEDBACK_DESCRIPTION_MAX = 10_000
/** 复现步骤 / 期望结果上限 */
export const FEEDBACK_STEPS_MAX = 5_000
export const FEEDBACK_EXPECTED_MAX = 5_000

/** 平台反馈仓库（固定；宿主不再走建单接口） */
export const FEEDBACK_REPO_KEY = 'gitcode:grape-dev/grape-dsh'
/** 平台反馈类型（区分来源，便于看板/筛选） */
export const FEEDBACK_KIND = 'dsh-plugin'

/** 反馈类型白名单 */
export const FEEDBACK_TYPES = ['bug', 'feature', 'ux', 'other'] as const
export type FeedbackType = (typeof FEEDBACK_TYPES)[number]

/** 类型展示标签（进描述模板首行） */
export const FEEDBACK_TYPE_LABELS: Record<FeedbackType, string> = {
  bug: '【Bug】',
  feature: '【功能建议】',
  ux: '【体验问题】',
  other: '【其他】',
}

/** 校验失败原因码 */
export type FeedbackValidationCode =
  | 'invalid_type'
  | 'invalid_title'
  | 'invalid_description'
  | 'invalid_steps'
  | 'invalid_expected'

/** 校验通过后的归一值 */
export interface FeedbackValue {
  type: FeedbackType
  title: string
  description: string
  steps?: string
  expected?: string
}

export type FeedbackValidation =
  | { ok: true; value: FeedbackValue }
  | { ok: false; code: FeedbackValidationCode; message: string }

/** 码点长度（`str.length` 会把 emoji 算 2，表单提示与校验需同口径） */
function len(s: string): number {
  return [...s].length
}

/** 取可选字符串字段（非字符串视为未提供；trim 后为空视为未提供） */
function optionalText(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

/** 归一类型：缺省 bug，白名单外一律拒绝（模板标签由服务端决定，防走私） */
function normalizeType(v: unknown): FeedbackType | null {
  const t = optionalText(v).toLowerCase()
  if (!t) return 'bug'
  return (FEEDBACK_TYPES as readonly string[]).includes(t) ? (t as FeedbackType) : null
}

/**
 * 校验反馈入参（面板表单 → 宿主路由 body）。
 * 不抛错：任何形态都返回 `{ok:false, code, message}`，路由直接 400 回可读原因。
 */
export function validateFeedbackInput(raw: unknown): FeedbackValidation {
  const input = (raw && typeof raw === 'object' && !Array.isArray(raw))
    ? raw as Record<string, unknown>
    : {}

  const type = normalizeType(input.type)
  if (!type) {
    return { ok: false, code: 'invalid_type', message: '反馈类型不合法（bug / feature / ux / other）' }
  }

  const title = optionalText(input.title)
  if (!title) {
    return { ok: false, code: 'invalid_title', message: '标题不能为空' }
  }
  if (len(title) > FEEDBACK_TITLE_MAX) {
    return { ok: false, code: 'invalid_title', message: `标题不能超过 ${FEEDBACK_TITLE_MAX} 字` }
  }

  const description = optionalText(input.description)
  if (!description) {
    return { ok: false, code: 'invalid_description', message: '描述不能为空' }
  }
  if (len(description) > FEEDBACK_DESCRIPTION_MAX) {
    return { ok: false, code: 'invalid_description', message: `描述不能超过 ${FEEDBACK_DESCRIPTION_MAX} 字` }
  }

  const steps = optionalText(input.steps)
  if (steps && len(steps) > FEEDBACK_STEPS_MAX) {
    return { ok: false, code: 'invalid_steps', message: `复现步骤不能超过 ${FEEDBACK_STEPS_MAX} 字` }
  }

  const expected = optionalText(input.expected)
  if (expected && len(expected) > FEEDBACK_EXPECTED_MAX) {
    return { ok: false, code: 'invalid_expected', message: `期望结果不能超过 ${FEEDBACK_EXPECTED_MAX} 字` }
  }

  const value: FeedbackValue = { type, title, description }
  if (steps) value.steps = steps
  if (expected) value.expected = expected
  return { ok: true, value }
}

/** 标题加前缀（服务端拼接，客户端无法伪造前缀缺失） */
export function feedbackTitle(title: string): string {
  return `${FEEDBACK_TITLE_PREFIX}${title}`
}

// ───────────────────────── DSH 版本解析（R6） ─────────────────────────

/** DSH 版本解析入参（env / 读盘全部注入，单测用 fixture 复现，不绑定本机路径） */
export interface DshVersionInput {
  /** 环境变量表（`DSH_INSTALL_DIR` / `DSH_PROFILE_DIR` / `DSH_HOME` / `DSH_PROFILE`） */
  env?: Record<string, string | undefined> | null
  /** 读文件（宿主传 `readFileSync(path, 'utf8')`；Electron/asar 可透明读） */
  readFile?: (path: string) => string
}

/**
 * profile 内与 DSH 版本同号的包（按优先级）。
 *
 * Desktop 的 `DSH_INSTALL_DIR` 指向 `app.asar` 内部，插件宿主是普通 Node 进程时读不了
 * asar → 版本恒 `unknown`；而 `DSH_PROFILE_DIR` 是真实目录，profile 里的 DSH 包版本与
 * 运行版本一致（2026-11-26 实测 `dsh-app-boot@0.2.2-rc.5`）。
 */
const DSH_VERSION_PROFILE_PACKAGES = [
  '@deepseek-ai/dsh-app-boot',
  '@deepseek-ai/dsh-official-bundles',
  '@deepseek-ai/dsh-experimental-plugin-market-bundle',
  '@deepseek-ai/dsh-brand',
]

function trimEnv(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function joinPath(dir: string, rest: string): string {
  return `${dir.replace(/[\\/]+$/, '')}/${rest}`
}

/** 候选 package.json 路径（安装目录优先，其次 profile 内的 DSH 包）。 */
export function dshVersionCandidates(env: Record<string, string | undefined> | null | undefined): string[] {
  const paths: string[] = []
  const install = trimEnv(env?.DSH_INSTALL_DIR)
  if (install) paths.push(joinPath(install, 'package.json'))

  const profileDir = trimEnv(env?.DSH_PROFILE_DIR)
  if (profileDir) {
    for (const pkg of DSH_VERSION_PROFILE_PACKAGES) {
      paths.push(`${profileDir.replace(/[\\/]+$/, '')}/node_modules/${pkg}/package.json`)
    }
  }

  const home = trimEnv(env?.DSH_HOME)
  const profile = trimEnv(env?.DSH_PROFILE)
  if (home && profile) {
    for (const pkg of DSH_VERSION_PROFILE_PACKAGES) {
      paths.push(`${home.replace(/[\\/]+$/, '')}/profiles/${profile}/node_modules/${pkg}/package.json`)
    }
  }
  return [...new Set(paths)]
}

/**
 * 解析 DSH 版本：依次尝试 `$DSH_INSTALL_DIR/package.json`、profile 内的 DSH 包。
 *
 * 失败一律 `unknown` 且**不抛错**（环境变量缺失 / 文件不存在 / JSON 解析失败 / 空字符串），
 * 反馈提交不因版本读不到而阻断（R6）。
 */
export function resolveDshVersion(input: DshVersionInput = {}): string {
  if (typeof input.readFile !== 'function') return 'unknown'
  for (const path of dshVersionCandidates(input.env)) {
    try {
      const parsed = JSON.parse(input.readFile(path)) as { version?: unknown } | null
      const version = typeof parsed?.version === 'string' ? parsed.version.trim() : ''
      if (version) return version
    } catch {
      // 该候选读不到：继续下一个；全部失败才 unknown
    }
  }
  return 'unknown'
}

// ───────────────────────── 客户端渠道（dsh / aishell） ─────────────────────────

/** 客户端渠道：`dsh`（DeepSeek Harness 桌面端）/ `aishell`（AI Shell 客户端） */
export type ClientChannel = 'dsh' | 'aishell'

/**
 * 渠道显示名：环境信息段与只读预览共用。
 *
 * 给人看的是产品名（`AI Shell` / `DSH`）；结构化字段 `client_channel` 仍用
 * `dsh` / `aishell`（平台统计口径），两者不要混。
 */
export const CLIENT_CHANNEL_LABELS: Record<ClientChannel, string> = {
  dsh: 'DSH',
  aishell: 'AI Shell',
}

/**
 * 「版本」一行的标签：AI Shell 下写 `AI Shell 版本`，DSH 下写 `DSH 版本`。
 *
 * 同一份插件、同一个值（宿主内核版本；AI Shell 内置的 DSH 版本），只是品牌不同 ——
 * 在 AI Shell 里给用户看「DSH 版本」是错的牌子。
 */
export function clientVersionLabel(channel: ClientChannel): string {
  return `${CLIENT_CHANNEL_LABELS[channel]} 版本`
}

/** 渠道归一：只认 dsh / aishell；其余（含缺省、`auto`、白名单外）返回空串 = 未指定 */
export function normalizeClientChannel(v: unknown): ClientChannel | '' {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : ''
  return s === 'dsh' || s === 'aishell' ? s : ''
}

/**
 * 路径里的 AI Shell 痕迹：`~/.aishell`、`Programs/AI Shell/`、`.../aishell/...`。
 *
 * AI Shell 客户端把 `DSH_HOME` 钉在 `%USERPROFILE%\.aishell`、装在
 * `Programs/AI Shell/resources/...` 下（`resources/runtime/cli/bin/aishell.cmd` 明确如此设置），
 * Windows / Linux / macOS 都成立；按「目录段」比对，避免把 `dsh` 之类的子串误判。
 */
export function looksLikeAishellPath(v: unknown): boolean {
  const p = trimEnv(v).toLowerCase().replace(/\\/g, '/')
  if (!p) return false
  return p.includes('.aishell') || /(^|\/)aishell(\/|$)/.test(p) || /(^|\/)ai shell(\/|$)/.test(p)
}

/** 渠道推断入参（env / 进程线索 / 探测结果全部注入，单测用 fixture 复现，不绑定本机） */
export interface ClientChannelInput {
  /** 环境变量表（`AISHELL_HOME` / `DSH_HOME` / `DSH_PROFILE_DIR` / `DSH_INSTALL_DIR`） */
  env?: Record<string, string | undefined> | null
  /** 配置里的显式渠道（`auto` / 空串 = 自动识别；显式值优先） */
  configured?: unknown
  /**
   * 宿主进程自己的路径线索（`process.execPath` / `resourcesPath` / `process.argv`）。
   *
   * **插件宿主进程通常拿不到 `DSH_HOME` 一类的环境变量**（那些只注入到工具子进程），
   * 只靠 env 会把 AI Shell 认成 dsh；可执行文件路径才是进程内最稳的一手证据。
   */
  hostPaths?: readonly (string | null | undefined)[] | null
}

/**
 * 解析客户端渠道：显式配置 > 环境变量路径 > 宿主进程路径 > `dsh`。
 *
 * 同一份插件在 DSH 桌面端与 AI Shell 客户端都要报对渠道。正常情况不需要用户去设置页手填；
 * `Config.clientChannel` 只是留给特殊部署的显式覆盖。**兜底永远是 `dsh`** ——
 * DSH 桌面端一个 AI Shell 信号都不会命中，行为与改造前完全一致。
 */
export function resolveClientChannel(input: ClientChannelInput = {}): ClientChannel {
  const explicit = normalizeClientChannel(input.configured)
  if (explicit) return explicit
  const env = input.env ?? {}
  for (const key of ['AISHELL_HOME', 'DSH_HOME', 'DSH_PROFILE_DIR', 'DSH_INSTALL_DIR']) {
    if (looksLikeAishellPath(env[key])) return 'aishell'
  }
  for (const p of input.hostPaths ?? []) {
    if (looksLikeAishellPath(p)) return 'aishell'
  }
  return 'dsh'
}

/** 数据目录推断入参（env / 进程线索 / 主目录全部注入，单测用 fixture 复现） */
export interface DshHomeInput {
  /** 环境变量表（只读 `DSH_HOME`） */
  env?: Record<string, string | undefined> | null
  /** 宿主进程路径线索（决定先看 `~/.aishell` 还是 `~/.dsh`） */
  hostPaths?: readonly (string | null | undefined)[] | null
  /** 用户主目录（宿主传 `homedir()`） */
  homeDir?: string | null
}

/**
 * DSH 数据目录候选，按可信度排序。
 *
 * `DSH_HOME` 缺省时不能想当然用 `~/.dsh`：AI Shell 客户端把数据放在 `~/.aishell`，
 * `~/.dsh` 是 DSH 桌面端的目录 —— 两者可能同时存在（本机就是），读错就会把
 * AI Shell 的版本报成隔壁 DSH 的 `0.2.2-rc.5`。
 *
 * 顺序：显式 `DSH_HOME`（应用自己的旋钮）> 按宿主身份决定的主目录（AI Shell 先 `~/.aishell`，
 * 否则先 `~/.dsh`）> 另一个主目录。**DSH 桌面端因此仍然先读 `~/.dsh`，与改造前一致。**
 */
export function dshHomeCandidates(input: DshHomeInput = {}): string[] {
  const explicit = trimEnv(input.env?.DSH_HOME)
  const home = trimEnv(input.homeDir)
  const homes: string[] = []
  if (home) {
    const aishell = `${home.replace(/[\\/]+$/, '')}/.aishell`
    const legacy = `${home.replace(/[\\/]+$/, '')}/.dsh`
    homes.push(...(hostPrefersAishell(input.hostPaths) ? [aishell, legacy] : [legacy, aishell]))
  }
  return [...new Set([explicit, ...homes].filter((v) => v !== ''))]
}

/** 宿主进程路径里是否带 AI Shell 痕迹（决定数据目录优先级） */
function hostPrefersAishell(hostPaths: readonly (string | null | undefined)[] | null | undefined): boolean {
  for (const p of hostPaths ?? []) {
    if (looksLikeAishellPath(p)) return true
  }
  return false
}

// ───────────────────────── 环境信息 ─────────────────────────

/** 环境采集入参（全部可注入：单测可复现，路由传真实值） */
export interface FeedbackEnvInput {
  /** 插件版本（读 package.json；缺失 → unknown） */
  pluginVersion?: string | null
  /** DSH 版本（由 resolveDshVersion 从 DSH_INSTALL_DIR 解析；缺失 → unknown，不阻断，R6） */
  dshVersion?: string | null
  /** 操作系统（windows / darwin / linux …） */
  os?: string | null
  /** 时刻（缺省取当前时间；展示统一转北京时间） */
  now?: Date | number | null
  /** 客户端渠道（缺省 `dsh`；宿主用 resolveClientChannel 注入，决定版本行的品牌） */
  channel?: ClientChannel | string | null
  }

/** 归一后的环境段字段（顺序即模板展示顺序） */
export interface FeedbackEnv {
  plugin_version: string
  /** 宿主客户端版本（DSH 内核版本；AI Shell 里即其内置的 DSH 版本） */
  dsh_version: string
  os: string
  time: string
  /** 客户端渠道（dsh / aishell）：决定「版本」行的标签与「渠道」行的文案 */
  channel: ClientChannel
}

/** 文本兜底：trim 后非空即用，否则 `unknown`（R6：缺失不阻断） */
function textOrUnknown(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : ''
  return s || 'unknown'
}

/** 补两位数字 */
function pad2(n: number): string {
  return String(Math.abs(n)).padStart(2, '0')
}

/**
 * 北京时间（固定 UTC+8）时间串：`YYYY-MM-DD HH:mm:ss`，不带时区后缀。
 * `now` 可注入（单测复现）；不依赖宿主进程时区。
 */
function formatFeedbackTime(now: Date): string {
  const beijing = new Date(now.getTime() + 8 * 60 * 60 * 1000)
  return `${beijing.getUTCFullYear()}-${pad2(beijing.getUTCMonth() + 1)}-${pad2(beijing.getUTCDate())} `
    + `${pad2(beijing.getUTCHours())}:${pad2(beijing.getUTCMinutes())}:${pad2(beijing.getUTCSeconds())}`
}

/** 环境归一：缺失一律 `unknown` 不阻断 */
export function normalizeFeedbackEnv(input: FeedbackEnvInput): FeedbackEnv {
  const now = input.now === undefined || input.now === null
    ? new Date()
    : (input.now instanceof Date ? input.now : new Date(input.now))
  return {
    plugin_version: textOrUnknown(input.pluginVersion),
    dsh_version: textOrUnknown(input.dshVersion),
    os: textOrUnknown(input.os),
    time: formatFeedbackTime(now),
    channel: normalizeClientChannel(input.channel) || 'dsh',
  }
}

// ───────────────────────── 描述模板 ─────────────────────────

/**
 * 反馈正文 Markdown（服务端拼接，客户端无法篡改模板）：
 * 类型标签 / 反馈描述 / 复现步骤 / 期望结果 / 环境信息。
 * 复现步骤与期望结果未填时整段省略（不造「（未填写）」噪音）。
 *
 * 环境段的「版本」与「渠道」两行按客户端品牌显示（AI Shell / DSH），
 * 品牌取自 `env.channel`，与载荷里的 `client_channel` 同源，不另传参防漂移。
 */
export function buildFeedbackMarkdown(value: FeedbackValue, env: FeedbackEnv): string {
  const parts: string[] = []
  parts.push(`${FEEDBACK_TYPE_LABELS[value.type]}${value.title}\n`)
  parts.push(`## 反馈描述\n\n${value.description}`)
  if (value.steps) parts.push(`## 复现步骤\n\n${value.steps}`)
  if (value.expected) parts.push(`## 期望结果\n\n${value.expected}`)
  parts.push(
    [
      '---',
      '### 环境信息',
      `- 插件版本：${env.plugin_version}`,
      `- ${clientVersionLabel(env.channel)}：${env.dsh_version}`,
      `- 操作系统：${env.os}`,
      `- 时间：${env.time}`,
      `- 渠道：${CLIENT_CHANNEL_LABELS[env.channel]}`,
    ].join('\n'),
  )
  return parts.join('\n\n')
}

// ───────────────────────── 平台反馈载荷 ─────────────────────────

/** 面板类型 → 平台 category（平台统计口径：bug / suggestion / question / other） */
export function feedbackCategory(type: FeedbackType): string {
  if (type === 'bug') return 'bug'
  if (type === 'other') return 'other'
  return 'suggestion'
}

/**
 * 平台 `client_os` 归一：系统类型，不是版本号。
 * `win32→windows`、`darwin→macos`、`linux→linux`；其他值返回空串。
 */
export function feedbackClientOs(os: unknown): string {
  const v = typeof os === 'string' ? os.trim().toLowerCase() : ''
  if (v === 'windows' || v === 'win32') return 'windows'
  if (v === 'darwin' || v === 'macos' || v === 'mac') return 'macos'
  if (v === 'linux') return 'linux'
  return ''
}

export interface FeedbackRequestInput {
  value: FeedbackValue
  /** 环境段（含渠道；`client_channel` 与描述里的「渠道」行都由它派生） */
  env: FeedbackEnv
}

/**
 * 构造 Grape `POST /api/feedback` 载荷（平台代建，用户不需要 GitCode/仓库建单权限）。
 *
 * - 仓库固定 `grape-dev/grape-dsh`；
 * - 标题带 `[反馈] ` 前缀，平台 converter 直接用它建 Issue；
 * - 描述用同一模板（含环境信息），converter 会再加「提交人/仓库/反馈ID」头；
 * - 三个结构化字段：`client_channel` / `plugin_version` / `client_os`；
 *   平台尚未落库前会忽略，先带上不丢信息（平台 Issue #4588）。
 */
export function buildFeedbackRequest(input: FeedbackRequestInput): Record<string, unknown> {
  return {
    category: feedbackCategory(input.value.type),
    title: feedbackTitle(input.value.title),
    description: buildFeedbackMarkdown(input.value, input.env),
    repo_key: FEEDBACK_REPO_KEY,
    feedback_kind: FEEDBACK_KIND,
    client_channel: input.env.channel,
    plugin_version: input.env.plugin_version,
    client_os: feedbackClientOs(input.env.os),
  }
}

/**
 * 「我的反馈」分页投影：平台 `/feedback/mine` 目前不按 source 过滤，
 * 会把 agent 自动反馈（`[Agent feedback]`）也返回；这里只保留 source=user。
 */
export function pageUserFeedback<T extends { source?: string }>(
  items: readonly T[],
  page: number,
  size: number,
): { items: T[]; total: number; page: number; total_pages: number } {
  const pageNo = Number.isFinite(page) ? Math.max(Math.trunc(page), 0) : 0
  const pageSize = Number.isFinite(size) ? Math.min(Math.max(Math.trunc(size), 1), 100) : 10
  const userItems = items.filter((item) => Boolean(item) && item.source === 'user')
  const start = pageNo * pageSize
  return {
    items: userItems.slice(start, start + pageSize),
    total: userItems.length,
    page: pageNo,
    total_pages: Math.max(1, Math.ceil(userItems.length / pageSize)),
  }
}

// ───────────────────────── 错误映射 ─────────────────────────

export interface FeedbackErrorInput {
  status?: number | null
  data?: unknown
  requestId?: string
}

export interface FeedbackErrorMapped {
  status: number
  body: Record<string, unknown>
}

function pickText(row: Record<string, unknown>, keys: readonly string[]): string {
  for (const k of keys) {
    const v = row[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
    if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  }
  return ''
}

/**
 * 上游失败 → 宿主可读错误（R5）：
 * - 401 → `unauthorized`：Token 失效，提示更新；
 * - 403 → `forbidden`：明确「对 grape-dev/grape-dsh 无建单权限」（权限前提写清楚）；
 * - 5xx / 网络层失败 → 502 `upstream_unavailable`（不把裸 500 丢给用户）；
 * - 其余 4xx 原状态透传，code 取上游 `code/error_code`（缺省 `feedback_failed`）；
 * - 只取上游 `message/error/msg`，**不透出 `raw`**（可能含内部堆栈）；`request_id` 可带。
 */
export function toFeedbackError(input: FeedbackErrorInput): FeedbackErrorMapped {
  const rawStatus = typeof input.status === 'number' && Number.isFinite(input.status)
    ? Math.trunc(input.status)
    : 0
  const row = (input.data && typeof input.data === 'object' && !Array.isArray(input.data))
    ? input.data as Record<string, unknown>
    : {}

  const upstreamMessage = pickText(row, ['message', 'error', 'msg'])
  const requestId = pickText(row, ['request_id']) || (typeof input.requestId === 'string' ? input.requestId.trim() : '')

  let status: number
  let code: string
  let message: string
  if (rawStatus === 0 || rawStatus >= 500) {
    status = 502
    code = 'upstream_unavailable'
    message = '提交反馈失败（无法连接 Grape 服务），请稍后重试'
  } else if (rawStatus === 401) {
    status = 401
    code = 'unauthorized'
    message = '登录已失效（401）：请在设置中更新 Grape Token 后重试'
  } else if (rawStatus === 403) {
    status = 403
    code = 'forbidden'
    message = '无反馈权限（403）：请确认当前 Grape 账号可用后重试'
  } else if (rawStatus === 429) {
    status = 429
    code = 'rate_limited'
    message = '反馈提交过于频繁（429）：请稍后再试'
  } else {
    status = rawStatus
    code = pickText(row, ['code', 'error_code']) || 'feedback_failed'
    message = upstreamMessage || `提交反馈失败（HTTP ${rawStatus}）`
  }

  const body: Record<string, unknown> = { ok: false, code, message }
  if (requestId) body.request_id = requestId
  return { status, body }
}

// 回执深链由历史列表的 issue_url 直接使用，不再需要客户端拼接兜底。
