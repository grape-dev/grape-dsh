/**
 * AI 工具层 issue 详情短 TTL 缓存（Issue #65）。
 *
 * 症状：`grape_get_issue_detail` 每次实调 `issues detail --json-out`（实测 1.0–1.5s），
 * AI 反复查同一条时每次都 spawn 一个 CLI 子进程。
 *
 * 测试 seam：`lib/tool-cache.js` 的 `createToolCache({ttlMs, maxEntries, now})` ——
 * 用**loader 调用计数**证明「30s 内不重复取数 / fresh 强制重取 / LRU 上限」，
 * 不依赖真实 CLI；另在 seam `lib/tools/issues.js` 断言工具参数表新增 `fresh` 契约。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DETAIL_TOOL_CACHE_MAX,
  DETAIL_TOOL_TTL_MS,
  createToolCache,
} from '../lib/tool-cache.js'
import { createIssueTools } from '../lib/tools/issues.js'
// S3：panel-api 不再再导出 configScope（生产零消费），测试直取源模块
import { configScope } from '../lib/cache-scope.js'

const CLI_CONFIG = { bin: 'grape', baseUrl: 'https://grape.example.com', token: 'grape_secret_value', timeout: 30 }

/** 造一个可推进时钟的缓存 + loader 计数 */
function makeCache(startAt = 1_000) {
  const clock = { t: startAt }
  const calls = { n: 0 }
  const cache = createToolCache({
    ttlMs: DETAIL_TOOL_TTL_MS,
    maxEntries: DETAIL_TOOL_CACHE_MAX,
    now: () => clock.t,
  })
  /** 每次 loader 调用都计数并返回可辨识的值 */
  const loader = (tag) => async () => { calls.n += 1; return { tag, at: clock.t, seq: calls.n } }
  return { cache, clock, calls, loader }
}

test('常量：工具层详情短 TTL 30s、LRU 上限 50', () => {
  assert.equal(DETAIL_TOOL_TTL_MS, 30_000)
  assert.equal(DETAIL_TOOL_CACHE_MAX, 50)
})

test('30s 内同 key 二次调用不重复取数（AI 反复查同一条不再 spawn CLI）', async () => {
  const { cache, clock, calls, loader } = makeCache()
  const a = await cache.run('o/r#65', loader('first'))
  clock.t += 25_000
  const b = await cache.run('o/r#65', loader('second'))

  assert.equal(calls.n, 1, '30s 内只能真正取数一次')
  assert.equal(b, a, '二次调用必须拿到同一份缓存结果')
})

test('超过 30s 自动重取（不长期返回过期状态）', async () => {
  const { cache, clock, calls, loader } = makeCache()
  await cache.run('o/r#65', loader('first'))
  clock.t += 30_000
  await cache.run('o/r#65', loader('second'))
  assert.equal(calls.n, 2, '到点必须重新取数')
})

test('fresh:true 强制绕过缓存（逃生阀）并写回新值', async () => {
  const { cache, calls, loader } = makeCache()
  await cache.run('o/r#65', loader('first'))
  const fresh = await cache.run('o/r#65', loader('second'), { fresh: true })
  assert.equal(calls.n, 2, 'fresh 必须强制重取')
  assert.equal(fresh.seq, 2)

  // 重取后的新值进缓存：紧接着的普通调用命中新值（不再回退到旧值）
  const after = await cache.run('o/r#65', loader('third'))
  assert.equal(calls.n, 2, 'fresh 写回后普通调用仍命中缓存')
  assert.equal(after.seq, 2)
})

test('不同 key 互不影响（owner/repo/number 与配置身份共同成键）', async () => {
  const { cache, calls, loader } = makeCache()
  await cache.run('scopeA::o/r#65', loader('a'))
  await cache.run('scopeA::o/r#66', loader('b'))
  await cache.run('scopeB::o/r#65', loader('c'))
  assert.equal(calls.n, 3, '不同 issue / 不同配置身份必须各自取数')
})

test('LRU 上限 50：第 51 条插入时淘汰最久未用的一条，且访问会刷新顺序', async () => {
  const { cache, clock, loader } = makeCache()
  // 先插入 50 条（k0..k49）
  for (let i = 0; i < DETAIL_TOOL_CACHE_MAX; i += 1) {
    clock.t += 1
    await cache.run(`k${i}`, loader(`v${i}`))
  }
  assert.equal(cache.size(), DETAIL_TOOL_CACHE_MAX)

  // 访问 k0 → 它变成「最近使用」，此时 k1 才是最久未用
  clock.t += 1
  const k0 = await cache.run('k0', loader('v0-again'))
  assert.equal(k0.tag, 'v0', 'k0 仍在缓存里')

  // 插入第 51 条 → 淘汰 k1（而不是刚访问过的 k0）
  clock.t += 1
  await cache.run('k50', loader('v50'))
  assert.equal(cache.size(), DETAIL_TOOL_CACHE_MAX, '条数必须稳定在上限')

  const before = cache.snapshot()
  assert.ok(before.includes('k0'), 'k0 因刚被访问而保留')
  assert.equal(before.includes('k1'), false, 'k1 是最久未用，应被淘汰')
  assert.ok(before.includes('k50'))
})

test('失败不缓存：loader 抛错后下一次调用会重试', async () => {
  const { cache, calls } = makeCache()
  let fail = true
  const loader = async () => {
    calls.n += 1
    if (fail) throw new Error('CLI 超时')
    return { ok: true }
  }
  await assert.rejects(() => cache.run('o/r#65', loader), /CLI 超时/)
  fail = false
  const ok = await cache.run('o/r#65', loader)
  assert.deepEqual(ok, { ok: true })
  assert.equal(calls.n, 2, '失败不写缓存，必须能自愈重试')
})

test('同 key 并发只取数一次（在途复用，避免 AI 连点打爆子进程）', async () => {
  const { cache, calls } = makeCache()
  let release
  const gate = new Promise((r) => { release = r })
  const loader = async () => { calls.n += 1; await gate; return { ok: true } }

  const p1 = cache.run('o/r#65', loader)
  const p2 = cache.run('o/r#65', loader)
  release()
  const [a, b] = await Promise.all([p1, p2])
  assert.equal(calls.n, 1, '并发同 key 只应真正取数一次')
  assert.deepEqual(a, b)
})

// ───────────────────────── 工具契约 ─────────────────────────

test('grape_get_issue_detail：参数表新增 fresh，原有 owner/repo/number 不变', () => {
  const tools = createIssueTools(CLI_CONFIG)
  const tool = tools.find((t) => t.name === 'grape_get_issue_detail')
  assert.ok(tool, 'grape_get_issue_detail 必须仍注册（工具名是对外契约）')

  const props = tool.parameters.properties
  assert.deepEqual(props.owner.type, 'string')
  assert.deepEqual(props.repo.type, 'string')
  assert.deepEqual(props.number.type, 'string')
  assert.equal(props.fresh?.type, 'boolean', '必须新增 boolean 参数 fresh（强制绕过短 TTL）')
  assert.match(tool.parameters.properties.fresh.description, /fresh|绕过|重取/)

  // fresh 是可选逃生阀：必填集不能因此改变
  assert.deepEqual(tool.parameters.required, ['owner', 'repo', 'number'])
})

test('configScope：换环境/换账号得到不同指纹，token 不落明文', () => {
  const a = configScope({ baseUrl: 'https://grape.example.com', token: 'tk_a' })
  const b = configScope({ baseUrl: 'https://grape.example.com', token: 'tk_b' })
  const c = configScope({ baseUrl: 'https://other.example.com', token: 'tk_a' })
  assert.equal(a, configScope({ baseUrl: 'https://grape.example.com/', token: 'tk_a' }), '尾部斜杠不改变身份')
  assert.notEqual(a, b, '换 token 必须换 scope')
  assert.notEqual(a, c, '换 baseUrl 必须换 scope')
  assert.equal(a.includes('tk_a'), false, 'token 明文不得进键')
  assert.equal(configScope({}), '')
})
// ───────────────────────── 代际（S6）─────────────────────────

test('fresh 期间旧在途完成不得覆盖新值（S6：注释承诺「刷新在途」必须兑现）', async () => {
  const cache = createToolCache({ ttlMs: DETAIL_TOOL_TTL_MS, now: () => 1_000 })
  let releaseOld
  const oldSlow = () => new Promise((resolve) => { releaseOld = () => resolve({ tag: 'old' }) })

  const oldTask = cache.run('o/r#65', oldSlow)
  // 旧任务还在途时用户/模型显式 fresh：新值先落地
  const fresh = await cache.run('o/r#65', async () => ({ tag: 'new' }), { fresh: true })
  assert.deepEqual(fresh, { tag: 'new' })

  // 旧任务随后完成 —— 它带回的是**更旧**的状态，不得把 fresh 的新值写回去
  releaseOld()
  assert.deepEqual(await oldTask, { tag: 'old' })

  const after = await cache.run('o/r#65', async () => { throw new Error('不该再取数') })
  assert.deepEqual(after, { tag: 'new' }, '缓存里必须仍是 fresh 的新值')
})

test('旧在途完成后不影响后续正常取数（代际只挡旧写回，不清新在途）', async () => {
  const cache = createToolCache({ ttlMs: DETAIL_TOOL_TTL_MS, now: () => 1_000 })
  let releaseFirst
  const first = cache.run('o/r#65', () => new Promise((resolve) => { releaseFirst = () => resolve('first') }))
  releaseFirst()
  assert.equal(await first, 'first')
  assert.equal(await cache.run('o/r#65', async () => 'cached'), 'first', '写入正常后命中缓存')
})
