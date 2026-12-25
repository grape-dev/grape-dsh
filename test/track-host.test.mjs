/**
 * Issue #86 切片 2：宿主侧埋点（A 工具事件 / C 心跳 / 直连 transport / 持久化 device_id）。
 *
 * seam：`lib/track-host-client.js` 的公开宿主 tracker 入口（注入 fetchImpl/storage/env/now），
 * 以及 `lib/tools/helper.js` 的 makeToolFromConfig().execute 出口。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  classifyToolOutcome,
  configureHostTelemetry,
  createHostTracker,
  createNodeStorage,
  flushHostTracker,
  getActiveHostTracker,
  reportToolInvoke,
  resetHostTelemetry,
  resolveTelemetryEnabled,
  resolveToolChannel,
  shutdownHostTracker,
} from '../lib/track-host-client.js'
import { makeToolFromConfig } from '../lib/tools/helper.js'
import { createPipelineTools } from '../lib/tools/pipeline.js'
import { createIssueTools } from '../lib/tools/issues.js'
import { createSceneTools } from '../lib/tools/scenes.js'
import { createRepoTools } from '../lib/tools/repos.js'
import { createEventTools } from '../lib/tools/events.js'
import { createSkillTools } from '../lib/tools/skills.js'
import { createKnowledgeTools } from '../lib/tools/knowledge.js'
import { createDashboardTools } from '../lib/tools/dashboard.js'
import { createProjectTools } from '../lib/tools/project.js'
import { GRAPE_TOOL_NAMES } from '../lib/tool-names.js'
import { disposeAuthFiles } from '../lib/auth-file.js'

const POSIX = process.platform !== 'win32'

function tempDir(prefix = 'grape-track-host-') {
  return mkdtempSync(join(tmpdir(), prefix))
}

function captureFetch(respond = {}) {
  const calls = []
  const status = respond.status ?? 202
  const body = respond.body ?? { accepted: 1, rejected: 0 }
  const impl = async (url, init) => {
    calls.push({
      url: String(url),
      init,
      headers: init?.headers ?? {},
      body: init?.body ? JSON.parse(String(init.body)) : null,
    })
    if (respond.throw) throw new Error(String(respond.throw))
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

const okProvider = (overrides = {}) => ({
  baseUrl: 'https://grape.example.com',
  token: 'grape_test_token_123456',
  version: '0.7.0',
  flushIntervalMs: 600000,
  batchSize: 100,
  fetchImpl: captureFetch(),
  ...overrides,
})

test('宿主 tracker：直连 /api/track/collect，带 Authorization + x-grape-app + 版本头', async () => {
  const dir = tempDir()
  const fetchImpl = captureFetch()
  try {
    const tracker = createHostTracker({
      baseUrl: 'https://grape.example.com/',
      token: 'grape_test_token_123456',
      version: '0.7.0',
      fetchImpl,
      deviceDir: join(dir, 'track'),
      flushIntervalMs: 600000,
      batchSize: 100,
    })
    assert.ok(tracker)
    tracker.event('tool.invoke', {
      tool: 'grape_list_issues',
      duration_ms: 12,
      outcome: 'ok',
      channel: 'native',
    })
    await tracker.flush()

    assert.equal(fetchImpl.calls.length, 1)
    const call = fetchImpl.calls[0]
    assert.equal(call.url, 'https://grape.example.com/api/track/collect')
    assert.equal(call.headers.authorization, 'Bearer grape_test_token_123456')
    assert.equal(call.headers['x-grape-app'], 'grape-dsh')
    assert.equal(call.headers['x-grape-app-version'], '0.7.0')
    assert.equal(call.body.app.id, 'grape-dsh')
    assert.equal(call.body.app.version, '0.7.0')
    assert.equal(call.body.app.channel, 'dsh')
    assert.ok(call.body.device.device_id, 'payload 必含 device_id')
    assert.equal(call.body.batch[0].name, 'tool.invoke')
    assert.deepEqual(call.body.batch[0].props, {
      tool: 'grape_list_issues',
      duration_ms: 12,
      outcome: 'ok',
      channel: 'native',
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('device_id：Node 持久化目录 0700 / 文件 0600，跨实例稳定；失败回落内存', () => {
  const dir = tempDir()
  try {
    const deviceDir = join(dir, 'track')
    const t1 = createHostTracker({
      baseUrl: 'https://grape.example.com',
      token: 'grape_test_token_123456',
      version: '0.7.0',
      deviceDir,
      fetchImpl: captureFetch(),
      flushIntervalMs: 600000,
    })
    assert.ok(t1)
    const id1 = t1.deviceId
    assert.ok(id1, '应生成 device_id')
    assert.ok(existsSync(deviceDir), '应创建持久化目录')
    const files = readdirSync(deviceDir)
    assert.equal(files.length, 1, `目录下应有 1 个 device 文件：${files.join(',')}`)
    if (POSIX) {
      assert.equal((statSync(deviceDir).mode & 0o777).toString(8), '700', '目录应为 0700')
      assert.equal((statSync(join(deviceDir, files[0])).mode & 0o777).toString(8), '600', '文件应为 0600')
    }
    t1.disable()

    const t2 = createHostTracker({
      baseUrl: 'https://grape.example.com',
      token: 'grape_test_token_123456',
      version: '0.7.0',
      deviceDir,
      fetchImpl: captureFetch(),
      flushIntervalMs: 600000,
    })
    assert.equal(t2.deviceId, id1, '跨实例应复用持久化 device_id')
    t2.disable()

    // 目录创建失败（父路径是普通文件）→ storage 失败静默回落内存，仍可读写不抛错
    const blocker = join(dir, 'blocker')
    writeFileSync(blocker, 'x')
    const storage = createNodeStorage(join(blocker, 'nested'))
    assert.doesNotThrow(() => storage.set('grape.track.device.v1', 'dev-in-memory'))
    assert.equal(storage.get('grape.track.device.v1'), 'dev-in-memory')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('开关：默认开；config.enabled=false 或 GRAPE_TELEMETRY=0 一票关；无 token 丢样本', () => {
  assert.equal(resolveTelemetryEnabled({ configEnabled: true, env: {} }), true)
  assert.equal(resolveTelemetryEnabled({ configEnabled: false, env: {} }), false)
  assert.equal(resolveTelemetryEnabled({ configEnabled: true, env: { GRAPE_TELEMETRY: '0' } }), false)
  assert.equal(resolveTelemetryEnabled({ configEnabled: true, env: { GRAPE_TELEMETRY: '1' } }), true)

  assert.equal(createHostTracker({
    baseUrl: 'https://grape.example.com',
    token: 'grape_test_token_123456',
    env: { GRAPE_TELEMETRY: '0' },
    fetchImpl: captureFetch(),
  }), null, 'GRAPE_TELEMETRY=0 时不得创建 tracker')
  assert.equal(createHostTracker({
    baseUrl: 'https://grape.example.com',
    token: 'grape_test_token_123456',
    enabled: false,
    fetchImpl: captureFetch(),
  }), null, 'config.track.enabled=false 时不得创建 tracker')
  assert.equal(createHostTracker({
    baseUrl: 'https://grape.example.com',
    token: '',
    fetchImpl: captureFetch(),
  }), null, '无 token 丢样本（不创建、不抛错）')
})

test('reportToolInvoke：只报四个白名单字段，不收工具入参/仓库信息', () => {
  const dir = tempDir()
  resetHostTelemetry()
  try {
    configureHostTelemetry(() => okProvider({ deviceDir: join(dir, 'track') }))
    reportToolInvoke({
      tool: 'grape_search',
      durationMs: 9,
      outcome: 'ok',
      channel: 'cli',
      args: { owner: 'alice', repo: 'proj' },
      repo: 'alice/proj',
    })
    const tracker = getActiveHostTracker()
    assert.ok(tracker)
    const evt = tracker.queue.find((e) => e.name === 'tool.invoke')
    assert.ok(evt)
    assert.deepEqual(evt.props, {
      tool: 'grape_search',
      duration_ms: 9,
      outcome: 'ok',
      channel: 'cli',
    })
    assert.ok(!JSON.stringify(evt).includes('alice'), '不得泄漏仓库/入参')
  } finally {
    resetHostTelemetry()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('401 自禁用；token 轮换后重建 tracker；关闭 env 后一票关', async () => {
  const dir = tempDir()
  resetHostTelemetry()
  let token = 'grape_test_token_one_1234'
  const fetchCalls = []
  const fetchImpl = async (_url, init) => {
    fetchCalls.push(init?.headers?.authorization)
    return { ok: false, status: 401, async json() { return {} } }
  }
  try {
    configureHostTelemetry(() => okProvider({
      token,
      fetchImpl,
      deviceDir: join(dir, 'track'),
      batchSize: 100,
    }))

    reportToolInvoke({ tool: 'grape_list_issues', durationMs: 1, outcome: 'ok', channel: 'native' })
    const first = getActiveHostTracker()
    assert.ok(first)
    await flushHostTracker()
    assert.equal(first.enabled, false, '401 后应自禁用')
    assert.equal(fetchCalls.length, 1)
    assert.equal(fetchCalls[0], 'Bearer grape_test_token_one_1234')

    // 同 token 自禁用后不再重复建 tracker / 不再发请求
    assert.equal(reportToolInvoke({ tool: 'grape_search', durationMs: 1, outcome: 'ok', channel: 'native' }), false)
    assert.equal(fetchCalls.length, 1)

    // token 轮换 → 重建启用态 tracker，用新 token 发请求
    token = 'grape_test_token_two_5678'
    assert.equal(reportToolInvoke({ tool: 'grape_search', durationMs: 2, outcome: 'ok', channel: 'native' }), true)
    const second = getActiveHostTracker()
    assert.ok(second)
    assert.notEqual(second, first, 'token 变化应重建 tracker')
    assert.equal(second.enabled, true)
    await flushHostTracker()
    assert.equal(fetchCalls.at(-1), 'Bearer grape_test_token_two_5678')

    // GRAPE_TELEMETRY=0 一票关：已有 tracker 不再接收事件、不创建新 tracker
    process.env.GRAPE_TELEMETRY = '0'
    configureHostTelemetry(() => okProvider({ token, fetchImpl, deviceDir: join(dir, 'track') }))
    assert.equal(reportToolInvoke({ tool: 'grape_search', durationMs: 3, outcome: 'ok', channel: 'native' }), false)
    assert.equal(getActiveHostTracker(), null)
  } finally {
    delete process.env.GRAPE_TELEMETRY
    resetHostTelemetry()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('outcome/channel 枚举：ok/error/timeout 与 native/cli/run', () => {
  assert.equal(classifyToolOutcome(null), 'ok')
  assert.equal(classifyToolOutcome(new Error('boom')), 'error')
  assert.equal(classifyToolOutcome(new Error('request timed out')), 'timeout')
  assert.equal(classifyToolOutcome(Object.assign(new Error('aborted'), { name: 'AbortError' })), 'timeout')
  assert.equal(classifyToolOutcome(new Error('x'), { aborted: true }), 'timeout')

  assert.equal(resolveToolChannel({ isPoll: { seqArg: 'event_seq' } }), 'run')
  assert.equal(resolveToolChannel({ hasResolve: true }), 'cli')
  assert.equal(resolveToolChannel({}), 'native')
  assert.equal(resolveToolChannel({ explicit: 'cli' }), 'cli')
})

function makeFakeCli(dir) {
  const bin = join(dir, 'fake-grape.sh')
  const log = join(dir, 'calls.log')
  writeFileSync(bin, `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "0.4.0"
  exit 0
fi
echo "${'$'}1" >> "${'$'}FAKE_CLI_LOG"
echo "{}"
`, { mode: 0o700 })
  chmodSync(bin, 0o700)
  return { bin, log }
}

function synthTool(name, extra = {}) {
  return {
    name,
    description: name,
    parameters: {},
    renderType: 'dashboard',
    cliArgs: () => ['repos', 'managed', '--json-out'],
    ...extra,
  }
}

test('helper execute：39 个 grape_* 工具全覆盖上报 tool.invoke（缓存命中仍计 A）', async () => {
  const dir = tempDir()
  const { bin, log } = makeFakeCli(dir)
  resetHostTelemetry()
  disposeAuthFiles()
  const prevLog = process.env.FAKE_CLI_LOG
  process.env.FAKE_CLI_LOG = log
  try {
    const fetchImpl = captureFetch()
    configureHostTelemetry(() => okProvider({ fetchImpl, deviceDir: join(dir, 'track') }))
    const cliConfig = { bin, baseUrl: 'https://grape.example.com', token: 'grape_test_token_123456', timeout: 5 }
    const signal = new AbortController().signal

    for (const name of GRAPE_TOOL_NAMES) {
      const def = makeToolFromConfig(synthTool(name), cliConfig)
      const result = await def.execute({}, { signal })
      assert.deepEqual(result, {})
    }
    const tracker = getActiveHostTracker()
    assert.ok(tracker)
    const toolEvents = tracker.queue.filter((e) => e.name === 'tool.invoke')
    assert.equal(toolEvents.length, GRAPE_TOOL_NAMES.length, '39 个工具每个都应发一次 tool.invoke')
    assert.deepEqual(
      new Set(toolEvents.map((e) => e.props.tool)),
      new Set(GRAPE_TOOL_NAMES),
      'tool 字段应覆盖 GRAPE_TOOL_NAMES 全量',
    )
    for (const evt of toolEvents) {
      assert.equal(evt.props.outcome, 'ok')
      assert.equal(evt.props.channel, 'native')
      assert.equal(typeof evt.props.duration_ms, 'number')
      assert.ok(evt.props.duration_ms >= 0)
      assert.equal(Object.keys(evt.props).length, 4, '只允许四个白名单 props')
    }

    // 缓存命中仍计 A：同一入参调用两次，CLI 只跑一次但 tool.invoke 两次
    tracker.queue.length = 0
    writeFileSync(log, '')
    const cached = makeToolFromConfig(synthTool('grape_get_issue_detail', {
      toolCache: { freshArg: 'fresh' },
      parameters: { owner: { type: 'string' }, repo: { type: 'string' }, number: { type: 'string' }, fresh: { type: 'boolean' } },
      cliArgs: () => ['issues', 'detail', '--owner', 'alice', '--repo', 'proj', '--number', '1', '--json-out'],
    }), cliConfig)
    await cached.execute({ owner: 'alice', repo: 'proj', number: '1', fresh: false }, { signal })
    await cached.execute({ owner: 'alice', repo: 'proj', number: '1', fresh: false }, { signal })
    const cachedEvents = tracker.queue.filter((e) => e.name === 'tool.invoke')
    assert.equal(cachedEvents.length, 2, '缓存命中仍计 A')
    assert.equal(readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length, 1, 'CLI 只应执行一次')
    for (const evt of cachedEvents) {
      assert.ok(!JSON.stringify(evt).includes('alice'), '缓存工具入参不得进入事件 payload')
    }
  } finally {
    if (prevLog === undefined) delete process.env.FAKE_CLI_LOG
    else process.env.FAKE_CLI_LOG = prevLog
    resetHostTelemetry()
    disposeAuthFiles()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('helper execute：异常/超时仍上报且不吞工具错误；resolveCliArgs 走 cli 通道', async () => {
  const dir = tempDir()
  const { bin } = makeFakeCli(dir)
  resetHostTelemetry()
  disposeAuthFiles()
  const prevLog = process.env.FAKE_CLI_LOG
  process.env.FAKE_CLI_LOG = join(dir, 'calls.log')
  try {
    configureHostTelemetry(() => okProvider({ deviceDir: join(dir, 'track') }))
    const cliConfig = { bin, baseUrl: 'https://grape.example.com', token: 'grape_test_token_123456', timeout: 5 }
    const signal = new AbortController().signal
    const tracker = getActiveHostTracker()
    // 先触发一次正常调用来创建 tracker
    const okDef = makeToolFromConfig(synthTool('grape_list_issues'), cliConfig)
    await okDef.execute({}, { signal })
    const active = getActiveHostTracker()
    assert.ok(active)

    const failing = makeToolFromConfig(synthTool('grape_search', {
      resolveCliArgs: async () => { throw new Error('boom') },
    }), cliConfig)
    await assert.rejects(() => failing.execute({ owner: 'alice', repo: 'proj' }, { signal }), /boom/)
    const failEvt = active.queue.filter((e) => e.name === 'tool.invoke').at(-1)
    assert.equal(failEvt.props.tool, 'grape_search')
    assert.equal(failEvt.props.outcome, 'error')
    assert.equal(failEvt.props.channel, 'cli', 'resolveCliArgs 异步解析通道记为 cli')

    const timeout = makeToolFromConfig(synthTool('grape_trigger_pipeline', {
      cliArgs: () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }) },
    }), cliConfig)
    await assert.rejects(() => timeout.execute({}, { signal }), /timed out/)
    const timeoutEvt = active.queue.filter((e) => e.name === 'tool.invoke').at(-1)
    assert.equal(timeoutEvt.props.outcome, 'timeout')

    // 上报失败不影响工具返回值（transport 失败 fire-and-forget）
    configureHostTelemetry(() => okProvider({
      fetchImpl: captureFetch({ throw: 'network down' }),
      deviceDir: join(dir, 'track2'),
      batchSize: 1,
    }))
    const result = await makeToolFromConfig(synthTool('grape_list_issues'), cliConfig).execute({}, { signal })
    assert.deepEqual(result, {})
  } finally {
    if (prevLog === undefined) delete process.env.FAKE_CLI_LOG
    else process.env.FAKE_CLI_LOG = prevLog
    resetHostTelemetry()
    disposeAuthFiles()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('shutdown 冲刷队列并带心跳两字段（local_tool_invokes/local_tool_dropped）', async () => {
  const dir = tempDir()
  resetHostTelemetry()
  try {
    const fetchImpl = captureFetch()
    configureHostTelemetry(() => okProvider({ fetchImpl, deviceDir: join(dir, 'track'), batchSize: 100 }))
    reportToolInvoke({ tool: 'grape_list_issues', durationMs: 3, outcome: 'ok', channel: 'native' })
    await shutdownHostTracker()
    assert.equal(fetchImpl.calls.length, 1)
    const batch = fetchImpl.calls[0].body.batch
    const names = batch.map((e) => e.name)
    assert.ok(names.includes('tool.invoke'))
    assert.ok(names.includes('sys.heartbeat'))
    const hb = batch.find((e) => e.name === 'sys.heartbeat')
    assert.equal(hb.props.local_tool_invokes, 1)
    assert.equal(hb.props.local_tool_dropped, 0)
    assert.equal(getActiveHostTracker(), null, 'shutdown 后清空单例')
  } finally {
    resetHostTelemetry()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('403 自禁用并计入 dropped / toolDropped', async () => {
  const dir = tempDir()
  resetHostTelemetry()
  const fetchImpl = async () => ({ ok: false, status: 403, async json() { return {} } })
  try {
    configureHostTelemetry(() => okProvider({
      fetchImpl,
      deviceDir: join(dir, 'track'),
      batchSize: 100,
    }))
    reportToolInvoke({ tool: 'grape_list_issues', durationMs: 1, outcome: 'ok', channel: 'native' })
    const tracker = getActiveHostTracker()
    assert.ok(tracker)
    await flushHostTracker()
    assert.equal(tracker.enabled, false, '403 后应自禁用')
    const s = tracker.snapshot()
    assert.equal(s.dropped, 1, '403 丢批应计入 dropped')
    assert.equal(s.toolDropped, 1, '403 丢掉的 tool.invoke 应计入 toolDropped')
  } finally {
    resetHostTelemetry()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('真实注册工具配置：39 工具齐全且 native / cli / run 三通道均有行为覆盖', async () => {
  const dir = tempDir()
  const { bin, log } = makeFakeCli(dir)
  // 真实 wait_task / upload_issue_attachment 需要可解析的 CLI 出参
  writeFileSync(bin, `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "0.4.0"
  exit 0
fi
echo "${'$'}@" >> "${'$'}FAKE_CLI_LOG"
case "${'$'}*" in
  *" events detail "*) echo '{"status":"completed"}'; exit 0 ;;
  *" issues detail "*) echo '{"id":42,"issue_id":"i-42"}'; exit 0 ;;
esac
echo "{}"
`, { mode: 0o700 })
  chmodSync(bin, 0o700)
  resetHostTelemetry()
  disposeAuthFiles()
  const prevLog = process.env.FAKE_CLI_LOG
  process.env.FAKE_CLI_LOG = log
  const uploadPath = join(dir, 'attachment.txt')
  writeFileSync(uploadPath, 'hello')
  try {
    const fetchImpl = captureFetch()
    configureHostTelemetry(() => okProvider({ fetchImpl, deviceDir: join(dir, 'track') }))
    const cliConfig = { bin, baseUrl: 'https://grape.example.com', token: 'grape_test_token_123456', timeout: 5 }
    const realTools = [
      ...createPipelineTools(cliConfig),
      ...createIssueTools(cliConfig),
      ...createSceneTools(cliConfig),
      ...createRepoTools(cliConfig),
      ...createEventTools(cliConfig),
      ...createSkillTools(cliConfig),
      ...createKnowledgeTools(cliConfig),
      ...createDashboardTools(cliConfig),
      ...createProjectTools(cliConfig),
    ]
    assert.equal(realTools.length, 39, '真实工厂应注册 39 个工具')
    assert.deepEqual(new Set(realTools.map((t) => t.name)), new Set(GRAPE_TOOL_NAMES), '真实工具名集合应与规范清单一致')
    const byName = new Map(realTools.map((t) => [t.name, t]))
    const signal = new AbortController().signal

    // 映射契约依据：isPoll → run；resolveCliArgs → cli；其余 → native（src/tools/helper.ts resolveToolChannel）
    const nativeResult = await byName.get('grape_list_issues').execute({ owner: 'alice', repo: 'proj' }, { signal })
    assert.ok(nativeResult)
    const runResult = await byName.get('grape_wait_task').execute({ event_seq: 1, timeout: 0, interval: 0 }, { signal })
    assert.ok(runResult)
    const cliResult = await byName.get('grape_upload_issue_attachment').execute({
      file_path: uploadPath,
      owner: 'alice',
      repo: 'proj',
      number: '1',
    }, { signal })
    assert.ok(cliResult)

    const tracker = getActiveHostTracker()
    assert.ok(tracker)
    const eventsByName = new Map(
      tracker.queue.filter((e) => e.name === 'tool.invoke').map((e) => [e.props.tool, e.props.channel]),
    )
    assert.equal(eventsByName.get('grape_list_issues'), 'native', '普通工具真实配置应走 native')
    assert.equal(eventsByName.get('grape_wait_task'), 'run', '真实 wait_task（isPoll）应走 run')
    assert.equal(eventsByName.get('grape_upload_issue_attachment'), 'cli', '真实附件上传（resolveCliArgs）应走 cli')
  } finally {
    if (prevLog === undefined) delete process.env.FAKE_CLI_LOG
    else process.env.FAKE_CLI_LOG = prevLog
    resetHostTelemetry()
    disposeAuthFiles()
    rmSync(dir, { recursive: true, force: true })
  }
})
