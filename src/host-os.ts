/**
 * 宿主平台探测（跨平台适配）。
 *
 * 服务端按 host_os 渲染接管脚本与 prompt；插件负责上报 + 落地，
 * 不在插件里维护第二套脚本内容（单一事实源：服务端 build_script_assets）。
 */

import { existsSync } from 'node:fs'
import { arch as nodeArch, homedir, platform as nodePlatform, release } from 'node:os'
import { win32 as winPath } from 'node:path'

export type HostOs = 'windows' | 'darwin' | 'linux'
export type HostShell = 'powershell' | 'cmd' | 'bash' | 'zsh'

export interface HostInfo {
  /** 归一后的 OS 名（与服务端 normalize_host_os 对齐） */
  os: HostOs
  /** 原始 process.platform（win32 / darwin / linux） */
  raw: string
  arch: string
  shell: HostShell
  release: string
  home: string
  /** true = 需要按 Windows 语义处理（路径、换行、chmod） */
  isWindows: boolean
}

export function normalizeHostOs(value: string | undefined | null): HostOs {
  const v = String(value || '').trim().toLowerCase()
  if (v === 'windows' || v === 'win32' || v === 'win' || v === 'windows-nt') return 'windows'
  if (v === 'darwin' || v === 'macos' || v === 'mac' || v === 'osx') return 'darwin'
  return 'linux'
}

export function detectHostInfo(): HostInfo {
  const raw = String(nodePlatform() || 'linux')
  const os = normalizeHostOs(raw)
  let shell: HostShell = 'bash'
  if (os === 'windows') {
    // PowerShell 是 Windows 主路径（服务端渲染 .ps1）；COMSPEC 存在时仍可用 cmd 兜底
    shell = 'powershell'
  } else if (os === 'darwin') {
    shell = 'zsh'
  }
  return {
    os,
    raw,
    arch: String(nodeArch() || ''),
    shell,
    release: String(release() || ''),
    home: homedir(),
    isWindows: os === 'windows',
  }
}

/** 单引号包裹，内部单引号按平台转义（POSIX: '\'' ；PowerShell: ''） */
export function quoteArg(value: string, shell: HostShell): string {
  const v = String(value ?? '')
  if (shell === 'powershell') return "'" + v.replace(/'/g, "''") + "'"
  if (shell === 'cmd') return '"' + v.replace(/"/g, '""') + '"'
  return "'" + v.replace(/'/g, "'\\''") + "'"
}

/** 平台归一化路径（用于跨平台比较/正则匹配；Windows 反斜杠转正斜杠、盘符保留） */
export function normalizePath(p: string): string {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '')
}

// ─────────────────────────── PowerShell 探测（Issue #76） ───────────────────────────

export type PowerShellFlavor = 'pwsh' | 'powershell'

export interface PowerShellProbe {
  ok: boolean
  /** 'pwsh' = PowerShell 7；'powershell' = Windows PowerShell 5.1；'' = 均不可用 */
  flavor: PowerShellFlavor | ''
  /** 可直接放进命令行的可执行名（pwsh / powershell.exe / ''） */
  command: string
  /** 命中时的可执行文件路径 */
  path: string
  /** 不可用原因码（当前仅 'no-powershell'，可用时为空串） */
  reason: string
  /** 可操作修复建议（不可用时非空） */
  hint: string
}

export type EnvLike = Record<string, string | undefined>

export interface ScriptInvocationOptions {
  /** 已探测结果；不传则按 env/exists 现场探测 */
  probe?: PowerShellProbe
  env?: EnvLike
  exists?: (candidate: string) => boolean
}

const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD'

export const POWERSHELL_MISSING_HINT =
  '未找到可用的 PowerShell：请安装 Windows PowerShell 5.1（系统自带 powershell.exe）或将 PowerShell 7（pwsh）加入 PATH 后重试。'

function defaultExists(candidate: string): boolean {
  try {
    return existsSync(candidate)
  } catch {
    return false
  }
}

function pathEntries(env: EnvLike): string[] {
  // Windows 的 PATH 变量名大小写不定（PATH / Path / path）；分隔符固定为 ';'
  const raw = String(env.PATH ?? env.Path ?? env.path ?? '')
  return raw
    .split(';')
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1').trim())
    .filter(Boolean)
}

function pathExts(env: EnvLike): string[] {
  const raw = String(env.PATHEXT ?? '')
  const exts = raw
    .split(';')
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => /^\.[a-z0-9]+$/.test(ext))
  // PATHEXT 缺失/空 → Windows 默认值（.EXE 必在，才能探到 pwsh.exe / powershell.exe）
  return exts.length ? exts : DEFAULT_PATHEXT.toLowerCase().split(';')
}

function findOnPath(name: string, env: EnvLike, exists: (candidate: string) => boolean): string {
  const exts = pathExts(env)
  for (const dir of pathEntries(env)) {
    for (const ext of exts) {
      const candidate = winPath.join(dir, name + ext)
      if (exists(candidate)) return candidate
    }
  }
  return ''
}

/**
 * Windows PowerShell 探测（纯 JS：PATH + PATHEXT，不起子进程）。
 * 优先级：PowerShell 7（pwsh）> Windows PowerShell 5.1（powershell.exe）> 不可用。
 * 在 Linux CI 上通过注入 env/exists 即可单测。
 */
export function resolvePowerShell(
  env: EnvLike = process.env as EnvLike,
  exists: (candidate: string) => boolean = defaultExists,
): PowerShellProbe {
  const pwsh = findOnPath('pwsh', env, exists)
  if (pwsh) {
    return { ok: true, flavor: 'pwsh', command: 'pwsh', path: pwsh, reason: '', hint: '' }
  }
  const legacy = findOnPath('powershell', env, exists)
  if (legacy) {
    return { ok: true, flavor: 'powershell', command: 'powershell.exe', path: legacy, reason: '', hint: '' }
  }
  return { ok: false, flavor: '', command: '', path: '', reason: 'no-powershell', hint: POWERSHELL_MISSING_HINT }
}

/**
 * 供接管 prompt/响应提示的 Windows 前置依赖说明。
 * 探测不到 PowerShell 时给出「安装 Windows PowerShell 5.1 / 把 pwsh 加入 PATH」的可操作指引。
 */
export function windowsPowerShellNotice(probe: PowerShellProbe): string {
  if (probe.ok && probe.flavor === 'pwsh') return ''
  if (probe.ok) {
    return 'Windows 接管前置依赖：未检测到 PowerShell 7（pwsh），已回退 Windows PowerShell 5.1（powershell.exe）执行接管脚本。'
  }
  return `Windows 接管前置依赖缺失：${POWERSHELL_MISSING_HINT}`
}

/**
 * Windows 接管 prompt 本机归一：
 *   - pwsh 可用 → 原样保留 pwsh 调用；
 *   - 仅 5.1 → 所有 `pwsh ... -File .\x.ps1 ...` 的命令名换成 powershell.exe（参数原样保留）；
 *   - 两者皆无 → 换成同名 `.cmd` 兼容入口（wrapper 首错打印可操作原因并非零退出）。
 * 普通说明文字里出现「pwsh」不会被误改（必须匹配 `-File *.ps1` 调用形态）。
 */
export function normalizeWindowsPrompt(prompt: string, probe: PowerShellProbe): string {
  const src = String(prompt ?? '')
  if (probe.ok && probe.flavor === 'pwsh') return src
  const pwshCall = /\bpwsh(?:\.exe)?(?:\s+-[A-Za-z]+(?:\s+(?:Bypass|RemoteSigned|AllSigned|Unrestricted|Restricted|Default|Process|CurrentUser|LocalMachine))?)*\s+-File\s+("[^"]+\.ps1"|'[^']+\.ps1'|[^\s"'`]+\.ps1)/gi
  return src.replace(pwshCall, (match, scriptArg: string) => {
    if (probe.ok && probe.flavor === 'powershell') {
      return match.replace(/^pwsh(?:\.exe)?/i, 'powershell.exe')
    }
    return scriptArg.replace(/\.ps1(["']?)$/i, '.cmd$1')
  })
}

/** shell 里执行某个脚本的调用形式（与执行器无关，仅用于提示文案） */
export function scriptInvocation(
  host: HostInfo,
  filename: string,
  args: string[] = [],
  opts: ScriptInvocationOptions = {},
): string {
  if (host.isWindows) {
    const probe = opts.probe ?? resolvePowerShell(opts.env, opts.exists)
    const a = args.map((x) => quoteArg(x, 'powershell')).join(' ')
    if (!probe.ok) {
      // 无可执行 PowerShell：交给同名 .cmd 兼容入口（首错即打印可操作原因并非零退出）
      const wrapper = filename.replace(/\.ps1$/i, '.cmd')
      return `.\\${wrapper}${a ? ' ' + a : ''}`
    }
    const bin = probe.flavor === 'pwsh' ? 'pwsh' : 'powershell.exe'
    return `${bin} -ExecutionPolicy Bypass -File .\\${filename}${a ? ' ' + a : ''}`
  }
  const a = args.map((x) => quoteArg(x, 'bash')).join(' ')
  return `sh ./${filename}${a ? ' ' + a : ''}`
}