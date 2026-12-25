/**
 * Issue #75：grape-cli 0.3.5 `--json-out` v2 信封消费端契约测试。
 *
 * 背景：0.3.5b2 / 0.3.5 起 `--json-out` 输出 `{data, _pagination?, _command,
 * _schema_version: 2}` 信封；0.3.4 / 0.3.5b1 仍是旧形态（裸对象 / 裸数组 /
 * `{files,_pagination}`）。插件必须在消费端统一解包并保持旧格式兼容，
 * 契约不兼容时显式报错。
 *
 * 测试 seam：`src/cli-output.ts` 的纯函数（公开导出）+ `execGrape` 子进程入口
 * （探针 CLI 脚本注入）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import http from 'node:http'

import {
  CliOutputError,
  assertCliOutputCompat,
  attachPagination,
  checkCliOutputCompat,
  parseCliOutputText,
  parseCliVersion,
  unwrapCliOutput,
} from '../lib/cli-output.js'
import { execGrape } from '../lib/cli-client.js'
import { HostFetchError, hostFetchReposManaged } from '../lib/host-fetch.js'
import { createRepoTools } from '../lib/tools/repos.js'
import { createDashboardTools } from '../lib/tools/dashboard.js'
import { renderRepoTable } from '../lib/render/index.js'

// ── 切片 1：纯逻辑（信封解包 / _error / _pagination / 版本契约）──

test('v2 信封：repos 列表解包后有数据，_pagination 保留', () => {
  const raw = {
    data: [{ full_name: 'grape-dev/grape-dsh', role: 'member' }],
    _pagination: { page: 1, per_page: 100, count: 1, has_more: false },
    _command: 'repos managed',
    _schema_version: 2,
  }
  const out = unwrapCliOutput(raw)
  assert.equal(out.hadEnvelope, true)
  assert.equal(out.schemaVersion, 2)
  assert.equal(out.command, 'repos managed')
  assert.deepEqual(out.value, raw.data)
  assert.deepEqual(out.pagination, raw._pagination)
})

test('v2 信封：dashboard 业务字段与 0.3.4 旧格式逐字段一致', () => {
  const legacy = {
    repo: 'grape-dev/grape-dsh',
    role: 'member',
    dev_scene: 'dev-zrr',
    _scenes: [{ id: 's1', display_name: 'Dev' }],
    agents: [{ agent_type: 'coding', status: 'online' }],
    webhook_state: { ok: true },
    metrics: { total_issues: 75 },
  }
  const v2 = { data: legacy, _command: 'dashboard repo', _schema_version: 2 }
  const out = unwrapCliOutput(v2)
  assert.deepEqual(out.value, legacy)
  // 信封控制字段不得污染业务对象（不出现 _command / _schema_version）
  assert.equal(Object.hasOwn(out.value, '_command'), false)
  assert.equal(Object.hasOwn(out.value, '_schema_version'), false)
  // 旧格式直通结果与 v2 解包结果一致
  assert.deepEqual(unwrapCliOutput(legacy).value, out.value)
})

test('0.3.4 / 0.3.5b1 旧格式：无信封直通（对象、裸数组、{files,_pagination}）', () => {
  const obj = { repos: [{ full_name: 'a/b' }] }
  const arr = [{ full_name: 'a/b' }]
  const files = { _pagination: { page: 1, per_page: 100 }, files: ['x.txt'] }
  for (const raw of [obj, arr, files]) {
    const out = unwrapCliOutput(raw)
    assert.equal(out.hadEnvelope, false)
    assert.deepEqual(out.value, raw)
    assert.equal(out.pagination, undefined)
  }
})

test('_error 信封映射为结构化错误（不静默返回空数据）', () => {
  const raw = {
    _error: {
      code: 3,
      message: 'repository not hosted',
      error_code: 'not_found',
      http_status: 404,
      url: '/api/repos/x',
      suggestion: 'run repos host first',
    },
    _command: 'repos project info',
    _schema_version: 2,
  }
  assert.throws(() => unwrapCliOutput(raw), (err) => {
    assert.ok(err instanceof CliOutputError)
    assert.equal(err.code, 'cli_error')
    assert.equal(err.cliError?.code, 3)
    assert.equal(err.cliError?.message, 'repository not hosted')
    assert.equal(err.cliError?.error_code, 'not_found')
    assert.equal(err.cliError?.http_status, 404)
    assert.equal(err.cliError?.suggestion, 'run repos host first')
    assert.equal(err.command, 'repos project info')
    assert.match(err.message, /repository not hosted|not_found/)
    return true
  })
})

test('不支持的输出契约版本显式报错', () => {
  assert.throws(
    () => unwrapCliOutput({ data: { a: 1 }, _command: 'x', _schema_version: 3 }),
    (err) => {
      assert.ok(err instanceof CliOutputError)
      assert.equal(err.code, 'unsupported_schema')
      assert.match(err.message, /3|不支持|不兼容/)
      return true
    },
  )
})

test('v2 版本标记但缺 data 字段显式报错（不静默空数据）', () => {
  assert.throws(
    () => unwrapCliOutput({ _command: 'repos managed', _schema_version: 2 }),
    (err) => {
      assert.ok(err instanceof CliOutputError)
      assert.equal(err.code, 'missing_data')
      return true
    },
  )
})

test('期望 JSON 的解析失败显式报错；--raw/非 JSON 保持文本返回', () => {
  assert.throws(
    () => parseCliOutputText('not json at all', { expectJson: true }),
    (err) => {
      assert.ok(err instanceof CliOutputError)
      assert.equal(err.code, 'parse_failed')
      assert.match(err.message, /JSON|解析/)
      return true
    },
  )
  assert.equal(parseCliOutputText('plain text', { expectJson: false }).value, 'plain text')
  assert.equal(parseCliOutputText('{"a":1}', { raw: true }).value, '{"a":1}')
  assert.deepEqual(parseCliOutputText('{"legacy":true}', { expectJson: true }).value, { legacy: true })
})

test('_pagination 附加保留：对象附 _pagination，裸数组不破坏形态', () => {
  const p = { page: 2, per_page: 50, count: 1, has_more: true }
  const obj = attachPagination({ issues: [1] }, p)
  assert.deepEqual(obj, { issues: [1], _pagination: p })
  const arr = attachPagination([1], p)
  assert.deepEqual(arr, [1])
  assert.equal(Object.keys(arr).includes('_pagination'), false, '_pagination 保持可访问但不进入数组 JSON 形态')
  assert.deepEqual(arr._pagination, p)
})

test('issues list v2 单数组域信封归一为旧形状（issues/total/page/per_page/has_more 可见）', () => {
  const issues = [{ number: 1, title: 'a' }]
  const legacy = { issues, total: 2, page: 1, per_page: 1, has_more: true }
  const v2 = {
    data: issues,
    _pagination: { page: 1, per_page: 1, count: 1, has_more: true, total: 2 },
    _command: 'issues list',
    _schema_version: 2,
  }
  const out = unwrapCliOutput(v2)
  assert.equal(out.hadEnvelope, true)
  assert.deepEqual(out.value, legacy)
  assert.equal(out.pagination, undefined, '归一为旧形状后不再额外挂 _pagination')
})

test('issues list v2 搜索响应 total 缺失 → 旧形状 total=null 保留三态口径', () => {
  const v2 = {
    data: [{ number: 4341, title: 'x' }],
    _pagination: { page: 1, per_page: 50, count: 1, has_more: false },
    _command: 'issues list',
    _schema_version: 2,
  }
  const out = unwrapCliOutput(v2)
  assert.deepEqual(out.value, {
    issues: [{ number: 4341, title: 'x' }],
    total: null,
    page: 1,
    per_page: 50,
    has_more: false,
  })
})

test('版本校验：0.3.4 不兼容、0.3.5b1 / 0.3.5b2 / 0.3.5 / 0.4.0rc1 兼容，文案带升级命令', () => {
  assert.equal(parseCliVersion('grape 0.3.4\n'), '0.3.4')
  assert.equal(parseCliVersion('grape 0.3.5b1'), '0.3.5b1')
  assert.equal(parseCliVersion('grape 0.3.5b2'), '0.3.5b2')
  assert.equal(parseCliVersion('grape 0.3.5'), '0.3.5')
  for (const v of ['0.3.5b1', '0.3.5b2', '0.3.5', '0.4.0rc1']) {
    assert.equal(checkCliOutputCompat(v).ok, true, `${v} 应兼容`)
  }
  const old = checkCliOutputCompat('0.3.4')
  assert.equal(old.ok, false, '0.3.4 应被最低兼容版本 0.3.5 阻断')
  assert.match(String(old.reason), /0\.3\.5|最低|不兼容/)
  assert.throws(
    () => assertCliOutputCompat('0.3.4'),
    (err) => {
      assert.ok(err instanceof CliOutputError)
      assert.equal(err.code, 'version_incompatible')
      assert.match(err.message, /pip install --upgrade "grape-cli>=0\.3\.5"/, '不兼容文案须带升级命令')
      return true
    },
  )
  assert.equal(checkCliOutputCompat(null).ok, false)
})

// ── 切片 2：execGrape / 工具入口集成（v2 解包、旧格式、--raw、错误、版本）──

function makeFakeCli({ version = 'grape 0.3.5', body = {}, exitCode = 0, captureArgv = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'grape-dsh-cli-contract-'))
  const bin = join(dir, 'fake-grape.mjs')
  const script = `#!/usr/bin/env node
const argv = process.argv.slice(2)
if (argv.includes('--version')) {
  process.stdout.write(${JSON.stringify(version)})
  process.exit(0)
}
if (${captureArgv ? 'true' : 'false'}) {
  process.stdout.write(JSON.stringify({ argv }))
  process.exit(0)
}
const payload = ${JSON.stringify(body)}
process.stdout.write(typeof payload === 'string' ? payload : JSON.stringify(payload))
process.exit(${Number(exitCode) || 0})
`
  writeFileSync(bin, script)
  chmodSync(bin, 0o755)
  return {
    bin,
    config: { bin, baseUrl: 'http://example.test', token: 'grape_test_contract_token', timeout: 10 },
    cleanup() { rmSync(dir, { recursive: true, force: true }) },
  }
}

const fakeSignal = new AbortController().signal

test('execGrape + list_managed_repos：v2 信封解包后 repos 有数据（不再是空列表）', async () => {
  const repos = [{ full_name: 'grape-dev/grape-dsh', role: 'member', status: 'active', webhook_ok: true, branch: 'dev-zrr' }]
  const cli = makeFakeCli({
    body: {
      data: repos,
      _pagination: { page: 1, per_page: 100, count: 1, has_more: false },
      _command: 'repos managed',
      _schema_version: 2,
    },
  })
  try {
    const tool = createRepoTools(cli.config).find((t) => t.name === 'grape_list_managed_repos')
    const result = await tool.execute({}, { signal: fakeSignal })
    assert.deepEqual(result, repos)
    assert.equal((result)._pagination?.count, 1, '数组结果仍可按需读取 _pagination')
    const text = renderRepoTable(result)
    assert.match(text, /grape-dev\/grape-dsh/)
    assert.equal(text.includes('没有找到仓库'), false)
  } finally {
    cli.cleanup()
  }
})

test('execGrape + get_repo_dashboard：v2 业务字段与 0.3.5b1 旧格式逐字段一致', async () => {
  const dashboard = {
    repo: 'grape-dev/grape-dsh',
    role: 'member',
    dev_scene: 'dev-zrr',
    _scenes: [{ id: 's1', display_name: 'Dev' }],
    agents: [{ agent_type: 'coding', status: 'online' }],
    webhook_state: { ok: true },
  }
  const v2 = makeFakeCli({ body: { data: dashboard, _command: 'dashboard repo', _schema_version: 2 } })
  const legacy = makeFakeCli({ body: dashboard, version: 'grape 0.3.5b1' })
  try {
    const toolV2 = createDashboardTools(v2.config).find((t) => t.name === 'grape_get_repo_dashboard')
    const toolOld = createDashboardTools(legacy.config).find((t) => t.name === 'grape_get_repo_dashboard')
    const gotV2 = await toolV2.execute({ owner: 'grape-dev', repo: 'grape-dsh' }, { signal: fakeSignal })
    const gotOld = await toolOld.execute({ owner: 'grape-dev', repo: 'grape-dsh' }, { signal: fakeSignal })
    assert.deepEqual(gotV2, gotOld)
    for (const key of ['repo', 'role', 'dev_scene', '_scenes', 'agents', 'webhook_state']) {
      assert.ok(Object.hasOwn(gotV2, key), `v2 解包后不得丢业务字段 ${key}`)
    }
    assert.equal(Object.hasOwn(gotV2, '_schema_version'), false)
  } finally {
    v2.cleanup()
    legacy.cleanup()
  }
})

test('execGrape 旧格式兼容：0.3.5b1 无信封直通', async () => {
  for (const version of ['grape 0.3.5b1']) {
    const payload = { repos: [{ full_name: 'legacy/repo' }], _pagination: { page: 1 } }
    const cli = makeFakeCli({ version, body: payload })
    try {
      const out = await execGrape(cli.config, ['repos', 'managed', '--json-out'], fakeSignal)
      assert.deepEqual(out, payload, `${version} 旧格式应原样直通`)
    } finally {
      cli.cleanup()
    }
  }
})

test('execGrape --raw 保持文本返回（即使文本形如 JSON）', async () => {
  const cli = makeFakeCli({ body: '{"raw":true}' })
  try {
    const out = await execGrape(cli.config, ['git-repo', 'contents', '--raw'], fakeSignal)
    assert.equal(out, '{"raw":true}')
  } finally {
    cli.cleanup()
  }
})

test('execGrape 期望 JSON 但输出不可解析 → 显式可读错误', async () => {
  const cli = makeFakeCli({ body: 'usage: something went wrong' })
  try {
    await assert.rejects(
      () => execGrape(cli.config, ['repos', 'managed', '--json-out'], fakeSignal),
      (err) => {
        assert.ok(err instanceof CliOutputError)
        assert.equal(err.code, 'parse_failed')
        assert.match(err.message, /JSON|解析/)
        return true
      },
    )
  } finally {
    cli.cleanup()
  }
})

test('execGrape 非零退出但带 _error 信封 → 映射为结构化 CliOutputError', async () => {
  const cli = makeFakeCli({
    exitCode: 1,
    body: {
      _error: { code: 1, message: 'Repository o/r is not hosted', error_code: 'not_found', http_status: 403 },
      _command: 'repos project info',
      _schema_version: 2,
    },
  })
  try {
    await assert.rejects(
      () => execGrape(cli.config, ['repos', 'project', 'info', '--owner', 'o', '--repo', 'r', '--json-out'], fakeSignal),
      (err) => {
        assert.ok(err instanceof CliOutputError)
        assert.equal(err.code, 'cli_error')
        assert.equal(err.cliError?.error_code, 'not_found')
        assert.equal(err.cliError?.http_status, 403)
        assert.match(err.message, /not hosted/)
        return true
      },
    )
  } finally {
    cli.cleanup()
  }
})

test('execGrape 不无条件追加 --legacy-json（0.3.4 不支持），且保持 --json-out', async () => {
  const cli = makeFakeCli({ captureArgv: true })
  try {
    const reposArgv = (await execGrape(cli.config, ['repos', 'managed', '--json-out'], fakeSignal)).argv
    const dashArgv = (await execGrape(cli.config, ['dashboard', 'repo', '--owner', 'o', '--repo', 'r', '--json-out'], fakeSignal)).argv
    for (const argv of [reposArgv, dashArgv]) {
      assert.ok(argv.includes('--json-out'))
      assert.equal(argv.includes('--legacy-json'), false, `argv 不得追加 --legacy-json：${argv.join(' ')}`)
    }
  } finally {
    cli.cleanup()
  }
})

test('execGrape 不兼容 CLI 版本（0.3.4）明确报错并带升级命令', async () => {
  const cli = makeFakeCli({
    version: 'grape 0.3.4',
    body: { data: { repos: [] }, _command: 'repos managed', _schema_version: 2 },
  })
  try {
    await assert.rejects(
      () => execGrape(cli.config, ['repos', 'managed', '--json-out'], fakeSignal),
      (err) => {
        assert.ok(err instanceof CliOutputError)
        assert.equal(err.code, 'version_incompatible')
        assert.match(err.message, /0\.3\.4|0\.3\.5|最低|兼容/)
        assert.match(err.message, /pip install --upgrade "grape-cli>=0\.3\.5"/)
        return true
      },
    )
  } finally {
    cli.cleanup()
  }
})

test('版本探针：瞬时失败不永久缓存 null（下次调用重探并执行真实版本门禁）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'grape-dsh-cli-probe-cache-'))
  const counter = join(dir, 'probe-count')
  const bin = join(dir, 'flaky-grape.mjs')
  const script = `#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
const argv = process.argv.slice(2)
if (argv.includes('--version')) {
  const countFile = ${JSON.stringify(counter)}
  const seen = existsSync(countFile) ? Number(readFileSync(countFile, 'utf8')) : 0
  writeFileSync(countFile, String(seen + 1))
  if (seen === 0) {
    process.stderr.write('transient probe failure')
    process.exit(1)
  }
  process.stdout.write('grape 0.3.3')
  process.exit(0)
}
process.stdout.write(JSON.stringify({ data: { ok: true }, _command: 'repos managed', _schema_version: 2 }))
`
  writeFileSync(bin, script)
  chmodSync(bin, 0o755)
  const config = { bin, baseUrl: 'http://example.test', token: 'grape_test_contract_token', timeout: 10 }
  try {
    const first = await execGrape(config, ['repos', 'managed', '--json-out'], fakeSignal)
    assert.deepEqual(first, { ok: true }, '首探针瞬时失败应 fail-open 放行')
    await assert.rejects(
      () => execGrape(config, ['repos', 'managed', '--json-out'], fakeSignal),
      (err) => {
        assert.ok(err instanceof CliOutputError)
        assert.equal(err.code, 'version_incompatible')
        assert.match(err.message, /0\.3\.3/)
        return true
      },
      '瞬时失败不得永久缓存：第二次应重探到 0.3.3 并硬拒',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('execGrape 不兼容输出契约版本（_schema_version=3）显式报错', async () => {
  const cli = makeFakeCli({ version: 'grape 0.3.5', body: { data: {}, _command: 'x', _schema_version: 3 } })
  try {
    await assert.rejects(
      () => execGrape(cli.config, ['repos', 'managed', '--json-out'], fakeSignal),
      (err) => {
        assert.ok(err instanceof CliOutputError)
        assert.equal(err.code, 'unsupported_schema')
        return true
      },
    )
  } finally {
    cli.cleanup()
  }
})

test('execGrape 对象结果保留 _pagination 辅助字段（v2 列表包装为对象时）', async () => {
  const cli = makeFakeCli({
    version: 'grape 0.3.5',
    body: {
      data: { issues: [{ number: 1 }] },
      _pagination: { page: 2, per_page: 50, count: 1, has_more: true },
      _command: 'issues list',
      _schema_version: 2,
    },
  })
  try {
    const out = await execGrape(cli.config, ['issues', 'list', '--json-out'], fakeSignal)
    assert.deepEqual(out.issues, [{ number: 1 }])
    assert.deepEqual(out._pagination, { page: 2, per_page: 50, count: 1, has_more: true })
  } finally {
    cli.cleanup()
  }
})

test('execGrape issues list 新旧形状等价：0.3.5 v2 单数组域与 0.3.5b1 wrapper 对象逐字段一致', async () => {
  const issues = [{ number: 7, title: 'old shape', status: 'active' }]
  const legacy = { issues, total: 3, page: 1, per_page: 50, has_more: true }
  const v2 = makeFakeCli({
    version: 'grape 0.3.5',
    body: {
      data: issues,
      _pagination: { page: 1, per_page: 50, count: 1, has_more: true, total: 3 },
      _command: 'issues list',
      _schema_version: 2,
    },
  })
  const old = makeFakeCli({ version: 'grape 0.3.5b1', body: legacy })
  try {
    const gotV2 = await execGrape(v2.config, ['issues', 'list', '--owner', 'o', '--repo', 'r', '--json-out'], fakeSignal)
    const gotOld = await execGrape(old.config, ['issues', 'list', '--owner', 'o', '--repo', 'r', '--json-out'], fakeSignal)
    assert.deepEqual(gotV2, gotOld)
    assert.equal(Array.isArray(gotV2), false, 'issues list 结果必须是带 issues 域的对象形状')
    assert.deepEqual(gotV2.issues, issues)
    assert.equal(gotV2.total, 3)
    assert.equal(gotV2.has_more, true)
  } finally {
    v2.cleanup()
    old.cleanup()
  }
})

// ── 切片 3：host-fetch 同构归一化 + CI 兼容矩阵（真实 CLI）──

const HOST_TARGET = { baseUrl: 'https://grape.example.com', token: 'grape_secret_value', timeoutSec: 30 }

function stubJsonFetch(payload) {
  return async () => ({
    ok: true,
    status: 200,
    async json() { return payload },
    async text() { return JSON.stringify(payload) },
  })
}

test('host-fetch 响应归一化：v2 信封解包为 data，_pagination 保留', async () => {
  const payload = {
    data: { repos: [{ full_name: 'grape-dev/grape-dsh' }] },
    _pagination: { page: 1, per_page: 100, count: 1, has_more: false },
    _command: 'repos managed',
    _schema_version: 2,
  }
  const out = await hostFetchReposManaged(HOST_TARGET, { fetchImpl: stubJsonFetch(payload) })
  assert.deepEqual(out.data.repos, [{ full_name: 'grape-dev/grape-dsh' }])
  assert.deepEqual(out.data._pagination, payload._pagination)
  assert.equal(Object.hasOwn(out.data, '_schema_version'), false)
})

test('host-fetch 响应归一化：_error 信封显式按结构错误回退（不静默空数据）', async () => {
  const payload = {
    _error: { code: 1, message: 'denied', error_code: 'forbidden' },
    _command: 'repos managed',
    _schema_version: 2,
  }
  await assert.rejects(
    () => hostFetchReposManaged(HOST_TARGET, { fetchImpl: stubJsonFetch(payload) }),
    (err) => {
      assert.ok(err instanceof HostFetchError)
      assert.equal(err.code, 'schema')
      assert.match(err.message, /denied|forbidden|信封/)
      return true
    },
  )
})

test('CI 兼容矩阵：真实 grape CLI 版本满足输出契约（由矩阵 job 注入环境变量）', {
  skip: !process.env.GRAPE_CLI_COMPAT_VERSION,
}, () => {
  const bin = process.env.GRAPE_CLI_BIN || 'grape'
  const expected = String(process.env.GRAPE_CLI_COMPAT_VERSION || '')
  const r = spawnSync(bin, ['--version'], { encoding: 'utf8' })
  assert.equal(r.status, 0, `grape --version 应 exit 0：${r.stderr}`)
  const version = parseCliVersion(r.stdout)
  assert.equal(version, expected, `矩阵版本应为 ${expected}，实测 ${r.stdout.trim()}`)
  const compat = checkCliOutputCompat(version)
  const [maj, min, patch] = (expected.match(/^(\d+)\.(\d+)\.(\d+)/) || []).slice(1).map(Number)
  const belowFloor = maj === 0 && (min < 3 || (min === 3 && patch < 5))
  if (belowFloor) {
    assert.equal(compat.ok, false, `版本 ${version} 低于 0.3.5 应被阻断`)
    assert.match(String(compat.reason), /0\.3\.5/, `阻断原因应提及最低兼容版本 0.3.5：${compat.reason}`)
    assert.throws(
      () => assertCliOutputCompat(version),
      /pip install --upgrade "grape-cli>=0\.3\.5"/,
      '低于地板的矩阵版本须抛出带升级命令的 version_incompatible',
    )
  } else {
    assert.equal(compat.ok, true, `版本 ${version} 应通过兼容校验：${compat.reason}`)
  }
})

test('CI 兼容矩阵：真实 grape CLI issues list --json-out 产出形状与归一结果断言', {
  skip: !process.env.GRAPE_CLI_COMPAT_VERSION,
}, async () => {
  const bin = process.env.GRAPE_CLI_BIN || 'grape'
  const expected = String(process.env.GRAPE_CLI_COMPAT_VERSION || '')
  const fixture = {
    issues: [{ number: 7, title: 'real-cli', status: 'active' }],
    total: 3,
    page: 1,
    per_page: 1,
    has_more: true,
  }
  const server = http.createServer((req, res) => {
    if ((req.url || '').includes('/api/issues/')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(fixture))
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
  })
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const addr = server.address()
    const port = addr && typeof addr === 'object' ? addr.port : 0
    const r = await new Promise((resolve, reject) => {
      const child = spawn(bin, [
        '--base-url', `http://127.0.0.1:${port}`,
        '--timeout', '20',
        'issues', 'list', '--owner', 'o', '--repo', 'r', '--json-out',
      ], {
        env: {
          ...process.env,
          GRAPE_API_TOKEN: 'grape_fake',
          GRAPE_SESSION_TOKEN: 'tk_fake',
          GRAPE_AUTH_FILE: '',
          NO_COLOR: '1',
        },
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (d) => { stdout += d })
      child.stderr.on('data', (d) => { stderr += d })
      child.on('error', reject)
      child.on('close', (code) => resolve({ status: code, stdout, stderr }))
    })
    assert.equal(r.status, 0, `真实 CLI issues list --json-out 应 exit 0：${r.stderr}`)
    const raw = JSON.parse(r.stdout)
    const v2Versions = new Set(['0.3.5b2', '0.3.5'])
    if (v2Versions.has(expected)) {
      assert.equal(raw._schema_version, 2, `${expected} 应输出 v2 信封`)
      assert.ok(Array.isArray(raw.data), 'v2 单数组域信封 data 应为数组')
      assert.equal(raw._pagination.total, 3)
      assert.equal(raw._pagination.has_more, true)
    } else {
      assert.equal(Object.hasOwn(raw, '_schema_version'), false, `${expected} 应输出旧格式直通`)
      assert.ok(Array.isArray(raw.issues), `${expected} 旧格式应保留 issues wrapper`)
      assert.equal(raw.total, 3)
    }
    const out = parseCliOutputText(r.stdout, { expectJson: true })
    assert.equal(out.hadEnvelope, v2Versions.has(expected))
    assert.deepEqual(out.value, fixture, `${expected} 真实输出经解包后应与旧形状逐字段一致`)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
test('现行文档与安装技能门槛同步为 >=0.3.5（不再残留 0.3.3 / 0.3.4 门槛）', () => {
  const files = [
    'README.md',
    'docs/README.zh.md',
    'USER-DEPLOYMENT-GUIDE.md',
    'USER-DEPLOYMENT-GUIDE.zh.md',
    'AGENT-DEPLOYMENT-GUIDE.md',
    'skills/grape-dsh-install/SKILL.md',
    'skills/grape-dsh-install/references/acceptance-criteria.md',
    'skills/grape-dsh-install/references/verification-method.md',
    'skills/grape-dsh-install/templates/test-vars.json',
    'skills/grape-dsh-install/phase-4-summary.json',
    'skills/grape-dsh-install/scripts/preflight.sh',
    'skills/grape-dsh-install/scripts/preflight.ps1',
  ]
  for (const f of files) {
    const text = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
    assert.match(text, /0\.3\.5/, `${f} 应声明 grape CLI >= 0.3.5`)
    assert.equal(text.includes('0.3.3'), false, `${f} 仍残留 0.3.3 门槛（最低兼容已提升到 0.3.5）`)
    assert.equal(/(?:>=|≥)\s*0\.3\.4|0\.3\.4\s+or newer/.test(text), false, `${f} 仍残留 0.3.4 门槛句`)
  }
  const compat = readFileSync(new URL('../docs/COMPATIBILITY.md', import.meta.url), 'utf8')
  assert.match(compat, /0\.3\.5/, 'docs/COMPATIBILITY.md 应声明 grape CLI >= 0.3.5')
  assert.equal(/(?:>=|≥)\s*0\.3\.4/.test(compat), false, 'docs/COMPATIBILITY.md 仍残留 0.3.4 门槛句')
})
