/**
 * 令牌文件通道（Issue #70）—— 令牌传递的**唯一**实现。
 *
 * 为什么需要：`GRAPE_API_TOKEN` 这类「值传递」通道命中 dsh 子进程的敏感变量清洗
 * （父进程 env 里名字匹配 /KEY|PASSWORD|SECRET|TOKEN/i 的变量会被剔除），换一个 shell
 * 就丢；而 `GRAPE_AUTH_FILE`（值是**路径**）不命中清洗，且 grape CLI 的解析优先级是
 * `--token` > `GRAPE_AUTH_FILE` > 值类 env > config.json，所以它是三场景里唯一稳的通道：
 *
 *   ① 插件直 spawn（cli-client 的 execGrape）：子进程 env 只多一个路径；
 *   ② 模型 shell（agent bash）：scrub 后路径存活，新 shell 靠路径重新读到令牌；
 *   ③ headless worker：同一变量、同一文件模块（无 shellEnv 时由进程 env 继承）。
 *
 * 落盘形态（POSIX）：`os.tmpdir()/grape-dsh-tok-<pid>-XXXXXX/token`，目录 0700、文件 0600。
 * Windows 上 chmod 只影响只读位，**不是** ACL 级别隔离 —— 等效保证靠「越权目录前缀 +
 * 独占文件名 + 不做跨会话共享」，强度口径写在 README「Windows 边界」。
 *
 * 生命周期（一条通道、三种收尾）：
 *   · 进程级复用：按「角色 + 令牌值」缓存，同令牌不重复写盘、不误删在途调用正在读的文件；
 *   · 热改重建：令牌变化（`.volatile()` 配置热改 / session token 轮换）→ 写新文件并清掉旧目录；
 *   · 退出清理：`process.once('exit')` 回收本进程创建的目录；插件卸载另调 dispose；
 *   · 自愈：缓存命中但文件被外部删掉（被清扫/被用户清 tmp）→ 重写，不传失效路径；
 *   · 启动清扫：只清「24h 以上 **且** 目录名里的 pid 已不在」的残留（SIGKILL 兜底），
 *     在用进程的目录即便超过 24h 也不删。
 *
 * 缓存项记录**来源**（session / config）与令牌值：挂载期 `apply()` 会把路径发布进进程 env，
 * 运行期 env 里因此总有 `GRAPE_AUTH_FILE` —— 解析时不能见到自有路径就复用，必须拿「同一
 * 来源的当前令牌」比对并校验文件存在，否则热改与外部误删都会静默失效（#70 QA D6）。
 */

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/** 令牌文件路径的通道变量名（不命中 dsh 的值类清洗正则） */
export const AUTH_FILE_ENV = 'GRAPE_AUTH_FILE'
/** 令牌目录前缀（启动清扫按它识别自家残留） */
export const AUTH_DIR_PREFIX = 'grape-dsh-tok-'
/** 目录内的令牌文件名（固定名便于人工排查与清理） */
export const AUTH_FILE_NAME = 'token'
/** 残留目录清扫阈值：超过该时长且所属进程已退出，才视为上次 SIGKILL 的遗留 */
export const AUTH_DIR_STALE_MS = 24 * 60 * 60 * 1000

/**
 * 值类通道（令牌**值**进 env 的变量名）。
 *
 * 三场景统一后这些通道下线：插件 spawn 子进程前一律剔除（连宿主残留的同名变量也剔），
 * 避免「文件通道已生效、值通道又漏一次」的双通道并存。
 */
export const TOKEN_VALUE_CHANNELS = ['GRAPE_API_TOKEN', 'GRAPE_SESSION_TOKEN', 'DSH_GRAPE_SESSION_TOKEN'] as const

type EnvLike = Record<string, string | undefined>

/**
 * 令牌通道的两种「角色」：插件直 spawn 自己的 CLI 通道，与模型 shell / worker 的通道。
 *
 * 每个角色**只有一个**在用通道（令牌即身份）：同令牌复用，令牌变化（热改）即重建并清掉旧目录；
 * 两个角色各自独立 —— 插件配置令牌轮换不会顺手删掉 shell 正在读的 session 文件。
 */
type AuthRole = 'cli' | 'shell'

/** 令牌来源：session（引擎/任务身份）或 config（插件 `grape-tools.config.token`） */
type AuthSource = 'session' | 'config'

/** 进程级缓存项：角色 → 在用通道（同令牌复用同一文件；热改换令牌即重建） */
interface AuthEntry {
  token: string
  dir: string
  file: string
  /** 生成该文件的令牌来源 —— 校验时必须用**同一来源的当前值**比对，不能跨来源借值 */
  source: AuthSource
}

const authCache = new Map<AuthRole, AuthEntry>()

/**
 * 路径 → 来源的记忆（不随缓存项回收而丢）。
 *
 * 令牌热改时会重建到**新目录**，进程 env 里仍可能留着旧路径（贡献者不写 env、
 * shell 子进程各自持有一份）；没有这份记忆就只能按角色优先级猜来源，会把
 * session 身份误判成 config。上限只保留最近若干条：只服务「刚被换下的路径」。
 */
const authPathSources = new Map<string, AuthSource>()
const AUTH_PATH_SOURCE_MAX = 256

/** 记录路径来源（只保留最近若干条：仅服务刚被换下/引用着的路径） */
function rememberPathSource(file: string, source: AuthSource): void {
  const target = String(file || '')
  if (!target) return
  authPathSources.delete(target)
  authPathSources.set(target, source)
  if (authPathSources.size > AUTH_PATH_SOURCE_MAX) {
    const oldest = authPathSources.keys().next().value
    if (oldest) authPathSources.delete(oldest)
  }
}

/** chmod 尽力而为：Windows 上对普通文件基本无 ACL 效果，失败不算错 */
function toggleMode(target: string, mode: number): void {
  try { chmodSync(target, mode) } catch { /* Windows / 无权限：由目录隔离兜底，README 有强度说明 */ }
}

/** 刷新目录 mtime：避免被**其他**进程的启动清扫按 24h 阈值误判为残留 */
function touchDir(dir: string): void {
  try {
    const now = new Date()
    utimesSync(dir, now, now)
  } catch { /* 尽力而为 */ }
}

/**
 * 把令牌写入指定文件的 0600 通道，返回 `{ file, dir }`。
 *
 * 供两处复用同一实现：临时目录通道（{@link ensureAuthFile}）与 takeover 工作区令牌文件。
 * 父目录不存在时按 0700 新建；**已存在**的父目录不改权限（工作区目录属于用户/平台，
 * 不经我们擅自收紧）。
 */
export function writeAuthFileAt(file: string, token: string): { file: string; dir: string } {
  const target = String(file || '')
  if (!target) throw new Error('令牌文件路径为空')
  const dir = dirname(target)
  let created = false
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    created = true
  }
  writeFileSync(target, String(token ?? ''), { mode: 0o600 })
  toggleMode(target, 0o600)
  if (created) toggleMode(dir, 0o700)
  return { file: target, dir }
}

/** 建一个 0700 的令牌目录（名字带 pid，启动清扫据此判定「在用」） */
function createAuthDir(): string {
  const dir = mkdtempSync(join(tmpdir(), `${AUTH_DIR_PREFIX}${process.pid}-`))
  toggleMode(dir, 0o700)
  return dir
}

/**
 * 确保当前令牌对应的 0600 文件就绪，返回其路径。
 *
 * 同令牌复用；令牌变化（live 配置热改）时先删旧目录再写新文件。
 * `source` 记录这份令牌来自哪里（session / config）：解析阶段要能用**同一来源的
 * 当前令牌**校验缓存是否过期，避免「session 文件被 config 令牌误判」或反向误判。
 * 令牌为空时返回空串（调用方按「配置缺失」处理，不臆造凭据）。
 */
export function ensureAuthFile(token: string, role: AuthRole = 'cli', source: AuthSource = 'config'): string {
  const value = String(token || '').trim()
  if (!value) return ''

  const hit = authCache.get(role)
  if (hit) {
    if (hit.token === value && existsSync(hit.file)) {
      // 同一令牌值可能同时来自 session 与 config（值相同）：只同步来源标记，
      // 文件内容不变，避免后续校验按旧来源误判成「令牌已轮换」。
      hit.source = source
      rememberPathSource(hit.file, source)
      touchDir(hit.dir)
      return hit.file
    }
    // 两种情况都换通道：① 令牌热改（旧通道作废）② 缓存命中但文件被外部删掉
    //（清扫 / 用户清 tmp）—— 后者必须重写，绝不把失效路径传给 CLI。
    authCache.delete(role)
    try { rmSync(hit.dir, { recursive: true, force: true }) } catch { /* 已被删掉 */ }
  }

  const dir = createAuthDir()
  const { file } = writeAuthFileAt(join(dir, AUTH_FILE_NAME), value)
  authCache.set(role, { token: value, dir, file, source })
  rememberPathSource(file, source)
  return file
}

/**
 * 立即删除本进程创建的令牌文件与目录（幂等）。
 *
 * 进程退出时自动调用（见文件末尾 `process.once('exit')`）；插件卸载时由宿主再调一次。
 * 单次调用**失败**（非零退出 / 超时 / abort）不在调用后删文件 —— 文件是进程级的，
 * 可能仍被其他在途调用读着，统一在退出/卸载时收一次。
 */
export function disposeAuthFiles(): void {
  const entries = [...authCache.values()]
  authCache.clear()
  authPathSources.clear()
  for (const entry of entries) {
    try { rmSync(entry.dir, { recursive: true, force: true }) } catch { /* 退出期 fs 可能不可用 */ }
  }
}

/** 目录名里的 pid（`grape-dsh-tok-<pid>-XXXXXX`）；解析不出返回 0（按纯时长处理） */
function pidFromDirName(entry: string): number {
  const rest = entry.slice(AUTH_DIR_PREFIX.length)
  const head = rest.split('-')[0] || ''
  const pid = Number.parseInt(head, 10)
  return Number.isFinite(pid) && pid > 0 ? pid : 0
}

/** 进程是否还活着（EPERM 视为活着：别人的进程也算在用，宁可不错删） */
function isProcessAlive(pid: number): boolean {
  if (pid <= 0) return false
  if (pid === process.pid) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as { code?: string } | null)?.code === 'EPERM'
  }
}

/**
 * 清扫 `os.tmpdir()` 下的令牌残留目录（模块加载时执行一次）。
 *
 * 只清「超过 {@link AUTH_DIR_STALE_MS} **且** 目录名里的进程已不在」的目录：
 * 长驻进程（例如开了几天的 dsh）的令牌目录 mtime 可能是几天前，但只要进程活着就不删，
 * 否则会把它正在用的通道删掉、之后每次调用都拿失效路径（#31 踩过）。
 */
export function sweepStaleAuthDirs(): void {
  let entries: string[]
  try { entries = readdirSync(tmpdir()) } catch { return }
  const now = Date.now()
  for (const entry of entries) {
    if (!entry.startsWith(AUTH_DIR_PREFIX)) continue
    const dir = join(tmpdir(), entry)
    const pid = pidFromDirName(entry)
    if (isProcessAlive(pid)) continue      // 在用：无论多老都不删
    try {
      if (now - statSync(dir).mtimeMs >= AUTH_DIR_STALE_MS) {
        rmSync(dir, { recursive: true, force: true })
      }
    } catch { /* 已被并发进程清掉 / 不可读：跳过 */ }
  }
}

/**
 * 剔除值类令牌通道（返回副本，不改入参）。
 *
 * 既用于插件 spawn 子进程（子进程 env 里不得出现令牌值），也用于验证「宿主残留的
 * GRAPE_API_TOKEN 不会被顺带带进子进程」。
 */
export function stripTokenValueChannels(env: EnvLike): EnvLike {
  const out: EnvLike = {}
  for (const [key, value] of Object.entries(env || {})) {
    if ((TOKEN_VALUE_CHANNELS as readonly string[]).includes(key)) continue
    out[key] = value
  }
  return out
}

/**
 * 子进程 env 收敛：剔除全部值类令牌通道，并把 `GRAPE_AUTH_FILE` 收敛到应使用的文件路径。
 *
 * **外部路径优先**：入参 env 里已有非本模块的 `GRAPE_AUTH_FILE`（引擎按任务下发的
 * session token 文件）时原样保留 —— 那是任务身份，换掉会让 task 域命令失效。只有
 * 入参没有外部路径（或只有本模块自有路径）时才写入 `authFile`。
 */
export function buildAuthChildEnv(env: EnvLike, authFile: string): EnvLike {
  const out = stripTokenValueChannels(env)
  const current = String(out[AUTH_FILE_ENV] || '')
  if (current && !isOwnedAuthPath(current)) {
    // 外部（引擎/用户）路径 = 任务身份，保留；只剔值通道
    return out
  }
  const path = String(authFile || '')
  if (path) out[AUTH_FILE_ENV] = path
  else delete out[AUTH_FILE_ENV]
  return out
}

/** 该路径是否属于本模块自己创建的令牌目录（`grape-dsh-tok-*`） */
function isOwnedAuthPath(path: string): boolean {
  return String(path || '').includes(AUTH_DIR_PREFIX)
}

/** 按路径找回缓存项（路径由 `mkdtemp` 生成，进程内唯一，最多命中一个角色） */
function findAuthEntry(path: string): { role: AuthRole; entry: AuthEntry } | null {
  const target = String(path || '')
  if (!target) return null
  for (const [role, entry] of authCache) {
    if (entry.file === target) return { role, entry }
  }
  return null
}

/** 回收一个缓存项：摘缓存 + 删目录（外部已删时静默） */
function dropAuthEntry(role: AuthRole, entry: AuthEntry): void {
  authCache.delete(role)
  try { rmSync(entry.dir, { recursive: true, force: true }) } catch { /* 已被外部删掉 */ }
}

/**
 * 校验/自愈一个**自有**令牌路径（`grape-dsh-tok-*` 下的文件）。
 *
 * 判据三件套：缓存项存在 + 文件存在 + 缓存项令牌等于**同一来源的当前令牌**。
 * 任一条不成立就按该来源的当前令牌重建（热改 / session 轮换 / 外部误删）；
 * 来源本身已无令牌（如 session token 已不在 env）才返回空串，交调用方按优先级回退。
 *
 * 为什么不能见到自有路径就直接复用：挂载期 `apply()` 必调 {@link publishShellAuthFile}，
 * 运行期 env 里因此总有 `GRAPE_AUTH_FILE` —— 直接复用会把缓存变成一次性快照，
 * 配置热改不生效、文件被外部删掉也不自愈（#70 QA D6）。
 *
 * 缓存项已被换下（热改重建后 env 里还留着旧路径）时，靠 {@link authPathSources}
 * 记住的来源按原身份重建，不会把 session 身份降级成 config。
 *
 * @param fallbackRole 无缓存项时用的角色（config 来源自建文件用；session 恒为 shell）
 */
function refreshOwnedAuthPath(
  path: string,
  ctx: { sessionToken: string; configToken: string },
  fallbackRole: AuthRole,
): string {
  const target = String(path || '')
  const found = findAuthEntry(target)
  const source: AuthSource | undefined = found ? found.entry.source : authPathSources.get(target)
  if (!source) return ''   // 无来源记录（已 dispose / 属于别的进程）：交调用方按角色优先级
  const current = source === 'session' ? ctx.sessionToken : ctx.configToken
  const role: AuthRole = found ? found.role : (source === 'session' ? 'shell' : fallbackRole)

  if (found && current && found.entry.token !== current) {
    // 热改 / session 轮换：同一来源给出了新令牌 → 旧的作废，按该来源重建
    dropAuthEntry(found.role, found.entry)
    return ensureAuthFile(current, role, source)
  }
  if (found && existsSync(found.entry.file)) {
    // 没有「更新」证据时保留既有通道：session 派生路径本身就是任务身份，
    // 不能因为宿主 env 里没有 session token（scrub / 子进程视角）就换成用户级 key。
    rememberPathSource(found.entry.file, source)
    touchDir(found.entry.dir)
    return found.entry.file
  }
  if (found) dropAuthEntry(found.role, found.entry)
  return current ? ensureAuthFile(current, role, source) : ''   // 外部误删自愈 / 缓存已失效
}

/** 该路径是否是**仍然有效**的 session 派生路径（任务身份：发布面不得覆盖） */
function isSessionAuthPath(path: string): boolean {
  const entry = authCache.get('shell')
  if (!entry) return false
  return entry.source === 'session' && entry.file === String(path || '') && existsSync(entry.file)
}

/**
 * 把令牌文件路径发布成 `GRAPE_AUTH_FILE`（模型 shell / headless worker 的继承面）。
 *
 * **不覆盖任务身份**：宿主里已有非本模块的 `GRAPE_AUTH_FILE`（引擎按任务写入的
 * session token 文件）时保持原样；已由任务级 session token 派生的自有路径（shell/worker
 * 角色的文件）同样不覆盖 —— 换掉会让 shell 里的 grape CLI 从「任务级 tk_」降级成
 * 「用户级 grape_」，任务域命令会失效。只刷新本模块 cli 角色的陈旧自有路径。
 *
 * @returns 是否真的写入（未写入 = 已有外部/会话派生路径或本来就是该路径）
 */
export function publishAuthFileEnv(filePath: string, env: EnvLike = process.env): boolean {
  const path = String(filePath || '')
  if (!path) return false
  const current = String(env[AUTH_FILE_ENV] || '')
  if (current === path) return false
  if (current && !isOwnedAuthPath(current)) return false   // 引擎/用户显式设置：不动
  if (current && isSessionAuthPath(current)) return false  // 任务级 session 派生：不动
  env[AUTH_FILE_ENV] = path
  return true
}

/**
 * 插件直 spawn（`execGrape`）该用哪个令牌文件（**只返回路径**，永不返回值）。
 *
 * 优先级（任务身份 > 插件配置）：
 *   ① 宿主已有**外部** `GRAPE_AUTH_FILE`（引擎下发 / 用户设置）→ 原样沿用，不校验不覆盖；
 *      这保证「引擎 task 级 tk_ + 插件工具调用」组合不会把身份换成用户级 key；
 *   ② 宿主路径是**本模块自有**的（挂载期 `publishShellAuthFile` 发布进来的）→ 按缓存项的
 *      来源与令牌重新校验：session 身份沿用、令牌热改/轮换重建、文件被误删自愈；
 *   ③ 都没有 → 用插件配置 `grape-tools.config.token` 的文件（同令牌复用、热改重建）；
 *   ④ 令牌为空 → `''`（调用方按配置缺失处理）。
 */
export function resolveCliAuthFile(opts: { env?: EnvLike; configToken?: string }): string {
  const env = opts.env || process.env
  const current = String(env[AUTH_FILE_ENV] || '')
  const configToken = String(opts.configToken || '').trim()
  const sessionToken = String(env.GRAPE_SESSION_TOKEN || '').trim()
  if (current && !isOwnedAuthPath(current)) return current
  if (current) {
    const fresh = refreshOwnedAuthPath(current, { sessionToken, configToken }, 'cli')
    if (fresh) return fresh
  }
  return configToken ? ensureAuthFile(configToken, 'cli', 'config') : ''
}

/**
 * 模型 shell / headless worker 该用哪个令牌文件（**只返回路径**，永不返回值）。
 *
 * 优先级（任务身份 > 插件配置）：
 *   ① 宿主已有**外部** `GRAPE_AUTH_FILE`（引擎下发，通常装的是任务级 session token）
 *      → 原样沿用（不校验：文件可能还没被引擎挂载）；
 *   ② 宿主路径是**本模块自有**的 → 按缓存项来源校验：session 身份沿用、session token
 *      轮换即按新 session token 重建、文件被误删自愈（挂载期发布后同样生效）；
 *   ③ 无既有路径 → `GRAPE_SESSION_TOKEN` → 同一文件通道；
 *   ④ 再缺 → 用插件配置 `grape-tools.config.token`（唯一来源，不读其它 env 推断）；
 *   ⑤ 全缺 → `''`（调用方按配置缺失处理）。
 */
export function resolveShellAuthFile(opts: { env?: EnvLike; configToken?: string }): string {
  const env = opts.env || process.env
  const current = String(env[AUTH_FILE_ENV] || '')
  const sessionToken = String(env.GRAPE_SESSION_TOKEN || '').trim()
  const configToken = String(opts.configToken || '').trim()
  if (current && !isOwnedAuthPath(current)) return current
  if (current) {
    const fresh = refreshOwnedAuthPath(current, { sessionToken, configToken }, 'shell')
    if (fresh) return fresh
  }
  if (sessionToken) return ensureAuthFile(sessionToken, 'shell', 'session')
  return configToken ? ensureAuthFile(configToken, 'shell', 'config') : ''
}

/** 把当前可用的令牌文件发布进进程 env（插件挂载 / 每次 CLI 调用后刷新） */
export function publishShellAuthFile(opts: { env?: EnvLike; configToken?: string }): string {
  const env = opts.env || process.env
  const path = resolveShellAuthFile({ env, configToken: opts.configToken })
  if (!path) return ''
  publishAuthFileEnv(path, env)
  return path
}

/** dsh `ctx.shellEnv.register()` 的贡献者形态（对端类型未随包发布，这里只约束用到的字段） */
export interface ShellAuthContributor {
  name: string
  variables: Readonly<Record<string, { description: string }>>
  resolve: (execution?: unknown) => Readonly<Record<string, string>>
}

/**
 * 模型 shell 的 shellEnv 贡献者：**只转发文件路径**，不转发令牌值。
 *
 * dsh 在 spawn bash 工具前会用 scrubbedParentEnv() 剔除名字命中
 * /KEY|PASSWORD|SECRET|TOKEN/i 的变量；`GRAPE_AUTH_FILE` 不命中，加上这份显式贡献
 * 后无论宿主 env 有没有它，模型 shell 里都拿得到路径。每次 resolve 重新求值，
 * 配置热改（令牌轮换）后新 shell 立刻指向新文件。
 */
export function createShellAuthContributor(opts: {
  getConfigToken?: () => string
  env?: EnvLike
}): ShellAuthContributor {
  return {
    name: 'grape-auth-file',
    variables: {
      [AUTH_FILE_ENV]: {
        description: 'Path to the 0600 file holding the Grape token (token value itself is never passed via env)',
      },
    },
    resolve() {
      const path = resolveShellAuthFile({
        env: opts.env || process.env,
        configToken: String(opts.getConfigToken?.() || ''),
      })
      const out: Record<string, string> = {}
      if (path) out[AUTH_FILE_ENV] = path
      return out
    },
  }
}

// 模块加载即清扫（SIGKILL 兜底）并登记退出回收。
sweepStaleAuthDirs()
process.once('exit', disposeAuthFiles)