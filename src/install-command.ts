/**
 * 注册本机为 Grape worker 的安装命令（跨平台）+ 执行器。
 *
 * 服务端已提供两套等价端点：
 *   GET /api/runtime/install       → install-worker.sh（Linux / macOS）
 *   GET /api/runtime/install.ps1   → install-worker.ps1（Windows）
 * 这里按宿主 OS 选其中一套，避免给 Windows 用户一条 `| bash` 的死命令。
 */

import { spawn } from 'node:child_process'
import { readdirSync, statSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join as joinPath } from 'node:path'

import type { HostInfo } from './host-os.js'
import { appHeaders } from './app-headers.js'

/** 下载安装包 + 建 venv + pip 安装，慢网常见 5 分钟以上，留 10 分钟。 */
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000
/** 只保留输出尾部（失败诊断用），安装脚本全程可达数 MB，不能无限留在内存里。 */
const OUTPUT_TAIL_CHARS = 200_000
/** 失败时回传 stderr/stdout 尾部行数（面板直接展示，便于定位）。 */
const FAILURE_TAIL_LINES = 20
/** UTF-8 BOM：Windows PowerShell 5.1 凭 BOM 识别 UTF-8，缺省会按 ANSI/GBK 误读。 */
const BOM_UTF8 = '\ufeff'

/** 允许出现在 token / device 里的字符（token 常为 base64url/URL-safe，不含空格与 shell 元字符）。 */
const SAFE_TOKEN = /^[A-Za-z0-9._~+/=-]{1,512}$/
const SAFE_DEVICE = /^[A-Za-z0-9._-]{1,64}$/

/**
 * baseUrl 只接受 http(s)、无用户名密码、无空白/引号 —— 它会被拼进 shell 命令，
 * 不能让 `"; rm -rf ~ #` 这类值混进去。返回去掉尾部斜杠的规范化 URL。
 */
export function safeBaseUrl(raw: string): string {
  const input = String(raw || '').trim()
  let parsed: URL
  try {
    parsed = new URL(input)
  }
  catch {
    throw new Error('worker 安装：baseUrl 不是合法 URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`worker 安装：baseUrl 只支持 http(s)，收到 ${parsed.protocol}`)
  }
  if (!parsed.hostname) throw new Error('worker 安装：baseUrl 缺少主机名')
  if (parsed.username || parsed.password) throw new Error('worker 安装：baseUrl 不允许携带用户名/密码')
  if (/[\s"'`;$&|<>(){}\\]/.test(input)) throw new Error('worker 安装：baseUrl 含非法字符')
  return parsed.toString().replace(/\/+$/, '')
}

export function safeToken(token: string): string {
  const t = String(token || '')
  if (!SAFE_TOKEN.test(t)) throw new Error('worker 安装：token 含非法字符（只允许字母数字与 . _ ~ + / = -）')
  return t
}

export function safeDevice(device: string): string {
  const d = String(device || '').trim()
  if (!d) return ''
  if (!SAFE_DEVICE.test(d)) throw new Error('worker 安装：device 含非法字符（只允许字母数字与 . _ -）')
  return d
}

/** POSIX shell 单引号转义：' -> '\'' */
export function shQuote(value: string): string {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

/** PowerShell 单引号转义：' -> '' */
export function psQuote(value: string): string {
  return `'${String(value).replace(/'/g, "''")}'`
}

/** 安装命令从环境变量读 token 时使用的变量名（避免 token 出现在进程命令行里）。 */
export const INSTALL_TOKEN_ENV = 'GRAPE_INSTALL_TOKEN'

export function workerInstallCommand(
  baseUrl: string,
  token: string,
  device: string,
  host: HostInfo,
  serverOverride = '',
): string {
  const base = safeBaseUrl(serverOverride || baseUrl || '')
  const tok = safeToken(token)
  const dev = safeDevice(device)
  return buildInstallCommand(base, tok, dev, host, false)
}

/**
 * 执行用命令：token 不进命令行，改为在命令里引用环境变量，调用方把值放进 spawn 的 env。
 * 这样 `ps`/任务管理器看不到 token，也不会有任何值被拼进 shell 字符串。
 */
export function workerInstallCommandWithEnv(
  baseUrl: string,
  token: string,
  device: string,
  host: HostInfo,
  serverOverride = '',
): { command: string; env: Record<string, string> } {
  const base = safeBaseUrl(serverOverride || baseUrl || '')
  const tok = safeToken(token)
  const dev = safeDevice(device)
  return { command: buildInstallCommand(base, '', dev, host, true), env: { [INSTALL_TOKEN_ENV]: tok } }
}

function buildInstallCommand(
  base: string,
  token: string,
  dev: string,
  host: HostInfo,
  fromEnv: boolean,
): string {
  const tokenExpr = fromEnv
    ? (host.isWindows ? `$env:${INSTALL_TOKEN_ENV}` : `"$${INSTALL_TOKEN_ENV}"`)
    : (host.isWindows ? psQuote(token) : shQuote(token))
  const devExpr = dev ? ` -Device ${psQuote(dev)}` : ''
  if (host.isWindows) {
    // Python PATH 救援（2026-12-02）：不少 Windows 机器没有真 Python（PATH 上只有
    // Microsoft Store 的 python.exe 占位 stub，探测空输出/exit 9009），worker 包又只带
    // Linux 解释器 —— install.ps1 的 Find-Python 直接 Fail，接入永远失败。
    // DSH 宿主自带完整 Python 3.12 运行时（依赖 wheels 也是 cp312/win_amd64，完全匹配），
    // 把它前置进 PATH 即可救活。多个候选目录逐个探测，已含的不再重复前置。
    const rescue = dshPythonRescueDirs()
    let rescuePrefix = ''
    if (rescue.length > 0) {
      const expr = rescue.map((d) => psQuote(d)).join(',')
      rescuePrefix = `foreach ($d in @(${expr})) { if (Test-Path (Join-Path $d 'python.exe') -and -not ($env:Path -split ';' -contains $d)) { $env:Path = "$d;$env:Path" } }; `
    }
    return rescuePrefix
      + `& ([scriptblock]::Create((irm ${psQuote(`${base}/api/runtime/install.ps1`)})))`
      + ` -Token ${tokenExpr} -Server ${psQuote(base)}${devExpr}`
  }
  const devSh = dev ? ` --device ${shQuote(dev)}` : ''
  return `curl -sSL ${shQuote(`${base}/api/runtime/install`)}`
    + ` | bash -s -- --token ${tokenExpr} --server ${shQuote(base)}${devSh}`
}

/**
 * DSH 自带 Python 的候选目录（Windows PATH 救援用）。
 *
 * 布局：`$DSH_HOME/dsh-runtimes/<runtime-id>/dependencies/python/python.exe`。
 * 扫描 dsh-runtimes 下所有 runtime，取 python.exe 存在者；找不到返回空数组
 * （POSIX 系统普遍自带 python3，本救援只对 Windows 有意义 —— 但函数本身不做平台
 * 判断，调用点按需用）。
 */
export function dshPythonRescueDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const dshHome = env.DSH_HOME
  if (!dshHome) return []
  const root = joinPath(dshHome, 'dsh-runtimes')
  let entries: string[]
  try {
    entries = readdirSync(root)
  }
  catch {
    return []
  }
  const out: string[] = []
  for (const entry of entries.slice(0, 8)) {
    const dir = joinPath(root, entry, 'dependencies', 'python')
    try {
      if (statSync(joinPath(dir, 'python.exe')).isFile()) out.push(dir)
    }
    catch { /* 该 runtime 无 python —— 跳过 */ }
    if (out.length >= 2) break // 2 个候选足够；更多只会稀释 PATH
  }
  return out
}

/**
 * install.ps1 的 pip 路由补丁：在 `Invoke-PipQuiet` 的 param 块之后注入，
 * 把 `pip.exe` 调用改走 `python.exe -m pip`（绕开 App Control 对 venv pip shim 的拦截）。
 *
 * 锚点 = param 块结束的 `    )` + 紧随其后的首个 `    $prevEAP = $ErrorActionPreference`
 * （tar 段也有 `$prevEAP`，但其前一行是 8 空格的 `$tarErr`，不会撞锚点）。
 *
 * ⚠️ 替换**必须用函数式**（`() => replacement`）：
 *    补丁正文里有 `'pip\.exe$'`，字符串式 `replace(anchor, 字符串)` 会把其中的 `$'`
 *    当成特殊序列「匹配之后的整段文本」展开 —— 实测把 58KB 的 install.ps1 胀到 167KB、
 *    插入点后的脚本被复制一份，PowerShell 从 `'^RUNTIME_DEVICE_NAME=(.+)$'` 那行开始
 *    报「意外的标记 / 一元运算符缺少表达式」，接入直接失败（2026-12-02 实测）。
 *    函数式替换不做 `$` 展开，正文按字面插入。
 */
export function applyPipRoutingPatch(text: string): { text: string; applied: boolean } {
  const pipPatch = [
    '    # [grape-dsh patch] App Control blocks venv pip.exe shims -> route via python.exe -m pip',
    '    if ($CommandPath -match \'pip\\.exe$\') {',
    '        $CommandPath = $CommandPath -replace \'pip\\.exe$\', \'python.exe\'',
    '        if (-not $Arguments) { $Arguments = @() }',
    '        $Arguments = @(\'-m\',\'pip\') + $Arguments',
    '    }',
    '',
    '',
  ].join('\r\n')
  for (const nl of ['\r\n', '\n']) {
    const anchor = `    )${nl}    $prevEAP = $ErrorActionPreference`
    if (!text.includes(anchor)) continue
    const replacement = `    )${nl}${pipPatch}    $prevEAP = $ErrorActionPreference`
    // 见上方说明：函数式替换，禁止改成字符串式
    return { text: text.replace(anchor, () => replacement), applied: true }
  }
  return { text, applied: false }
}

/**
 * 面板接入路径的 Windows 安装执行器（2026-12-02）：下载 install.ps1 → 打两个
 * 已知兼容性补丁 → 落盘（带 BOM）→ 以 `-EncodedCommand` 执行本地文件。
 *
 * 为什么不继续走 `irm | iex`（原 runWorkerInstallCommand 路径）：
 *   1. **App Control 拦截 venv pip.exe shim**（实测 2026-12-02：Windows
 *      Defender Application Control 策略拦截 `~\grape\.venv\Scripts\pip.exe`，
 *      "An Application Control policy has blocked this file"；同一 venv 的
 *      `python.exe -m pip` 完全正常）。install.ps1 的依赖安装直接调 pip.exe → 全灭。
 *      补丁：在 Invoke-PipQuiet 的 param 块后注入路由 —— pip.exe → python.exe -m pip。
 *   2. **无 BOM UTF-8 在 Windows PowerShell 5.1 下按 ANSI/GBK 误读**中文注释，
 *      脚本语法直接崩（实测）。落盘时显式写 UTF-8 **带 BOM**。
 * 补丁锚点不匹配（服务端改了脚本）时：不补丁、原样执行 —— 宁可回到既有行为，
 *      也不让「补丁找不到」阻塞接入。
 *
 * token 不进 argv：沿用 GRAPE_INSTALL_TOKEN 环境变量 + EncodedCommand 包装
 * （编码内容不出现在进程列表可见的命令行里）。
 */
export async function runWorkerOnboardInstall(options: {
  baseUrl: string
  device: string
  host: HostInfo
  tokenEnv?: Record<string, string>
  onLine?: (line: string) => void
}): Promise<{ stdout: string; patched: string[] }> {
  const base = safeBaseUrl(options.baseUrl)
  const dev = safeDevice(options.device)
  const patched: string[] = []
  // 1) 下载安装脚本（安装端点本身公开可 GET）
  const res = await fetch(`${base}/api/runtime/install.ps1`, {
    headers: { accept: 'text/plain', ...appHeaders() },
    signal: AbortSignal.timeout(60_000),
  })
  if (!res.ok) throw new Error(`下载 install.ps1 失败 HTTP ${res.status}`)
  let text = await res.text()

  // 2) 兼容性补丁一：pip.exe → python.exe -m pip（App Control 救援）
  const pip = applyPipRoutingPatch(text)
  text = pip.text
  if (pip.applied) patched.push('pip.exe→python -m pip (App Control)')
  else options.onLine?.('[grape-dsh] pip.exe 补丁锚点未命中（服务端脚本已变更），按原脚本继续')

  // 3) 落盘：UTF-8 带 BOM（Windows PowerShell 5.1 无 BOM 会按 GBK 误读中文注释）
  const tmpDir = tmpdir()
  const scriptPath = joinPath(tmpDir, `grape-onboard-install-${Date.now().toString(36)}.ps1`)
  writeFileSync(scriptPath, BOM_UTF8 + text, 'utf8')

  // 4) PATH 救援 + 以本地文件执行（token 走 env，参数进 EncodedCommand）
  const rescue = dshPythonRescueDirs()
  const rescueLines = rescue
    .map((d) => `if (Test-Path '${d.replace(/'/g, "''")}\\python.exe') { $env:Path = '${d.replace(/'/g, "''")};' + $env:Path }`)
    .join(' ')
  const wrapper = `${rescueLines} & '${scriptPath.replace(/'/g, "''")}' -Token $env:${INSTALL_TOKEN_ENV} -Server '${base.replace(/'/g, "''")}'${dev ? ` -Device '${dev.replace(/'/g, "''")}'` : ''}`
  const bin = 'powershell.exe'
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
    Buffer.from(wrapper, 'utf16le').toString('base64')]

  try {
    const result = await new Promise<{ stdout: string }>((resolve, reject) => {
      const child = spawn(bin, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...(options.tokenEnv ?? {}) },
      })
      // 复用 runWorkerInstallCommand 的流式管线（超时/尾部裁剪口径一致）
      const collector = { out: '', err: '', pendingOut: '', pendingErr: '' }
      const emit = (line: string) => {
        const t = line.trim()
        if (t) options.onLine?.(t)
      }
      const consume = (chunk: string, isErr: boolean) => {
        const sink = isErr ? 'err' : 'out'
        collector[sink] = `${collector[sink]}${chunk}`.slice(-OUTPUT_TAIL_CHARS)
        const pendKey = isErr ? 'pendingErr' : 'pendingOut'
        collector[pendKey] += chunk
        const parts = collector[pendKey].split(/\r?\n/)
        collector[pendKey] = parts.pop() ?? ''
        for (const line of parts) emit(line)
      }
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* 已退出 */ }
      }, INSTALL_TIMEOUT_MS)
      child.stdout?.on('data', (data: Buffer) => consume(data.toString('utf-8'), false))
      child.stderr?.on('data', (data: Buffer) => consume(data.toString('utf-8'), true))
      child.on('error', (error) => {
        clearTimeout(timer)
        reject(toInstallError(error))
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        emit(collector.pendingOut)
        emit(collector.pendingErr)
        if (code === 0) {
          resolve({ stdout: collector.out })
          return
        }
        reject(toInstallError({ message: `exit code ${code ?? 'null'}`, stdout: collector.out, stderr: collector.err }))
      })
    })
    return { ...result, patched }
  }
  finally {
    // 执行完（无论成败）清理临时脚本
    try { unlinkSync(scriptPath) } catch { /* Windows 上文件仍被占用时静默 */ }
  }
}

/** 给 UI 显示的一行人类可读说明 */
export function workerInstallHint(host: HostInfo): string {
  return host.isWindows
    ? 'Windows：在 PowerShell 里执行（脚本走 install.ps1，后台 Start-Process 启动）'
    : `macOS/Linux：在终端里执行（脚本走 install.sh，${host.os === 'darwin' ? 'launchd/nohup' : 'systemd/nohup'} 启动）`
}

export interface InstallRunOptions {
  /** 每收到一行输出回调一次（面板用于显示安装进度） */
  onLine?: (line: string) => void
  /** 额外环境变量（执行用命令从 INSTALL_TOKEN_ENV 读 token，避免出现在命令行里） */
  env?: Record<string, string>
}

/**
 * 在当前宿主机上执行 workerInstallCommand() 生成的安装命令（**异步流式**）。
 *
 * 为什么必须异步：安装脚本要下载 80MB+ 的包、建 venv、pip 安装，动辄 1~5 分钟。
 * 早期实现用 `execFileSync` —— 那是同步调用，会**阻塞宿主 Node 事件循环**：
 * 安装期间面板的 `/check`、`/onboard` 等全部请求一起挂起，用户看到的就是
 * 「正在检查接入状态…」长时间假死（2026-11-19 实测）。改为 `spawn` + 流式读取后，
 * 事件循环保持可用，面板可以持续刷新并显示安装进度。
 *
 * 平台差异（两个坑都实际踩过）：
 *   1. Windows：命令是 PowerShell 片段（`& ([scriptblock]::Create((irm ...))) ...`）。
 *      交给 cmd.exe 会报「此时不应有 &。」——`&` 是 cmd 的命令分隔符，脚本一行都不会执行。
 *      所以走 `powershell.exe -EncodedCommand`（base64 / UTF-16LE），绕开引号与中文路径解析。
 *   2. macOS / Linux：命令是 POSIX 片段（`curl … | bash -s -- …`），显式交给 `/bin/sh -c`，
 *      不依赖默认 shell，也不受用户登录 shell（zsh）的别名/配置影响。
 *
 * 流式收集天然没有 `maxBuffer` 上限（早期曾因默认 1MB 触发 `ENOBUFS` 把安装中途杀掉），
 * 这里只保留输出尾部用于失败诊断。
 */
export function runWorkerInstallCommand(
  command: string,
  options: InstallRunOptions = {},
): Promise<{ stdout: string }> {
  const isWindows = process.platform === 'win32'
  const bin = isWindows ? 'powershell.exe' : '/bin/sh'
  const args = isWindows
    ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')]
    : ['-c', command]

  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(bin, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...(options.env ?? {}) },
      })
    }
    catch (error) {
      reject(toInstallError(error))
      return
    }

    let outText = ''
    let errText = ''
    let pendingOut = ''
    let pendingErr = ''
    let timedOut = false
    let spawnError: Error | null = null

    const emitLine = (line: string): void => {
      const text = line.trim()
      if (text && options.onLine) options.onLine(text)
    }
    const consume = (chunk: string, isErr: boolean): void => {
      if (isErr) {
        errText = `${errText}${chunk}`.slice(-OUTPUT_TAIL_CHARS)
        pendingErr += chunk
        const parts = pendingErr.split(/\r?\n/)
        pendingErr = parts.pop() ?? ''
        for (const line of parts) emitLine(line)
        return
      }
      outText = `${outText}${chunk}`.slice(-OUTPUT_TAIL_CHARS)
      pendingOut += chunk
      const parts = pendingOut.split(/\r?\n/)
      pendingOut = parts.pop() ?? ''
      for (const line of parts) emitLine(line)
    }

    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill('SIGKILL')
      }
      catch { /* 已退出 */ }
    }, INSTALL_TIMEOUT_MS)

    child.stdout?.on('data', (data: Buffer) => consume(data.toString('utf-8'), false))
    child.stderr?.on('data', (data: Buffer) => consume(data.toString('utf-8'), true))
    child.on('error', (error) => {
      spawnError = error
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      emitLine(pendingOut)
      emitLine(pendingErr)
      if (spawnError) {
        reject(toInstallError(spawnError))
        return
      }
      if (timedOut) {
        reject(new Error(
          `worker 安装命令超时（${Math.round(INSTALL_TIMEOUT_MS / 60000)} 分钟）`
          + `${tailText(errText || outText) ? `\n${tailText(errText || outText)}` : ''}`,
        ))
        return
      }
      if (code === 0) {
        resolve({ stdout: outText })
        return
      }
      reject(toInstallError({ message: `exit code ${code ?? 'null'}`, stdout: outText, stderr: errText }))
    })
  })
}

function tailText(text: string): string {
  return String(text ?? '')
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-FAILURE_TAIL_LINES)
    .join('\n')
}

/** 把子进程失败包装成人类可读的错误：保留原因 + 输出尾部（面板会直接显示这段）。 */
function toInstallError(error: unknown): Error {
  const e = error as { message?: string; stdout?: string; stderr?: string } | undefined
  const tail = tailText(String(e?.stderr ?? '')) || tailText(String(e?.stdout ?? ''))
  const message = ['worker 安装命令执行失败', String(e?.message ?? error)]
    .concat(tail ? [tail] : [])
    .join('\n')
  return new Error(message)
}
