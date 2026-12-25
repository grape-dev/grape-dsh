/**
 * Issue #86 E2E（payload 转发探针法的本地等价形态）：
 * 真实工具 execute → 宿主 tracker 本地捕获 payload → 转发到本地收数端（模拟 /api/track/collect）
 * 返回 202 accepted>0；校验头、app/device/batch 与零入参/凭据泄漏。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { makeToolFromConfig } from '../lib/tools/helper.js'
import {
  configureHostTelemetry,
  resetHostTelemetry,
  shutdownHostTracker,
} from '../lib/track-host-client.js'
import { disposeAuthFiles } from '../lib/auth-file.js'
import { readPluginVersion } from '../lib/app-headers.js'

test('E2E：真实工具调用 payload 转发收数口 202 accepted>0，且零入参泄漏', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'grape-track-e2e-'))
  const bin = join(dir, 'fake-grape.sh')
  writeFileSync(bin, `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "0.4.0"
  exit 0
fi
echo "{}"
`, { mode: 0o700 })
  chmodSync(bin, 0o700)

  const received = []
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      let body = null
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { /* ignore */ }
      received.push({ url: req.url, headers: req.headers, body })
      const accepted = Array.isArray(body?.batch) ? body.batch.length : 0
      res.writeHead(202, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ accepted, rejected: 0 }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const version = readPluginVersion()
  disposeAuthFiles()
  resetHostTelemetry()
  try {
    configureHostTelemetry(() => ({
      baseUrl: `http://127.0.0.1:${port}`,
      token: 'grape_e2e_token_123456',
      version,
      deviceDir: join(dir, 'track'),
      batchSize: 100,
      flushIntervalMs: 600000,
    }))
    const def = makeToolFromConfig({
      name: 'grape_list_issues',
      description: 'e2e',
      parameters: { owner: { type: 'string' }, repo: { type: 'string' } },
      renderType: 'dashboard',
      cliArgs: () => ['issues', 'list', '--owner', 'alice', '--repo', 'proj', '--json-out'],
    }, { bin, baseUrl: `http://127.0.0.1:${port}`, token: 'grape_e2e_token_123456', timeout: 5 })
    const result = await def.execute({ owner: 'alice', repo: 'proj' }, { signal: new AbortController().signal })
    assert.deepEqual(result, {})
    await shutdownHostTracker()

    assert.equal(received.length, 1, '应转发一批 payload 到收数口')
    const req = received[0]
    assert.equal(req.url, '/api/track/collect')
    assert.equal(req.headers['x-grape-app'], 'grape-dsh')
    assert.equal(req.headers['x-grape-app-version'], version)
    assert.equal(req.headers.authorization, 'Bearer grape_e2e_token_123456')
    assert.equal(req.body.app.id, 'grape-dsh')
    assert.equal(req.body.app.version, version)
    assert.equal(req.body.app.channel, 'dsh')
    assert.ok(req.body.device.device_id)
    const toolEvt = req.body.batch.find((e) => e.name === 'tool.invoke')
    assert.ok(toolEvt, '转发批次应含 tool.invoke')
    assert.deepEqual(toolEvt.props, {
      tool: 'grape_list_issues',
      duration_ms: toolEvt.props.duration_ms,
      outcome: 'ok',
      channel: 'native',
    })
    assert.ok(!JSON.stringify(req.body).includes('alice'), '不得泄漏仓库/入参')
    const hb = req.body.batch.find((e) => e.name === 'sys.heartbeat')
    assert.ok(hb, 'shutdown 后应含心跳')
    assert.equal(hb.props.local_tool_invokes, 1)
    assert.equal(hb.props.local_tool_dropped, 0)
  } finally {
    await shutdownHostTracker().catch(() => {})
    resetHostTelemetry()
    disposeAuthFiles()
    await new Promise((resolve) => server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  }
})
