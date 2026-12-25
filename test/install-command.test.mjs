/**
 * install-command 的 pip 路由补丁契约（回归：2026-12-02 接入失败）。
 *
 * 事故现象：面板「接入本机」下载 install.ps1 → 打 pip 补丁 → 落盘 → PowerShell 报
 * `Unexpected token '^RUNTIME_DEVICE_NAME=' in expression or statement`（L133）、
 * `Missing expression after unary operator '-'`（L145）等一串语法错，exit code 1。
 *
 * 根因：补丁正文里有 `'pip\.exe$'`，而 `String.replace(anchor, 字符串)` 会把其中的
 * `$'` 当作特殊序列「匹配之后的整段文本」展开 —— 插入点后的整份脚本被复制一遍
 * （58KB → 167KB），字符串配对从此失衡。
 *
 * 本文件钉住三件事：
 *   1. 补丁是**字面插入**（不展开 `$'` / `$&` / `` $` ``）；
 *   2. 插入位置正确（锚点：param 块收尾 + `$prevEAP` 赋值）；
 *   3. 锚点不命中时原样返回，不阻塞接入。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { applyPipRoutingPatch } from '../lib/install-command.js'

/** 节选自真实 install.ps1（Invoke-PipQuiet 附近）：含中文注释与 `$'` 结尾的单引号串 */
const FIXTURE = [
  'function Invoke-PipQuiet {',
  '    param(',
  '        [Parameter(Mandatory)][string]$CommandPath,',
  '        [string[]]$Arguments,',
  '        [string[]]$ExtraArguments',
  '    )',
  '    $prevEAP = $ErrorActionPreference',
  '    $ErrorActionPreference = "Continue"',
  '    # 合并位置参数与额外参数（$workerDeps 这类包名数组）',
  '    $allArgs = @()',
  '}',
  '',
  'if (-not $Device) {',
  '    # 已有安装记录过设备名就沿用。',
  '    $existingDevice = (Select-String -Path $existingEnvFile -Pattern \'^RUNTIME_DEVICE_NAME=(.+)$\' | Select-Object -First 1)',
  '    $Device = "worker-" + ($rawHost.ToLower() -replace \'[^a-z0-9]\',\',\' -replace \'^-|-$\',\'\')',
  '}',
  '',
].join('\n')

const ANCHOR = '    )\n    $prevEAP = $ErrorActionPreference'

test('patch：命中锚点 → applied=true，且补丁正文按字面插入（不展开 $\'）', () => {
  const r = applyPipRoutingPatch(FIXTURE)
  assert.equal(r.applied, true)

  // 补丁块完整在位
  assert.ok(r.text.includes('    if ($CommandPath -match \'pip\\.exe$\') {'))
  assert.ok(r.text.includes('        $CommandPath = $CommandPath -replace \'pip\\.exe$\', \'python.exe\''))
  assert.ok(r.text.includes('        $Arguments = @(\'-m\',\'pip\') + $Arguments'))

  // 长度增量 = 补丁块长度（若 `$'` 被展开，会多出一整份原文，长度暴涨）
  const inserted = r.text.length - FIXTURE.length
  const patchOnly = r.text.indexOf('    # [grape-dsh patch]') >= 0
    ? r.text.slice(r.text.indexOf('    # [grape-dsh patch]'), r.text.indexOf('    $prevEAP = $ErrorActionPreference'))
    : ''
  assert.ok(patchOnly.length > 0)
  assert.ok(
    inserted < 600,
    `补丁只该插入几百字节；实际 +${inserted} 字节（>600 说明 $\' 被当成「匹配之后的整段」展开了）`,
  )

  // 锚点后的原文必须原样保留；补丁必须插在 `    )` 之后、`$prevEAP` 之前
  assert.equal(r.text.split('$prevEAP = $ErrorActionPreference').length, FIXTURE.split('$prevEAP = $ErrorActionPreference').length)
  assert.ok(r.text.includes('Pattern \'^RUNTIME_DEVICE_NAME=(.+)$\''))
  assert.ok(r.text.includes('\'^-|-$\''))
  const anchorAt = FIXTURE.indexOf(ANCHOR)
  const markerAt = r.text.indexOf('    # [grape-dsh patch]')
  assert.equal(markerAt, anchorAt + '    )\n'.length, '补丁应紧跟在 param 收尾行之后')
})

test('patch：CRLF 脚本同样命中，且补丁用 CRLF 拼接', () => {
  const crlf = FIXTURE.replace(/\n/g, '\r\n')
  const r = applyPipRoutingPatch(crlf)
  assert.equal(r.applied, true)
  assert.ok(r.text.includes('\r\n    # [grape-dsh patch]'))
  assert.equal(r.text.length - crlf.length < 600, true)
})

test('patch：锚点不命中 → 原样返回，不阻塞接入', () => {
  const stripped = FIXTURE.replace('    $prevEAP = $ErrorActionPreference', '    $other = 1')
  const r = applyPipRoutingPatch(stripped)
  assert.equal(r.applied, false)
  assert.equal(r.text, stripped)
})

test('patch：空串 / 无关内容不炸', () => {
  for (const input of ['', 'echo hi', '    )\n', '$prevEAP = $ErrorActionPreference']) {
    const r = applyPipRoutingPatch(input)
    assert.equal(r.applied, false)
    assert.equal(r.text, input)
  }
})