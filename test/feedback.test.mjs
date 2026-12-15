/**
 * 「反馈」纯逻辑契约测试（Issue #45 / #47）。
 *
 * 与 create-issue.test.mjs 同思路：宿主路由与面板只做接线，判定全部落在可 node:test
 * 覆盖的纯函数上。**不真实建单**：不 import 任何会发请求的模块，只测：
 *   · validateFeedbackInput —— 四字段形态与长度；
 *   · normalizeFeedbackEnv —— unknown 兜底、北京时间固定；
 *   · buildFeedbackMarkdown —— 固定模板 + 环境段 + 渠道 + 未填段落省略；
 *   · feedbackCategory / buildFeedbackRequest —— 平台载荷（仓库/分类/前缀/渠道）；
 *   · toFeedbackError —— 401/403/429/502 映射、4xx 透传、不透出 raw、request_id 可带；
 *   · resolveDshVersion —— install 目录优先，profile 包兜底；
 *   · resolveClientChannel —— AI Shell / DSH 两套品牌自动识别（显式配置优先）。
 *
 * 跑的是 tsc 产物（`lib/`）：`npm test` 先 build 再跑。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CLIENT_CHANNEL_LABELS,
  FEEDBACK_KIND,
  FEEDBACK_OWNER,
  FEEDBACK_REPO,
  FEEDBACK_REPO_KEY,
  FEEDBACK_TITLE_PREFIX,
  buildFeedbackMarkdown,
  buildFeedbackRequest,
  clientVersionLabel,
  dshHomeCandidates,
  dshVersionCandidates,
  feedbackCategory,
  feedbackClientOs,
  feedbackTitle,
  normalizeClientChannel,
  normalizeFeedbackEnv,
  pageUserFeedback,
  resolveClientChannel,
  resolveDshVersion,
  toFeedbackError,
  validateFeedbackInput,
} from '../lib/feedback.js'

// ───────────────────────── validateFeedbackInput ─────────────────────────

test('validate：最小合法输入 → ok，type 缺省 bug，可选字段未提供时不出现', () => {
  const r = validateFeedbackInput({ title: '  保存后崩溃  ', description: '打开大文件后保存，界面卡死' })
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.equal(r.value.type, 'bug')
  assert.equal(r.value.title, '保存后崩溃')
  assert.equal('steps' in r.value, false)
  assert.equal('expected' in r.value, false)
})

test('validate：type 非白名单 → invalid_type；白名单四类全通过', () => {
  assert.equal(validateFeedbackInput({ type: 'idea', title: 't', description: 'd' }).ok, false)
  for (const type of ['bug', 'feature', 'ux', 'other']) {
    const r = validateFeedbackInput({ type, title: 't', description: 'd' })
    assert.equal(r.ok, true)
    if (r.ok) assert.equal(r.value.type, type)
  }
})

test('validate：标题必填 ≤195，空/超长 → invalid_title', () => {
  assert.equal(validateFeedbackInput({ title: '   ', description: 'd' }).ok, false)
  const r195 = validateFeedbackInput({ title: 'a'.repeat(195), description: 'd' })
  assert.equal(r195.ok, true)
  const r196 = validateFeedbackInput({ title: 'a'.repeat(196), description: 'd' })
  assert.equal(r196.ok, false)
  if (!r196.ok) assert.equal(r196.code, 'invalid_title')
})

test('validate：描述必填 ≤10000（按码点计数），复现步骤/期望 ≤5000', () => {
  assert.equal(validateFeedbackInput({ title: 't', description: '' }).ok, false)
  const d = validateFeedbackInput({ title: 't', description: '😀'.repeat(10_000) })
  assert.equal(d.ok, true)
  assert.equal(validateFeedbackInput({ title: 't', description: '😀'.repeat(10_001) }).ok, false)
  assert.equal(
    validateFeedbackInput({ title: 't', description: 'd', steps: 's'.repeat(5000), expected: 'e'.repeat(5000) }).ok,
    true,
  )
  assert.equal(validateFeedbackInput({ title: 't', description: 'd', steps: 's'.repeat(5001) }).ok, false)
  assert.equal(validateFeedbackInput({ title: 't', description: 'd', expected: 'e'.repeat(5001) }).ok, false)
})

test('validate：非对象/数组 → 从 invalid_title 起步拒绝', () => {
  const notObj = validateFeedbackInput(['array'])
  assert.equal(notObj.ok, false)
  if (!notObj.ok) assert.equal(notObj.code, 'invalid_title')
})

// ───────────────────────── 常量与标题前缀 ─────────────────────────

test('固定仓库与标题前缀：前缀后总长 ≤200，与 create-issue 校验同口径', () => {
  assert.equal(FEEDBACK_OWNER, 'grape-dev')
  assert.equal(FEEDBACK_REPO, 'grape-dsh')
  assert.equal(FEEDBACK_REPO_KEY, 'gitcode:grape-dev/grape-dsh')
  assert.equal(feedbackTitle('保存崩溃'), '[反馈] 保存崩溃')
  assert.equal([...feedbackTitle('a'.repeat(195))].length, 200)
})

// ───────────────────────── normalizeFeedbackEnv ─────────────────────────

test('env：全量输入 → 各字段保留；时间固定北京时间、不带时区后缀', () => {
  const env = normalizeFeedbackEnv({
    pluginVersion: '0.5.4',
    dshVersion: '1.2.3',
    os: 'windows',
    now: new Date('2026-11-26T02:33:29Z'),
    channel: 'aishell',
  })
  assert.equal(env.plugin_version, '0.5.4')
  assert.equal(env.dsh_version, '1.2.3')
  assert.equal(env.os, 'windows')
  assert.equal(env.time, '2026-11-26 10:33:29')
  assert.equal(env.channel, 'aishell')
  assert.equal('base_url' in env, false)
})

test('env：缺失一律 unknown 不阻断；渠道缺省回 dsh', () => {
  const env = normalizeFeedbackEnv({ now: new Date('2026-11-26T02:33:29Z') })
  assert.equal(env.plugin_version, 'unknown')
  assert.equal(env.dsh_version, 'unknown')
  assert.equal(env.os, 'unknown')
  assert.equal(env.time, '2026-11-26 10:33:29')
  assert.equal(env.channel, 'dsh')
})

test('env：渠道白名单外一律回 dsh（不把脏值写进载荷）', () => {
  assert.equal(normalizeFeedbackEnv({ channel: 'web' }).channel, 'dsh')
  assert.equal(normalizeFeedbackEnv({ channel: 'auto' }).channel, 'dsh')
  assert.equal(normalizeFeedbackEnv({ channel: ' AI Shell ' }).channel, 'dsh')
})

test('env：时间未注入 → 取当前时刻（北京时间结构）', () => {
  const env = normalizeFeedbackEnv({})
  assert.match(env.time, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
})

// ───────────────────────── buildFeedbackMarkdown ─────────────────────────

test('markdown：全字段 → 模板含类型标签/描述/复现/期望/环境段/渠道（AI Shell 品牌）', () => {
  const env = normalizeFeedbackEnv({
    pluginVersion: '0.5.4',
    dshVersion: '0.2.2-rc.3',
    os: 'linux',
    now: new Date('2026-11-26T02:33:29Z'),
    channel: 'aishell',
  })
  const md = buildFeedbackMarkdown(
    { type: 'bug', title: '保存崩溃', description: '打开大文件后保存，界面卡死', steps: '1. 打开\n2. 保存', expected: '保存成功' },
    env,
  )
  assert.ok(md.includes('【Bug】'))
  assert.ok(md.includes('打开大文件后保存，界面卡死'))
  assert.ok(md.includes('1. 打开\n2. 保存'))
  assert.ok(md.includes('保存成功'))
  assert.ok(md.includes('插件版本：0.5.4'))
  // 环境段第一行按客户端品牌显示：AI Shell 里不能出现「DSH 版本」
  assert.ok(md.includes('AI Shell 版本：0.2.2-rc.3'))
  assert.ok(!md.includes('DSH 版本'))
  assert.ok(md.includes('操作系统：linux'))
  assert.ok(md.includes('时间：2026-11-26 10:33:29'))
  assert.ok(!md.includes('服务地址'))
  assert.ok(md.includes('渠道：AI Shell'))
  assert.ok(!md.includes('当前观察 issue'))
})

test('markdown：复现/期望未填 → 段落省略，描述与环境仍完整；其他类型标签正确', () => {
  const env = normalizeFeedbackEnv({})
  const md = buildFeedbackMarkdown({ type: 'feature', title: 't', description: 'd' }, env)
  assert.ok(md.includes('【功能建议】'))
  assert.ok(md.includes('d'))
  assert.ok(!md.includes('## 复现步骤'))
  assert.ok(!md.includes('## 期望结果'))
  // 缺省渠道是 dsh：DSH 桌面端的文案不能变
  assert.ok(md.includes('DSH 版本：unknown'))
  assert.ok(md.includes('插件版本：unknown'))
  assert.ok(md.includes('渠道：DSH'))
  assert.ok(!md.includes('AI Shell'))
})

// ───────────────────────── 平台载荷 ─────────────────────────

test('category：bug→bug、other→other、feature/ux→suggestion', () => {
  assert.equal(feedbackCategory('bug'), 'bug')
  assert.equal(feedbackCategory('other'), 'other')
  assert.equal(feedbackCategory('feature'), 'suggestion')
  assert.equal(feedbackCategory('ux'), 'suggestion')
})

test('request：固定仓库 / 标题前缀 / 分类映射 / kind / 渠道与版本', () => {
  const env = normalizeFeedbackEnv({
    pluginVersion: '0.5.15',
    dshVersion: '0.2.2-rc.3',
    os: 'windows',
    now: new Date('2026-11-26T02:33:29Z'),
    channel: 'aishell',
  })
  const req = buildFeedbackRequest({
    value: { type: 'feature', title: '加个历史', description: '希望看到反馈历史' },
    env,
  })
  assert.equal(req.repo_key, FEEDBACK_REPO_KEY)
  assert.equal(req.category, 'suggestion')
  assert.equal(req.title, '[反馈] 加个历史')
  assert.equal(req.feedback_kind, FEEDBACK_KIND)
  // 结构化字段走平台枚举（aishell），描述里的渠道行走产品名（AI Shell）
  assert.equal(req.client_channel, 'aishell')
  assert.equal(req.plugin_version, '0.5.15')
  assert.equal(req.client_os, 'windows')
  assert.ok(String(req.description).includes('希望看到反馈历史'))
  assert.ok(String(req.description).includes('渠道：AI Shell'))
  assert.ok(String(req.description).includes('AI Shell 版本：0.2.2-rc.3'))
})

test('request：dsh 渠道 → client_channel=dsh，描述里仍是 DSH 品牌', () => {
  const env = normalizeFeedbackEnv({ pluginVersion: '0.5.15', dshVersion: '0.2.2-rc.5' })
  const req = buildFeedbackRequest({ value: { type: 'bug', title: 't', description: 'd' }, env })
  assert.equal(req.client_channel, 'dsh')
  assert.ok(String(req.description).includes('DSH 版本：0.2.2-rc.5'))
  assert.ok(String(req.description).includes('渠道：DSH'))
})

test('client_os：win32→windows、darwin→macos、linux 原样、其他空串', () => {
  assert.equal(feedbackClientOs('win32'), 'windows')
  assert.equal(feedbackClientOs('windows'), 'windows')
  assert.equal(feedbackClientOs('darwin'), 'macos')
  assert.equal(feedbackClientOs('macos'), 'macos')
  assert.equal(feedbackClientOs('linux'), 'linux')
  assert.equal(feedbackClientOs('freebsd'), '')
  assert.equal(feedbackClientOs(undefined), '')
})

test('pageUserFeedback：只保留 source=user，按页切片；agent 不混入我的反馈', () => {
  const rows = [
    { id: 1, source: 'agent' },
    { id: 2, source: 'user' },
    { id: 3, source: 'user' },
    { id: 4, source: 'agent' },
    { id: 5, source: 'user' },
  ]
  const p0 = pageUserFeedback(rows, 0, 2)
  assert.deepEqual(p0.items.map((x) => x.id), [2, 3])
  assert.equal(p0.total, 3)
  assert.equal(p0.total_pages, 2)
  const p1 = pageUserFeedback(rows, 1, 2)
  assert.deepEqual(p1.items.map((x) => x.id), [5])
  assert.equal(pageUserFeedback(rows, 99, 2).items.length, 0)
})

// ───────────────────────── toFeedbackError ─────────────────────────

test('error：401 → unauthorized；403 → forbidden（平台代建，不再要求仓库建单权限）', () => {
  const e401 = toFeedbackError({ status: 401, data: { message: 'token expired' } })
  assert.equal(e401.status, 401)
  assert.equal(e401.body.code, 'unauthorized')
  assert.ok(String(e401.body.message).includes('Token'))

  const e403 = toFeedbackError({ status: 403, data: { message: 'no permission' } })
  assert.equal(e403.status, 403)
  assert.equal(e403.body.code, 'forbidden')
  assert.ok(String(e403.body.message).includes('Grape 账号'))
})

test('error：429 → rate_limited（可读提示）', () => {
  const e = toFeedbackError({ status: 429, data: { message: 'too many' } })
  assert.equal(e.status, 429)
  assert.equal(e.body.code, 'rate_limited')
  assert.ok(String(e.body.message).includes('频繁'))
})

test('error：5xx / 网络层失败 → 502 upstream_unavailable，不透出 raw', () => {
  for (const status of [0, 500, 502, 504]) {
    const e = toFeedbackError({ status, data: { message: 'internal stack', raw: 'SECRET-STACK' } })
    assert.equal(e.status, 502)
    assert.equal(e.body.code, 'upstream_unavailable')
    assert.ok(!JSON.stringify(e.body).includes('SECRET-STACK'))
  }
})

test('error：其余 4xx 原状态透传，取上游 message；request_id 可带（body 优先于入参）', () => {
  const e = toFeedbackError({ status: 422, data: { message: '字段不合法', request_id: 'req-1' }, requestId: 'req-2' })
  assert.equal(e.status, 422)
  assert.equal(e.body.code, 'feedback_failed')
  assert.equal(e.body.message, '字段不合法')
  assert.equal(e.body.request_id, 'req-1')

  const eFallback = toFeedbackError({ status: 409, data: {}, requestId: 'req-3' })
  assert.equal(eFallback.body.message, '提交反馈失败（HTTP 409）')
  assert.equal(eFallback.body.request_id, 'req-3')
})

// ───────────────────────── resolveDshVersion（R6：DSH 版本真值） ─────────────────────────

test('dshVersion：DSH_INSTALL_DIR 指向 fixture → 读 package.json 的 version 真值', () => {
  const reads = []
  const v = resolveDshVersion({
    env: { DSH_INSTALL_DIR: '/fixture/dsh-install' },
    readFile: (p) => {
      reads.push(p)
      return JSON.stringify({ name: '@deepseek-ai/dsh', version: '9.9.9-fixture' })
    },
  })
  assert.equal(v, '9.9.9-fixture')
  assert.equal(reads.length, 1)
  assert.ok(reads[0].startsWith('/fixture/dsh-install'))
  assert.ok(reads[0].endsWith('/package.json'))
})

test('dshVersion：INSTALL 读不到（asar）→ 回退 profile 的 dsh-app-boot', () => {
  const env = { DSH_INSTALL_DIR: '/fixture/app.asar/dsh', DSH_PROFILE_DIR: '/fixture/profile' }
  const wanted = '/fixture/profile/node_modules/@deepseek-ai/dsh-app-boot/package.json'
  const reads = []
  const v = resolveDshVersion({
    env,
    readFile: (p) => {
      reads.push(p)
      if (p === wanted) return JSON.stringify({ name: '@deepseek-ai/dsh-app-boot', version: '0.2.2-rc.5' })
      throw new Error('ENOENT')
    },
  })
  assert.equal(v, '0.2.2-rc.5')
  assert.equal(reads[0], '/fixture/app.asar/dsh/package.json')
  assert.ok(reads.includes(wanted))
})

test('dshVersion：全部候选失败 → unknown，不抛错；env 缺失不读盘', () => {
  let called = 0
  const readFile = () => { called += 1; throw new Error('ENOENT') }
  assert.equal(resolveDshVersion({ env: { DSH_INSTALL_DIR: '/a', DSH_PROFILE_DIR: '/p' }, readFile }), 'unknown')
  assert.ok(called > 0)
  called = 0
  assert.equal(resolveDshVersion({ env: {}, readFile }), 'unknown')
  assert.equal(resolveDshVersion({ readFile }), 'unknown')
  assert.equal(called, 0)
})

test('dshVersion：坏 JSON / version 为空 → unknown，不抛错', () => {
  const env = { DSH_INSTALL_DIR: '/fixture/dsh-install' }
  assert.equal(resolveDshVersion({ env, readFile: () => 'not-json{' }), 'unknown')
  assert.equal(resolveDshVersion({ env, readFile: () => JSON.stringify({ version: '   ' }) }), 'unknown')
})

test('dshVersionCandidates：安装目录优先，profile 兜底按固定包顺序', () => {
  const paths = dshVersionCandidates({ DSH_INSTALL_DIR: '/dsh/', DSH_PROFILE_DIR: '/p/' })
  assert.equal(paths[0], '/dsh/package.json')
  assert.equal(paths[1], '/p/node_modules/@deepseek-ai/dsh-app-boot/package.json')
  assert.ok(!paths.some((p) => p.includes('//')))
})

// ───────────────────────── resolveClientChannel（AI Shell / DSH 品牌） ─────────────────────────

test('channel：只认 dsh / aishell，其余（含 auto / 空 / 大小写外的脏值）归一成空串', () => {
  assert.equal(normalizeClientChannel('dsh'), 'dsh')
  assert.equal(normalizeClientChannel(' AISHELL '), 'aishell')
  assert.equal(normalizeClientChannel('auto'), '')
  assert.equal(normalizeClientChannel(''), '')
  assert.equal(normalizeClientChannel(undefined), '')
  assert.equal(normalizeClientChannel(1), '')
})

test('channel：AI Shell 客户端（DSH_HOME=~/.aishell）→ aishell', () => {
  const env = {
    DSH_HOME: 'C:\\Users\\Administrator\\.aishell',
    DSH_PROFILE_DIR: 'C:\\Users\\Administrator\\.aishell\\profiles\\desktop',
    DSH_INSTALL_DIR: 'C:\\Users\\Administrator\\AppData\\Local\\Programs\\AI Shell\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh',
  }
  assert.equal(resolveClientChannel({ env }), 'aishell')
  // 单个信号也够：只看安装目录（用户自定义了 DSH_HOME）
  assert.equal(resolveClientChannel({ env: { DSH_INSTALL_DIR: '/opt/AI Shell/resources/app.asar/dsh' } }), 'aishell')
  // Linux / macOS 的 ~/.aishell 同款
  assert.equal(resolveClientChannel({ env: { DSH_HOME: '/home/u/.aishell' } }), 'aishell')
})

test('channel：DSH 桌面端（Programs/DeepSeek Harness, ~/.dsh）→ dsh', () => {
  const env = {
    DSH_HOME: 'C:\\Users\\Administrator\\.dsh',
    DSH_PROFILE_DIR: 'C:\\Users\\Administrator\\.dsh\\profiles\\desktop',
    DSH_INSTALL_DIR: 'C:\\Users\\Administrator\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\app.asar\\dsh',
  }
  assert.equal(resolveClientChannel({ env }), 'dsh')
  assert.equal(resolveClientChannel({}), 'dsh')
  assert.equal(resolveClientChannel({ env: {} }), 'dsh')
})

test('channel：显式配置优先于环境（auto/空 = 自动识别）', () => {
  const aishellEnv = { DSH_HOME: '/home/u/.aishell' }
  assert.equal(resolveClientChannel({ env: aishellEnv, configured: 'dsh' }), 'dsh')
  assert.equal(resolveClientChannel({ env: { DSH_HOME: '/home/u/.dsh' }, configured: 'aishell' }), 'aishell')
  assert.equal(resolveClientChannel({ env: aishellEnv, configured: 'auto' }), 'aishell')
  assert.equal(resolveClientChannel({ env: aishellEnv, configured: '' }), 'aishell')
})

test('channel：宿主进程没有 DSH_* 环境变量时，按可执行文件路径认出 AI Shell', () => {
  // 真实故障现场（2026-11-30）：插件宿主进程的 env 里没有 DSH_HOME / DSH_INSTALL_DIR ——
  // 那些只注入到工具子进程；只按 env 判断会把 AI Shell 认成 dsh。宿主的可执行文件路径才是进程内证据。
  const aishellHost = [
    'C:\\Users\\Administrator\\AppData\\Local\\Programs\\AI Shell\\AI Shell.exe',
    'C:\\Users\\Administrator\\AppData\\Local\\Programs\\AI Shell\\resources',
  ]
  assert.equal(resolveClientChannel({ env: {}, hostPaths: aishellHost }), 'aishell')
  assert.equal(resolveClientChannel({ hostPaths: aishellHost }), 'aishell')

  const dshHost = ['C:\\Users\\Administrator\\AppData\\Local\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe']
  assert.equal(resolveClientChannel({ env: {}, hostPaths: dshHost }), 'dsh')

  // env 里没有痕迹就继续看进程路径（依次回落，不是二选一）
  assert.equal(resolveClientChannel({ env: { DSH_HOME: '/custom/home' }, hostPaths: aishellHost }), 'aishell')
  // 进程路径也空 → dsh
  assert.equal(resolveClientChannel({ env: {}, hostPaths: [] }), 'dsh')
  assert.equal(resolveClientChannel({ env: {} }, undefined), 'dsh')
})

test('channel：标签 —— AI Shell 版本 / DSH 版本，渠道行走产品名', () => {
  assert.equal(clientVersionLabel('aishell'), 'AI Shell 版本')
  assert.equal(clientVersionLabel('dsh'), 'DSH 版本')
  assert.deepEqual(CLIENT_CHANNEL_LABELS, { dsh: 'DSH', aishell: 'AI Shell' })
})

// ───────────────────────── dshHomeCandidates（读哪个数据目录） ─────────────────────────

test('home：DSH 桌面端仍先读 ~/.dsh，AI Shell 目录只作后备（兼容不变）', () => {
  const dshHost = ['C:\\Users\\Administrator\\AppData\\Local\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe']
  assert.deepEqual(
    dshHomeCandidates({ env: {}, hostPaths: dshHost, homeDir: '/home/u' }),
    ['/home/u/.dsh', '/home/u/.aishell'],
  )
})

test('home：AI Shell 先读 ~/.aishell，~/.dsh 仍是后备（不至于读不到版本）', () => {
  const aishellHost = ['C:\\Users\\Administrator\\AppData\\Local\\Programs\\AI Shell\\AI Shell.exe']
  assert.deepEqual(
    dshHomeCandidates({ env: {}, hostPaths: aishellHost, homeDir: '/home/u' }),
    ['/home/u/.aishell', '/home/u/.dsh'],
  )
  // 没有任何进程线索时按 DSH 老顺序（兜底不变）
  assert.deepEqual(
    dshHomeCandidates({ env: {}, hostPaths: [], homeDir: '/home/u' }),
    ['/home/u/.dsh', '/home/u/.aishell'],
  )
})

test('home：显式 DSH_HOME 永远排第一（应用自己的旋钮不被动）', () => {
  const aishellHost = ['/opt/AI Shell/resources/app.asar/dsh']
  const homes = dshHomeCandidates({ env: { DSH_HOME: '/custom/home' }, hostPaths: aishellHost, homeDir: '/home/u' })
  assert.equal(homes[0], '/custom/home')
  assert.deepEqual(homes.slice(1), ['/home/u/.aishell', '/home/u/.dsh'])
})

test('home：没有 homeDir 时不造路径（只剩显式 DSH_HOME）', () => {
  assert.deepEqual(dshHomeCandidates({ env: {}, hostPaths: [], homeDir: '' }), [])
  assert.deepEqual(dshHomeCandidates({ env: {}, homeDir: null }), [])
  assert.deepEqual(dshHomeCandidates({ pathHome: undefined }), [])
})

test('home：Windows 主目录盘符保留、只补正斜杠，不出现双斜杠', () => {
  const homes = dshHomeCandidates({ env: {}, hostPaths: [], homeDir: 'C:\\Users\\Administrator\\' })
  assert.deepEqual(homes, ['C:\\Users\\Administrator/.dsh', 'C:\\Users\\Administrator/.aishell'])
})