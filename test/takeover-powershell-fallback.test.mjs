/**
 * Issue #76 Windows 接管 PowerShell 探测 / .cmd 兼容入口 / prompt 归一 契约测试。
 *
 * 背景：本机仅有 Windows PowerShell 5.1（无 PowerShell 7）时，接管 prompt 里写死的
 * `pwsh -ExecutionPolicy Bypass -File ...` 执行失败，心跳脚本跑不起来 → 租约过期被回收重派。
 * 这里用纯函数夹具覆盖探测优先级 / 回退 / 皆缺 / wrapper 生成与清理 / prompt 归一。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import {
  normalizeWindowsPrompt,
  resolvePowerShell,
  scriptInvocation,
  windowsPowerShellNotice,
} from '../lib/host-os.js'
import { buildCmdWrapper, writeTakeoverScripts } from '../lib/script-writer.js'

const WIN_HOST = { isWindows: true, os: 'windows', shell: 'powershell', raw: 'win32' }
const POSIX_HOST = { isWindows: false, os: 'linux', shell: 'bash', raw: 'linux' }

/** 用固定路径集合模拟 Windows 文件系统（大小写不敏感）。 */
function fakeExists(paths) {
  const set = new Set(paths.map((p) => path.win32.normalize(p).toLowerCase()))
  return (p) => set.has(path.win32.normalize(p).toLowerCase())
}

const PS7 = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
const PS51 = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const PS7_DIR = 'C:\\Program Files\\PowerShell\\7'
const PS51_DIR = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0'

// ──────────────────────────── 探测优先级 / 回退 ────────────────────────────

test('resolvePowerShell：pwsh 与 powershell.exe 同在时优先 pwsh', () => {
  const probe = resolvePowerShell(
    { PATH: `${PS51_DIR};${PS7_DIR}`, PATHEXT: '.COM;.EXE;.BAT;.CMD' },
    fakeExists([PS7, PS51]),
  )
  assert.equal(probe.ok, true)
  assert.equal(probe.flavor, 'pwsh')
  assert.equal(probe.command, 'pwsh')
  assert.equal(probe.path, PS7)
})

test('resolvePowerShell：仅 powershell.exe 时回退 Windows PowerShell 5.1', () => {
  const probe = resolvePowerShell(
    { PATH: `${PS51_DIR};C:\\Windows\\System32`, PATHEXT: '.COM;.EXE;.BAT;.CMD' },
    fakeExists([PS51]),
  )
  assert.equal(probe.ok, true)
  assert.equal(probe.flavor, 'powershell')
  assert.equal(probe.command, 'powershell.exe')
  assert.equal(probe.path, PS51)
})

test('resolvePowerShell：两者皆无 → 明确可操作报错（提示安装 5.1 或把 pwsh 加入 PATH）', () => {
  const probe = resolvePowerShell(
    { PATH: `${PS51_DIR};${PS7_DIR}`, PATHEXT: '.EXE' },
    fakeExists([]),
  )
  assert.equal(probe.ok, false)
  assert.equal(probe.flavor, '')
  assert.equal(probe.command, '')
  assert.match(probe.hint, /Windows PowerShell 5\.1/)
  assert.match(probe.hint, /pwsh/)
  assert.match(probe.hint, /PATH/)
})

test('resolvePowerShell：PATH 为空 / 缺失时不抛错，直接给出不可用结论', () => {
  for (const env of [{}, { PATH: '' }, { Path: '  ' }]) {
    const probe = resolvePowerShell(env, fakeExists([PS7, PS51]))
    assert.equal(probe.ok, false)
    assert.equal(probe.reason, 'no-powershell')
    assert.match(probe.hint, /PATH/)
  }
})

test('resolvePowerShell：PATHEXT 缺失时按默认 .EXE/.CMD 仍能探到 pwsh.exe', () => {
  const probe = resolvePowerShell({ PATH: PS7_DIR }, fakeExists([PS7]))
  assert.equal(probe.ok, true)
  assert.equal(probe.flavor, 'pwsh')
  assert.equal(probe.path, PS7)
})

test('resolvePowerShell：PATH 含空格目录不被拆碎（引号/空格保留）', () => {
  const probe = resolvePowerShell(
    { PATH: `${PS51_DIR};${PS7_DIR}`, PATHEXT: '.EXE' },
    fakeExists([PS7]),
  )
  assert.equal(probe.ok, true)
  assert.equal(probe.path, PS7)
  assert.ok(probe.path.includes('Program Files'))
})

test('resolvePowerShell：PATH 条目带引号也能命中（Windows 常见写法）', () => {
  const probe = resolvePowerShell(
    { PATH: `"${PS7_DIR}";C:\\Windows\\System32`, PATHEXT: '.EXE' },
    fakeExists([PS7]),
  )
  assert.equal(probe.ok, true)
  assert.equal(probe.path, PS7)
})

test('resolvePowerShell：PowerShell 7 目录但在 POSIX 上（无 .exe 命中）不误判', () => {
  const probe = resolvePowerShell(
    { PATH: `${PS51_DIR};${PS7_DIR}`, PATHEXT: '.EXE' },
    fakeExists([PS7.replace('.exe', '.sh')]),
  )
  assert.equal(probe.ok, false)
})

// ──────────────────────────── scriptInvocation ────────────────────────────

test('scriptInvocation：pwsh 可用 → 仍用 pwsh 调用脚本（带引号参数）', () => {
  const probe = { ok: true, flavor: 'pwsh', command: 'pwsh', path: PS7, reason: '', hint: '' }
  const call = scriptInvocation(WIN_HOST, '.grape-takeover-report.ps1', ['--status', 'done'], { probe })
  assert.equal(call, "pwsh -ExecutionPolicy Bypass -File .\\.grape-takeover-report.ps1 '--status' 'done'")
})

test('scriptInvocation：仅 5.1 → 用 powershell.exe 调用脚本', () => {
  const probe = { ok: true, flavor: 'powershell', command: 'powershell.exe', path: PS51, reason: '', hint: '' }
  const call = scriptInvocation(WIN_HOST, '.grape-takeover-request-finish.ps1', [], { probe })
  assert.equal(call, 'powershell.exe -ExecutionPolicy Bypass -File .\\.grape-takeover-request-finish.ps1')
})

test('scriptInvocation：两者皆无 → 指向同名 .cmd 兼容入口（由 wrapper 首错报可操作原因）', () => {
  const probe = { ok: false, flavor: '', command: '', path: '', reason: 'no-powershell', hint: 'hint' }
  const call = scriptInvocation(WIN_HOST, '.grape-takeover-report.ps1', [], { probe })
  assert.equal(call, '.\\.grape-takeover-report.cmd')
})

test('scriptInvocation：不传 probe 时按本机探测结果决定（Linux CI 无 pwsh 也不硬编码 pwsh）', () => {
  const call = scriptInvocation(WIN_HOST, '.grape-takeover-report.ps1', [], {
    env: { PATH: PS51_DIR, PATHEXT: '.EXE' },
    exists: fakeExists([PS51]),
  })
  assert.equal(call, 'powershell.exe -ExecutionPolicy Bypass -File .\\.grape-takeover-report.ps1')
})

test('scriptInvocation：POSIX 维持 sh 口径', () => {
  assert.equal(scriptInvocation(POSIX_HOST, '.grape-takeover-report.sh'), 'sh ./.grape-takeover-report.sh')
})

// ──────────────────────────── .cmd wrapper ────────────────────────────

test('buildCmdWrapper：优先 pwsh、回退 powershell.exe、皆无报错并非零退出', () => {
  const content = buildCmdWrapper('.grape-takeover-report.ps1')
  assert.match(content, /@echo off/)
  assert.match(content, /pwsh/)
  assert.match(content, /powershell\.exe/)
  assert.match(content, /-ExecutionPolicy Bypass/)
  assert.match(content, /%\*/)
  assert.match(content, /exit \/b 1/)
  assert.match(content, /Windows PowerShell 5\.1/)
  assert.match(content, /PATH/)
  // pwsh 分支必须排在 powershell 分支之前
  assert.ok(content.indexOf('pwsh') < content.indexOf('powershell.exe'))
})

test('writeTakeoverScripts：Windows 仅为可执行 .ps1 生成 .cmd 兼容入口（env 脚本只 source，不生成）', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-ps-win-'))
  try {
    const scripts = [
      { name: 'env', filename: '.grape-takeover-env.ps1', ext: 'ps1', content: '$env:GRAPE_X = 1' },
      { name: 'report', filename: '.grape-takeover-report.ps1', ext: 'ps1', content: 'Write-Output ok' },
      { name: 'request-finish', filename: '.grape-takeover-request-finish.ps1', ext: 'ps1', content: 'Write-Output done' },
    ]
    const out = writeTakeoverScripts(cwd, scripts, WIN_HOST)
    assert.equal(out.filter((w) => w.ok).length, 5, '3 个 .ps1 + 2 个可执行 .cmd')
    assert.equal(fs.existsSync(path.join(cwd, '.grape-takeover-env.ps1')), true, 'env.ps1 仍应落盘')
    assert.equal(fs.existsSync(path.join(cwd, '.grape-takeover-env.cmd')), false, 'env 脚本只被 source，不得生成 .cmd 入口')
    for (const base of ['.grape-takeover-report', '.grape-takeover-request-finish']) {
      assert.ok(fs.existsSync(path.join(cwd, `${base}.ps1`)), `${base}.ps1 应落盘`)
      const cmd = path.join(cwd, `${base}.cmd`)
      assert.ok(fs.existsSync(cmd), `${base}.cmd 应生成`)
      const text = fs.readFileSync(cmd, 'utf8')
      assert.match(text, /@echo off/)
      assert.match(text, /powershell\.exe/)
      assert.ok(text.includes(`${base}.ps1`))
    }
  }
  finally {
    fs.rmSync(cwd, { recursive: true, force: true })
  }
})

test('writeTakeoverScripts：POSIX 不生成 .cmd，且清理上一轮 Windows 残留', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-ps-posix-'))
  try {
    fs.writeFileSync(path.join(cwd, '.grape-takeover-report.cmd'), '@echo off\n')
    fs.writeFileSync(path.join(cwd, '.grape-takeover-request-finish.cmd'), '@echo off\n')
    fs.writeFileSync(path.join(cwd, '.grape-takeover-report.ps1'), 'Write-Output old')
    const out = writeTakeoverScripts(cwd, [
      { name: 'report', filename: '.grape-takeover-report.sh', ext: 'sh', content: 'echo ok', mode: '0600' },
    ], POSIX_HOST)
    assert.ok(out.every((w) => w.ok))
    assert.ok(fs.existsSync(path.join(cwd, '.grape-takeover-report.sh')))
    assert.equal(fs.existsSync(path.join(cwd, '.grape-takeover-report.cmd')), false, 'POSIX 必须清理 .cmd 残留')
    assert.equal(fs.existsSync(path.join(cwd, '.grape-takeover-request-finish.cmd')), false)
    assert.equal(fs.existsSync(path.join(cwd, '.grape-takeover-report.ps1')), false, 'POSIX 必须清理 .ps1 残留')
    const leftover = fs.readdirSync(cwd).filter((f) => f.endsWith('.cmd'))
    assert.deepEqual(leftover, [])
  }
  finally {
    fs.rmSync(cwd, { recursive: true, force: true })
  }
})

test('writeTakeoverScripts：Windows 重复接管覆盖旧 wrapper（不残留旧内容）', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-ps-win-re-'))
  try {
    fs.writeFileSync(path.join(cwd, '.grape-takeover-report.cmd'), 'stale')
    writeTakeoverScripts(cwd, [
      { name: 'report', filename: '.grape-takeover-report.ps1', ext: 'ps1', content: 'Write-Output ok' },
    ], WIN_HOST)
    const text = fs.readFileSync(path.join(cwd, '.grape-takeover-report.cmd'), 'utf8')
    assert.notEqual(text, 'stale')
    assert.match(text, /powershell\.exe/)
  }
  finally {
    fs.rmSync(cwd, { recursive: true, force: true })
  }
})

// ──────────────────────────── prompt 归一 ────────────────────────────

const PWSH_PROBE = { ok: true, flavor: 'pwsh', command: 'pwsh', path: PS7, reason: '', hint: '' }
const PS51_PROBE = { ok: true, flavor: 'powershell', command: 'powershell.exe', path: PS51, reason: '', hint: '' }
const NONE_PROBE = {
  ok: false, flavor: '', command: '', path: '', reason: 'no-powershell',
  hint: '未找到 PowerShell：请安装 Windows PowerShell 5.1 或将 pwsh 加入 PATH',
}

const PROMPT = [
  '心跳脚本：',
  'pwsh -ExecutionPolicy Bypass -File .\\.grape-takeover-report.ps1 progress --step build',
  '收尾：',
  'pwsh -NoProfile -ExecutionPolicy Bypass -File ".\\.grape-takeover-request-finish.ps1" --status ok',
].join('\n')

test('normalizeWindowsPrompt：pwsh 可用 → 保持 pwsh 调用不变', () => {
  assert.equal(normalizeWindowsPrompt(PROMPT, PWSH_PROBE), PROMPT)
})

test('normalizeWindowsPrompt：仅 5.1 → 所有 pwsh 调用点归一为 powershell.exe，参数保留', () => {
  const out = normalizeWindowsPrompt(PROMPT, PS51_PROBE)
  assert.ok(!/\bpwsh\b/i.test(out), `不应残留 pwsh：${out}`)
  const count = (out.match(/powershell\.exe/g) || []).length
  assert.equal(count, 2, '两个调用点都要归一')
  assert.ok(out.includes('powershell.exe -ExecutionPolicy Bypass -File .\\.grape-takeover-report.ps1 progress --step build'))
  assert.ok(out.includes('powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\\.grape-takeover-request-finish.ps1" --status ok'))
})

test('normalizeWindowsPrompt：两者皆无 → 归一为同名 .cmd 兼容入口（首错即报）', () => {
  const out = normalizeWindowsPrompt(PROMPT, NONE_PROBE)
  assert.ok(!/\bpwsh\b/i.test(out), `不应残留 pwsh：${out}`)
  assert.ok(out.includes('.\\.grape-takeover-report.cmd progress --step build'))
  assert.ok(out.includes('".\\.grape-takeover-request-finish.cmd" --status ok'))
  assert.ok(!/-ExecutionPolicy/i.test(out), 'wrapper 自己带执行策略参数，prompt 不再重复')
})

test('normalizeWindowsPrompt：引号+含空格路径在两种归一分支都保留引号与完整路径', () => {
  const line = 'pwsh -ExecutionPolicy Bypass -File "C:\\Users\\John Doe\\ws\\.grape-takeover-report.ps1" progress'
  const ps51 = normalizeWindowsPrompt(line, PS51_PROBE)
  assert.equal(
    ps51,
    'powershell.exe -ExecutionPolicy Bypass -File "C:\\Users\\John Doe\\ws\\.grape-takeover-report.ps1" progress',
  )
  const none = normalizeWindowsPrompt(line, NONE_PROBE)
  assert.equal(
    none,
    '"C:\\Users\\John Doe\\ws\\.grape-takeover-report.cmd" progress',
  )
  assert.ok(!/\bpwsh\b/i.test(none), `不应残留 pwsh：${none}`)
})

test('normalizeWindowsPrompt：子目录/绝对路径在无 PowerShell 分支保留目录前缀（不塌缩到根）', () => {
  const sub = 'pwsh -File .\\sub\\.grape-takeover-report.ps1 progress'
  assert.equal(normalizeWindowsPrompt(sub, NONE_PROBE), '.\\sub\\.grape-takeover-report.cmd progress')
  const abs = 'pwsh -ExecutionPolicy Bypass -File "C:\\ws\\.grape-takeover-report.ps1" progress'
  assert.equal(normalizeWindowsPrompt(abs, NONE_PROBE), '"C:\\ws\\.grape-takeover-report.cmd" progress')
})

test('normalizeWindowsPrompt：不误伤含 pwsh 字样的普通说明文本', () => {
  const text = '注意：如果机器没有 pwsh，请安装 Windows PowerShell 5.1。\n跑完用 pwsh 再确认一次。'
  const out = normalizeWindowsPrompt(text, PS51_PROBE)
  assert.equal(out, text)
})

test('windowsPowerShellNotice：回退 5.1 时告知已回退；皆无时给出可操作安装/PATH 指引', () => {
  const fallback = windowsPowerShellNotice(PS51_PROBE)
  assert.match(fallback, /5\.1/)
  assert.match(fallback, /powershell\.exe/)

  const missing = windowsPowerShellNotice(NONE_PROBE)
  assert.match(missing, /Windows PowerShell 5\.1/)
  assert.match(missing, /pwsh/)
  assert.match(missing, /PATH/)

  const pwsh = windowsPowerShellNotice(PWSH_PROBE)
  assert.equal(pwsh, '', 'pwsh 可用时无需缺失/修复提示，也不应拼入其它分支的安装建议')
})

// ──────────────────────────── 接线与文档口径 ────────────────────────────

test('index.ts 接管组装段接线：Windows 上归一 prompt 并把依赖提示写入 warnings/notice', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src', 'index.ts'), 'utf8')
  assert.match(src, /normalizeWindowsPrompt/)
  assert.match(src, /windowsPowerShellNotice/)
  assert.match(src, /resolvePowerShell/)
  // warnings 必须是合并后的数组，不是原样透传 bundle.warnings
  assert.ok(!/warnings:\s*bundle\?\.warnings\s*\|\|\s*\[\]/.test(src), 'warnings 应合并 Windows 依赖提示')
})

test('文档口径：Windows 不再断言必须 pwsh，中英文指南都写明 powershell.exe 5.1 回退', () => {
  for (const file of ['USER-DEPLOYMENT-GUIDE.zh.md', 'USER-DEPLOYMENT-GUIDE.md']) {
    const text = fs.readFileSync(path.join(process.cwd(), file), 'utf8')
    assert.match(text, /powershell\.exe/, `${file} 应写明 powershell.exe 回退`)
    assert.match(text, /Windows PowerShell 5\.1/, `${file} 应写明 Windows PowerShell 5.1`)
    assert.ok(
      !/用\s*`?pwsh -ExecutionPolicy Bypass -File \.\\\\script\.ps1`?\s*运行/.test(text),
      `${file} 不应再断言必须 pwsh`,
    )
  }
  const readme = fs.readFileSync(path.join(process.cwd(), 'README.md'), 'utf8')
  assert.match(readme, /powershell\.exe/, 'README Windows 安装示例应给 powershell.exe 回退')
})