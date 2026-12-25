/**
 * Issue #77：Windows 接管环境依赖解析 + PATH 注入 + preflight 门禁。
 *
 * 契约面：
 *   ① resolveGitBin：PATH 优先，Windows 再枚举 PortableGit 版本目录 / 常见安装目录，全缺失 source=missing；
 *   ② resolveGrapeBin：补 Python Scripts 常见目录（已装但 PATH 缺 grape 的实测场景）；
 *   ③ resolvePowerShellBin：pwsh 优先、powershell.exe 兜底（fallback=true），都不在 source=missing；
 *   ④ evaluateTakeoverPreflight：缺 grape/git 时 ok=false + missing/tried/fix 结构化输出，pwsh 缺失只 warning；
 *   ⑤ prepareTakeoverWorkspace：env 文件前置 PATH（保留原值）、Windows 额外产出可 dot-source 的 .ps1，
 *      写入失败不静默成功；
 *   ⑥ takeover 路由：返回 ready 前过 preflight，缺依赖回 code=missing_dependency 且不置 ready。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

import {
  evaluateTakeoverPreflight,
  resolveGitBin,
  resolveGrapeBin,
  resolvePowerShellBin,
} from '../lib/local-runtime.js'
import { prepareTakeoverWorkspace, stageTakeoverLocal } from '../lib/index.js'
import { takeoverFailureText } from '../lib/takeover-plan.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '..')
const POSIX = process.platform !== 'win32'

// ─────────────────────────── resolveGitBin ───────────────────────────

test('resolveGitBin：Windows PortableGit 版本目录枚举命中（按版本目录探测 cmd/git.exe）', () => {
  const home = 'C:\\Users\\u'
  const verDir = 'C:\\Users\\u\\.workbuddy\\binaries\\PortableGit\\versions'
  const hit = `${verDir}\\2.45.0\\cmd\\git.exe`
  const past = `${verDir}\\2.44.1\\cmd\\git.exe`
  const r = resolveGitBin({
    platform: 'win32',
    home,
    env: {},
    exists: (p) => p === past || p === hit,
    probe: (bin) => bin === hit,
    readDir: (dir) => (dir === verDir ? ['2.44.1', '2.45.0'] : []),
  })
  assert.equal(r.source, 'PortableGit')
  assert.equal(r.bin, hit)
  assert.ok(r.tried.includes(past) && r.tried.includes(hit), '应把枚举到的版本候选记入 tried')
})

test('resolveGitBin：仅 PATH 命中 → source=PATH', () => {
  const r = resolveGitBin({
    platform: 'win32',
    home: 'C:\\Users\\u',
    env: {},
    exists: () => false,
    probe: (bin) => bin === 'git.exe',
    readDir: () => [],
  })
  assert.equal(r.source, 'PATH')
  assert.equal(r.bin, 'git.exe')
  assert.ok(r.tried.length >= 1)
})

test('resolveGitBin：POSIX 仅 PATH 命中 / 全缺失 source=missing', () => {
  const hit = resolveGitBin({
    platform: 'linux',
    home: '/home/u',
    env: {},
    exists: () => false,
    probe: (bin) => bin === 'git',
  })
  assert.equal(hit.source, 'PATH')
  assert.equal(hit.bin, 'git')

  const missing = resolveGitBin({
    platform: 'win32',
    home: 'C:\\Users\\u',
    env: {},
    exists: () => false,
    probe: () => false,
    readDir: () => [],
  })
  assert.equal(missing.source, 'missing')
  assert.equal(missing.bin, 'git.exe')
  assert.ok(missing.tried.length > 0, '全缺失时也要给出探测过的候选路径')
})

test('resolveGitBin：PortableGit 路径含空格也能命中（WorkBuddy 装在带空格用户目录）', () => {
  const home = 'C:\\Users\\John Doe'
  const verDir = `${home}\\.workbuddy\\binaries\\PortableGit\\versions`
  const hit = `${verDir}\\2.45.0\\cmd\\git.exe`
  const r = resolveGitBin({
    platform: 'win32',
    home,
    env: {},
    exists: (p) => p === hit,
    probe: (bin) => bin === hit,
    readDir: (dir) => (dir === verDir ? ['2.45.0'] : []),
  })
  assert.equal(r.source, 'PortableGit')
  assert.equal(r.bin, hit)
  assert.ok(r.bin.includes('John Doe'))
})

// ─────────────────────────── resolveGrapeBin（补 Python Scripts 目录）───────────────────────────

test('resolveGrapeBin：已装但 PATH 缺 grape（Program Files\\Python312\\Scripts\\grape.exe）→ 常见目录命中', () => {
  const hit = 'C:\\Program Files\\Python312\\Scripts\\grape.exe'
  const r = resolveGrapeBin({
    platform: 'win32',
    env: { ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' },
    home: 'C:\\Users\\u',
    exists: (p) => p === hit,
    probe: (bin) => bin === hit,
    readDir: (dir) => (dir === 'C:\\Program Files' ? ['Python312', 'Common Files'] : []),
  })
  assert.equal(r.source, 'common-dir')
  assert.equal(r.bin, hit)
})

// ─────────────────────────── resolvePowerShellBin ───────────────────────────

test('resolvePowerShellBin：pwsh 优先、powershell.exe 兜底（fallback=true）、全缺失 missing', () => {
  const pwsh = resolvePowerShellBin({
    platform: 'win32',
    probe: (bin) => bin === 'pwsh.exe' || bin === 'powershell.exe',
  })
  assert.equal(pwsh.source, 'pwsh')
  assert.equal(pwsh.bin, 'pwsh.exe')
  assert.equal(pwsh.fallback, false)

  const legacy = resolvePowerShellBin({
    platform: 'win32',
    probe: (bin) => bin === 'powershell.exe',
  })
  assert.equal(legacy.source, 'powershell')
  assert.equal(legacy.bin, 'powershell.exe')
  assert.equal(legacy.fallback, true)

  const missing = resolvePowerShellBin({ platform: 'win32', probe: () => false })
  assert.equal(missing.source, 'missing')
  assert.equal(missing.fallback, false)
  assert.ok(missing.tried.length >= 2)
})

// ─────────────────────────── evaluateTakeoverPreflight ───────────────────────────

test('preflight：Windows 缺 grape/git → ok=false、missing 列表、tried 候选、fix 修复指引', () => {
  const pre = evaluateTakeoverPreflight({
    platform: 'win32',
    home: 'C:\\Users\\u',
    env: {},
    exists: () => false,
    probe: () => false,
    readDir: () => [],
  })
  assert.equal(pre.ok, false)
  assert.deepEqual(pre.missing, ['grape', 'git'])
  assert.ok(pre.tried.grape.length > 0 && pre.tried.git.length > 0)
  assert.match(pre.fix, /grape/)
  assert.match(pre.fix, /git/)
  assert.match(pre.fix, /PATH|安装/)
})

test('preflight：grape/git 都有但 pwsh 缺失、powershell.exe 可用 → ok=true + warning（不硬失败）', () => {
  const grapeBin = 'C:\\Program Files\\Python312\\Scripts\\grape.exe'
  const gitBin = 'C:\\Program Files\\Git\\cmd\\git.exe'
  const pre = evaluateTakeoverPreflight({
    platform: 'win32',
    home: 'C:\\Users\\u',
    env: { ProgramFiles: 'C:\\Program Files' },
    exists: (p) => p === grapeBin || p === gitBin,
    probe: (bin) => bin === grapeBin || bin === gitBin || bin === 'powershell.exe',
    readDir: (dir) => (dir === 'C:\\Program Files' ? ['Python312'] : []),
  })
  assert.equal(pre.ok, true)
  assert.deepEqual(pre.missing, [])
  assert.equal(pre.powershell.bin, 'powershell.exe')
  assert.equal(pre.powershell.fallback, true)
  assert.ok(pre.warnings.some((w) => w.includes('powershell.exe')), '回退 5.1 需给出 warning')
})


test('resolveGrapeBin/preflight：显式 config/env 路径也探活，失效路径不得绕过门禁', () => {
  const cfg = resolveGrapeBin({
    configured: 'D:\\missing\\grape.exe',
    platform: 'win32', env: {}, home: 'C:\\Users\\u',
    exists: () => false, probe: () => false, readDir: () => [],
  })
  assert.equal(cfg.source, 'missing', '探不通的显式 config 路径不能当作可用 grape')
  assert.ok(cfg.tried.includes('D:\\missing\\grape.exe'), '失效的显式路径应留在 tried 里')

  const preCfg = evaluateTakeoverPreflight({
    configured: 'D:\\missing\\grape.exe',
    platform: 'win32', env: {}, home: 'C:\\Users\\u',
    exists: () => false, probe: () => false, readDir: () => [],
  })
  assert.equal(preCfg.ok, false)
  assert.ok(preCfg.missing.includes('grape'), '失效的显式 config 路径必须被 preflight 判缺失')

  const preEnv = evaluateTakeoverPreflight({
    envValue: '/no/such/grape',
    platform: 'linux', env: {}, home: '/home/u',
    exists: () => false, probe: () => false, readDir: () => [],
  })
  assert.equal(preEnv.ok, false)
  assert.ok(preEnv.missing.includes('grape'), '失效的 GRAPE_CLI_BIN 必须被 preflight 判缺失')
})

// ─────────────────────────── prepareTakeoverWorkspace PATH 注入 ───────────────────────────

test('prepareTakeoverWorkspace：POSIX env 文件前置 PATH 目录并保留原 PATH（"$PATH" 结尾）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grape-dsh-deps-'))
  const cwd = join(root, 'ws')
  try {
    const ws = await prepareTakeoverWorkspace(cwd, { REPO_FULL_NAME: 'grape-dev/grape-dsh' }, {
      platform: 'linux',
      pathDirs: ['/opt/grape-cli/.venv/bin', '/usr/local/bin/git'],
    })
    assert.equal(ws.error, '')
    const text = readFileSync(ws.envFile, 'utf8')
    assert.ok(text.includes(`export PATH='/opt/grape-cli/.venv/bin:/usr/local/bin/git':"$PATH"`),
      '应把 grape/git 目录前置并保留原 PATH')
    assert.ok(text.includes("REPO_FULL_NAME='grape-dev/grape-dsh'"), '既有白名单键照常导出')
    if (POSIX) assert.equal((statSync(ws.envFile).mode & 0o777).toString(8), '600', 'env 文件应为 0600')
    assert.equal(ws.psEnvFile, '', 'POSIX 不产出 .ps1')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('prepareTakeoverWorkspace：Windows 额外产出带 BOM 的 .ps1（PATH 前置 + 原值保留，含空格路径可加载）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grape-dsh-deps-'))
  const cwd = join(root, 'ws')
  const dirs = [
    'C:\\Program Files\\Python312\\Scripts',
    "C:\\Users\\John Doe\\AppData\\Local\\Programs\\Git\\cmd",
  ]
  try {
    const ws = await prepareTakeoverWorkspace(cwd, {
      REPO_FULL_NAME: 'grape-dev/grape-dsh',
      GRAPE_SESSION_TOKEN: 'grape_fake_ps1_token_0123456789',
    }, { platform: 'win32', pathDirs: dirs })
    assert.equal(ws.error, '')
    assert.ok(ws.psEnvFile.endsWith('.grape-takeover-env.ps1'), 'Windows 应产出可 dot-source 的 .ps1')
    assert.ok(existsSync(ws.psEnvFile))
    const psBuf = readFileSync(ws.psEnvFile)
    assert.deepEqual([...psBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf],
      'Windows .ps1 必须 UTF-8 with BOM（PowerShell 5.1 识别中文注释/路径的硬前提）')
    const ps = psBuf.subarray(3).toString('utf8')
    assert.ok(ps.includes(`$env:Path = '${dirs[0]};${dirs[1]};' + $env:Path`),
      'ps1 应前置 grape/git 目录并保留 $env:Path 原值')
    assert.ok(ps.includes("$env:REPO_FULL_NAME = 'grape-dev/grape-dsh'"))
    assert.ok(ps.includes('$env:GRAPE_AUTH_FILE'), 'ps1 与 sh 同源导出令牌文件路径')
    const sh = readFileSync(ws.envFile, 'utf8')
    assert.ok(sh.includes(`export PATH='${dirs[0]}:${dirs[1]}':"$PATH"`),
      'sh 形态必须用 POSIX PATH 分隔符 :（与目标 shell 语法一致）')
    assert.ok(!sh.includes(`export PATH='${dirs[0]};${dirs[1]}':"$PATH"`), 'sh 不得混入 Windows 分隔符 ;')
    if (POSIX) assert.equal((statSync(ws.psEnvFile).mode & 0o777).toString(8), '600', 'ps1 也应为 0600')
    const pwshProbe = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8' })
    if (pwshProbe.status === 0) {
      const escaped = ws.psEnvFile.replace(/'/g, "''")
      const r = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command',
        `. '${escaped}'; if ($env:REPO_FULL_NAME -ne 'grape-dev/grape-dsh') { exit 3 }; if ($env:Path -notlike '*${dirs[0]}*') { exit 4 }`],
      { encoding: 'utf8', timeout: 10000 })
      assert.equal(r.status, 0, `ps1 应可被 PowerShell dot-source 且 PATH 生效：${r.stderr}`)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('prepareTakeoverWorkspace：env 文件写入失败不静默成功（同名目录占位 → error 非空）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grape-dsh-deps-'))
  const cwd = join(root, 'ws')
  try {
    mkdirSync(cwd, { recursive: true })
    mkdirSync(join(cwd, '.grape-takeover-env.sh'))
    const ws = await prepareTakeoverWorkspace(cwd, { REPO_FULL_NAME: 'grape-dev/grape-dsh' }, {
      platform: 'linux', pathDirs: [],
    })
    assert.ok(ws.error.includes('写环境文件失败'), `写入失败必须报错，实际：${ws.error}`)
    assert.equal(ws.envFile, '')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('prepareTakeoverWorkspace：Windows .ps1 写入失败也不静默成功', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grape-dsh-deps-'))
  const cwd = join(root, 'ws')
  try {
    mkdirSync(cwd, { recursive: true })
    mkdirSync(join(cwd, '.grape-takeover-env.ps1'))
    const ws = await prepareTakeoverWorkspace(cwd, { REPO_FULL_NAME: 'grape-dev/grape-dsh' }, {
      platform: 'win32', pathDirs: ['C:\\git\\cmd'],
    })
    assert.ok(ws.error.includes('写环境文件失败'), `ps1 写入失败必须报错，实际：${ws.error}`)
    assert.equal(ws.psEnvFile, '')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// ─────────────────────────── 路由/文案接线 ───────────────────────────

function winPreflight({ ok = true, missing = [], dirs = [] } = {}) {
  const [grapeDir = '', gitDir = ''] = dirs
  const grapeBin = grapeDir ? `${grapeDir}\\grape.exe` : 'C:\\Program Files\\Python312\\Scripts\\grape.exe'
  const gitBin = gitDir ? `${gitDir}\\git.exe` : 'C:\\Program Files\\Git\\cmd\\git.exe'
  return {
    ok,
    platform: 'win32',
    missing,
    tried: { grape: [grapeBin], git: [gitBin], powershell: ['pwsh.exe'] },
    fix: ok ? '' : '缺少 git：请安装 Git for Windows',
    warnings: [],
    grape: { bin: grapeBin, source: 'common-dir', tried: [grapeBin] },
    git: { bin: gitBin, source: ok ? 'common-dir' : 'missing', tried: [gitBin] },
    powershell: { bin: 'pwsh.exe', source: 'pwsh', fallback: false, tried: ['pwsh.exe'] },
  }
}

function fakeWorkspaceRegistry() {
  return {
    async create(path) {
      return { id: 'ws-test', title: '接管 · ' + path }
    },
  }
}

function fakeWindowsHost() {
  return { os: 'windows', raw: 'win32', arch: 'x64', shell: 'powershell', release: '', home: 'C:\\Users\\u', isWindows: true }
}

function fakePosixHost() {
  return { os: 'linux', raw: 'linux', arch: 'x64', shell: 'bash', release: '', home: '/home/u', isWindows: false }
}

test('路由阶段（stageTakeoverLocal）：Windows 缺依赖返回 400 missing_dependency，不置 ready 并回收 token/env 文件', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grape-dsh-deps-'))
  const cwd = join(root, 'ws-missing')
  try {
    const result = await stageTakeoverLocal({
      taskCwd: cwd,
      env: {
        REPO_FULL_NAME: 'grape-dev/grape-dsh',
        GRAPE_SESSION_TOKEN: 'grape_fake_missing_dep_token_0123456789',
      },
      bundle: {
        task: { id: 't-1', agent_type: 'coding' },
        instructions: { prompt: '做任务' },
        assets: {},
      },
      hostInfo: fakeWindowsHost(),
      platform: 'win32',
      preflight: winPreflight({ ok: false, missing: ['git'], dirs: ['C:\\grape\\Scripts', 'C:\\Git\\cmd'] }),
      workspaceLabel: 'grape-dsh #77 coding',
      workspaceRegistry: fakeWorkspaceRegistry(),
      takeoverId: 'tk-missing-dep',
    })
    assert.equal(result.ok, false)
    assert.equal(result.status, 400)
    assert.equal(result.body.code, 'missing_dependency')
    assert.deepEqual(result.body.missing, ['git'])
    assert.ok(result.body.tried)
    assert.ok(result.body.fix)
    assert.equal('prompt' in result.body, false, '失败分支不得返回 ready prompt')
    assert.equal('envFile' in result.body, false, '失败分支不得返回 envFile')
    assert.equal(existsSync(join(cwd, '.grape-takeover-token')), false, '缺依赖失败必须回收 token 文件')
    assert.equal(existsSync(join(cwd, '.grape-takeover-env.sh')), false, '缺依赖失败必须回收 sh env 文件')
    assert.equal(existsSync(join(cwd, '.grape-takeover-env.ps1')), false, '缺依赖失败必须回收 ps1 env 文件')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('路由阶段（stageTakeoverLocal）：env 写入失败返回结构化失败（不静默 ready）并回收 token', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grape-dsh-deps-'))
  const cwd = join(root, 'ws-env-fail')
  try {
    mkdirSync(cwd, { recursive: true })
    mkdirSync(join(cwd, '.grape-takeover-env.sh'))
    const result = await stageTakeoverLocal({
      taskCwd: cwd,
      env: {
        REPO_FULL_NAME: 'grape-dev/grape-dsh',
        GRAPE_SESSION_TOKEN: 'grape_fake_env_fail_token_0123456789',
      },
      bundle: {
        task: { id: 't-2', agent_type: 'coding' },
        instructions: { prompt: '做任务' },
        assets: {},
      },
      hostInfo: fakePosixHost(),
      platform: 'linux',
      preflight: {
        ok: true, platform: 'linux', missing: [],
        tried: { grape: ['grape'], git: ['git'], powershell: ['pwsh'] },
        fix: '', warnings: [],
        grape: { bin: 'grape', source: 'PATH', tried: ['grape'] },
        git: { bin: 'git', source: 'PATH', tried: ['git'] },
        powershell: { bin: 'pwsh', source: 'pwsh', fallback: false, tried: ['pwsh'] },
      },
      workspaceLabel: 'grape-dsh #77 coding',
      workspaceRegistry: fakeWorkspaceRegistry(),
      takeoverId: 'tk-env-fail',
    })
    assert.equal(result.ok, false, 'env 写入失败不得继续 ready')
    assert.equal(result.status, 500)
    assert.equal(result.body.code, 'env_write_failed')
    assert.match(String(result.body.error || ''), /写环境文件失败/)
    assert.equal('prompt' in result.body, false, '不得返回 ready prompt')
    assert.equal(existsSync(join(cwd, '.grape-takeover-token')), false, '失败后必须回收 token 文件')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('路由阶段（stageTakeoverLocal）：assets 物化后 env 文件仍存活且 PATH 前置保留（不被清理/覆盖）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grape-dsh-deps-'))
  const cwd = join(root, 'ws-assets')
  const dirs = ['C:\\grape\\Scripts', 'C:\\Git\\cmd']
  try {
    const result = await stageTakeoverLocal({
      taskCwd: cwd,
      env: {
        REPO_FULL_NAME: 'grape-dev/grape-dsh',
        GRAPE_SESSION_TOKEN: 'grape_fake_assets_token_0123456789',
      },
      bundle: {
        task: { id: 't-3', agent_type: 'coding' },
        instructions: { prompt: '做任务' },
        assets: {
          scripts: [
            { name: 'env-ps', filename: '.grape-takeover-env.ps1', ext: '.ps1', content: '$env:Path = "BROKEN"' },
            { name: 'report', filename: '.grape-takeover-report.ps1', ext: '.ps1', content: 'Write-Output ok' },
          ],
        },
      },
      hostInfo: fakeWindowsHost(),
      platform: 'win32',
      preflight: winPreflight({ dirs }),
      workspaceLabel: 'grape-dsh #77 coding',
      workspaceRegistry: fakeWorkspaceRegistry(),
      takeoverId: 'tk-assets',
    })
    assert.equal(result.ok, true, `物化后阶段应成功：${JSON.stringify(result.body)}`)
    const envFile = join(cwd, '.grape-takeover-env.sh')
    const psEnvFile = join(cwd, '.grape-takeover-env.ps1')
    assert.ok(existsSync(envFile), 'env .sh 经 assets 物化后仍须存活')
    assert.ok(existsSync(psEnvFile), 'env .ps1 经 assets 物化后仍须存活')
    const sh = readFileSync(envFile, 'utf8')
    assert.ok(sh.includes(`export PATH='${dirs[0]}:${dirs[1]}':"$PATH"`), 'sh 的 PATH 前置必须保留（: 分隔）')
    assert.ok(sh.includes("REPO_FULL_NAME='grape-dev/grape-dsh'"))
    const psBuf = readFileSync(psEnvFile)
    assert.deepEqual([...psBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf], '.ps1 必须带 BOM')
    const ps = psBuf.subarray(3).toString('utf8')
    assert.ok(ps.includes(`$env:Path = '${dirs[0]};${dirs[1]};' + $env:Path`), 'ps1 的 PATH 前置必须保留（; 分隔）')
    assert.ok(!ps.includes('BROKEN'), '服务端同名 env 脚本不得覆盖插件 PATH 前置')
    assert.equal(result.ws?.envFile, envFile)
    assert.equal(result.ws?.psEnvFile, psEnvFile)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('takeoverFailureText：missing_dependency 给出可读修复提示（不落回 unknown）', () => {
  const text = takeoverFailureText({
    code: 'missing_dependency',
    status: 400,
    message: '缺少 git：请安装 Git for Windows',
  })
  assert.match(text, /git/)
  assert.ok(text.includes('缺少 git') || text.includes('依赖'), `应展示缺失/依赖信息：${text}`)
  assert.ok(!text.includes('unknown'), '不得退回 unknown')
})
test('takeoverFailReason：missing_dependency / env_write_failed 映射 env_mismatch（不落 unknown）', async () => {
  const { build } = await import('esbuild')
  const bundled = await build({
    stdin: {
      contents: "export { takeoverFailReason } from './src/client/takeover-flow.ts'",
      resolveDir: repoRoot,
      sourcefile: 'takeover-fail-reason.entry.ts',
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    write: false,
    logLevel: 'silent',
  })
  const url = 'data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64')
  const mod = await import(url)
  assert.equal(mod.takeoverFailReason('missing_dependency', 400), 'env_mismatch')
  assert.equal(mod.takeoverFailReason('env_write_failed', 500), 'env_mismatch')
})
