/**
 * Issue #86 B 基线：宿主 API 请求通道头 x-grape-app + 应用版本头。
 *
 * 覆盖直连面：host-fetch / chat-api / worker-onboard / grapeApiCall（index）
 * 以及 CLI spawn env 注入（GRAPE_APP_ID / GRAPE_APP_VERSION）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { appHeaders, cliAppEnv, readPluginVersion, HEADER_APP_ID, HEADER_APP_VERSION } from '../lib/app-headers.js'
import { hostFetchReposManaged } from '../lib/host-fetch.js'
import { ensureIssueConversation } from '../lib/chat-api.js'
import { listCredentials } from '../lib/worker-onboard.js'
import { execGrape } from '../lib/cli-client.js'
import { handleTrack } from '../lib/track-host.js'
import { disposeAuthFiles } from '../lib/auth-file.js'
import { runWorkerOnboardInstall } from '../lib/install-command.js'
import { runLocal } from '../lib/local-runtime.js'

const here = dirname(fileURLToPath(import.meta.url))
const pkgVersion = JSON.parse(readFileSync(resolve(here, '..', 'package.json'), 'utf8')).version

function captureFetch(body = {}, status = 200) {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url: String(url), init, headers: init?.headers ?? {} })
    return {
      ok: status >= 200 && status < 300,
      status,
      async json() { return body },
      async text() { return JSON.stringify(body) },
    }
  }
  impl.calls = calls
  return impl
}

test('appHeaders / cliAppEnv：版本取自 package.json，头名与 env 键稳定', () => {
  assert.equal(readPluginVersion(), pkgVersion)
  assert.equal(HEADER_APP_ID, 'x-grape-app')
  assert.equal(HEADER_APP_VERSION, 'x-grape-app-version')
  const headers = appHeaders()
  assert.equal(headers['x-grape-app'], 'grape-dsh')
  assert.equal(headers['x-grape-app-version'], pkgVersion)
  assert.equal(cliAppEnv().GRAPE_APP_ID, 'grape-dsh')
  assert.equal(cliAppEnv().GRAPE_APP_VERSION, pkgVersion)

  assert.deepEqual(appHeaders('9.9.9'), {
    'x-grape-app': 'grape-dsh',
    'x-grape-app-version': '9.9.9',
    'x-grape-version': '9.9.9',
  })
})

test('host-fetch 直连请求带 x-grape-app + 版本头', async () => {
  const fetchImpl = captureFetch({ repos: [] })
  await hostFetchReposManaged({ baseUrl: 'https://grape.example.com', token: 'grape_test_token' }, { fetchImpl })
  const headers = fetchImpl.calls[0].headers
  assert.equal(headers['x-grape-app'], 'grape-dsh')
  assert.equal(headers['x-grape-app-version'], pkgVersion)
  assert.equal(headers.authorization, 'Bearer grape_test_token')
})

test('chat-api 直连请求带 x-grape-app + 版本头', async () => {
  const fetchImpl = captureFetch({ conversation_id: 'conv-1' })
  await ensureIssueConversation(
    { baseUrl: 'https://grape.example.com', token: 'grape_test_token' },
    'gitcode:o/r',
    '1',
    { fetchImpl },
  )
  const headers = fetchImpl.calls[0].headers
  assert.equal(headers['x-grape-app'], 'grape-dsh')
  assert.equal(headers['x-grape-app-version'], pkgVersion)
})

test('worker-onboard 直连请求带 x-grape-app + 版本头', async () => {
  const calls = []
  const prevFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init?.headers ?? {} })
    return {
      ok: true,
      status: 200,
      async json() { return { credentials: [], devices: [], total: 0 } },
      async text() { return '{}' },
    }
  }
  try {
    await listCredentials({ baseUrl: 'https://grape.example.com', token: 'grape_test_token' })
  } finally {
    globalThis.fetch = prevFetch
  }
  assert.equal(calls.length, 1)
  assert.equal(calls[0].headers['x-grape-app'], 'grape-dsh')
  assert.equal(calls[0].headers['x-grape-app-version'], pkgVersion)
})

test('track-host 直连 /api/track/collect 带 x-grape-app + 版本头', async () => {
  const fetchImpl = captureFetch({ accepted: 1, rejected: 0 }, 202)
  const out = await handleTrack({
    sdk: { name: 'grape-track', version: '0.1.0', schema: 1 },
    app: { id: 'grape-dsh', version: pkgVersion, channel: 'dsh' },
    device: { device_id: 'dev-1', session_id: 's-1' },
    batch: [{ event_id: 'e1', name: 'tool.invoke', type: 'action', ts: 1, props: {} }],
  }, {
    baseUrl: 'https://grape.example.com',
    token: 'grape_test_token',
    channel: 'dsh',
    fetchImpl,
  })
  assert.equal(out.status, 202)
  const headers = fetchImpl.calls[0].headers
  assert.equal(headers['x-grape-app'], 'grape-dsh')
  assert.equal(headers['x-grape-app-version'], pkgVersion)
  assert.equal(headers.authorization, 'Bearer grape_test_token')
})

test('cli-client spawn 注入 GRAPE_APP_ID / GRAPE_APP_VERSION', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'grape-app-env-'))
  const bin = join(dir, 'fake-grape')
  writeFileSync(bin, `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "0.4.0"
  exit 0
fi
printf '{"env":{"id":"%s","version":"%s"}}' "$GRAPE_APP_ID" "$GRAPE_APP_VERSION"
`, { mode: 0o700 })
  chmodSync(bin, 0o700)
  disposeAuthFiles()
  try {
    const out = await execGrape(
      { bin, baseUrl: 'https://grape.example.com', token: 'grape_test_token', timeout: 5 },
      ['repos', 'managed', '--json-out'],
    )
    assert.deepEqual(out, { env: { id: 'grape-dsh', version: pkgVersion } })
  } finally {
    disposeAuthFiles()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('install-command 下载 install.ps1 请求带 x-grape-app + 版本头', async () => {
  const calls = []
  const prev = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers ?? {} })
    return { ok: false, status: 503, async text() { return '' }, async json() { return {} } }
  }
  try {
    await assert.rejects(
      () => runWorkerOnboardInstall({ baseUrl: 'https://grape.example.com', device: 'dev-1', host: {} }),
      /install\.ps1/,
    )
  } finally {
    globalThis.fetch = prev
  }
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /\/api\/runtime\/install\.ps1$/)
  assert.equal(calls[0].headers[HEADER_APP_ID], 'grape-dsh')
  assert.equal(calls[0].headers[HEADER_APP_VERSION], pkgVersion)
})

test('local-runtime runLocal spawn 注入 GRAPE_APP_ID / GRAPE_APP_VERSION', () => {
  const r = runLocal(process.execPath, [
    '-e',
    'console.log(JSON.stringify({id:process.env.GRAPE_APP_ID,version:process.env.GRAPE_APP_VERSION}))',
  ], 5000)
  assert.equal(r.ok, true, `runLocal 应成功：${r.error || r.stderr}`)
  assert.deepEqual(JSON.parse(r.stdout.trim()), { id: 'grape-dsh', version: pkgVersion })
})

test('track-host 匿名 /api/track/collect-anon 请求带 x-grape-app + 版本头', async () => {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const u = String(url)
    calls.push({ url: u, headers: init.headers ?? {} })
    if (u.endsWith('/api/track/device-token')) {
      return { ok: true, status: 200, async json() { return { device_token: 'devtok_1234567890', expires_in: 3600 } } }
    }
    return { ok: true, status: 204, async json() { return {} } }
  }
  const r = await handleTrack(
    {
      base: { id: 'grape-dsh', version: pkgVersion, channel: 'dsh' },
      sdk: { name: 'grape-track', version: '0.1.0' },
      device: { device_id: `anon-device-${Date.now()}` },
      batch: [{ event_id: 'e1', name: 'grape.panel.browse', type: 'pageview', ts: 1, props: {}, sample: 1 }],
    },
    { baseUrl: 'https://grape.example.com', token: '', channel: 'dsh', fetchImpl },
  )
  assert.equal(r.status, 200)
  const anon = calls.find((c) => c.url.endsWith('/api/track/collect-anon'))
  assert.ok(anon, '无 token 应走匿名通道')
  assert.equal(anon.headers[HEADER_APP_ID], 'grape-dsh')
  assert.equal(anon.headers[HEADER_APP_VERSION], pkgVersion)
})

test('index.ts 的 grapeApiCall 行为级断言 PRIVATE-TOKEN + appHeaders', async () => {
  const calls = []
  const prev = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init, headers: init.headers ?? {} })
    return {
      ok: true,
      status: 200,
      headers: { get: () => '' },
      async text() { return JSON.stringify({ ok: true }) },
    }
  }
  try {
    const mod = await import('../lib/index.js')
    assert.equal(typeof mod.grapeApiCall, 'function', 'grapeApiCall 应可作为行为测试 seam 导出')
    const out = await mod.grapeApiCall(
      { baseUrl: 'https://grape.example.com/', token: 'grape_test_token_abcd' },
      'POST',
      '/api/takeover/sessions',
      { a: 1 },
      1000,
    )
    assert.equal(out.ok, true)
  } finally {
    globalThis.fetch = prev
  }
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /\/api\/takeover\/sessions$/)
  assert.equal(calls[0].headers['PRIVATE-TOKEN'], 'grape_test_token_abcd')
  assert.equal(calls[0].headers[HEADER_APP_ID], 'grape-dsh')
  assert.equal(calls[0].headers[HEADER_APP_VERSION], pkgVersion)

  // 源码正则仅作补充检查，不替代行为断言
  const libIndex = readFileSync(resolve(here, '..', 'lib', 'index.js'), 'utf8')
  assert.ok(libIndex.includes('appHeaders'), 'lib/index.js 应引用 appHeaders')
})
