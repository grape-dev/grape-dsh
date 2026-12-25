/**
 * 「建单后是否加入观察」的接线契约（Issue #65 切片 5/6）。
 *
 * 症状：建单流程丢弃 `addPin` 返回值，面板再**无条件** `setNotice('已创建 #N，已加入观察')`；
 * 满员（`MAX_PINS = 8`）或开关关闭时提示与真实行为相反。
 *
 * 测试 seam 的选取过程（重要，防回归踩坑）：
 *   1. 最初想钉在发布物 `lib/client.js` 的文本上 —— 但它以 `minify: true` 打包（标识符被改写、
 *      中文转成 `\uXXXX`），文本断言既脆弱又假绿，**不可用**；
 *   2. 于是把判定与编排下沉为纯函数 `planAutoWatch`（可注入假 `addPin`），
 *      直接断言「开关是否真的调了 addPin」「watch 结果」「提示是否会说谎」。
 *      client 侧只保留「读开关 + 传真实 addPin + 渲染提示」三行接线，由 typecheck 兜住签名。
 *
 * 另保留一条**解码后**的 bundle 断言：提示文案必须真的进了发布物
 * （`lib/client.js` 中文为 `\uXXXX` 转义，故先反转义再匹配）。
 */
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { planAutoWatch, PIN_FULL_ACTION } from '../lib/watch-pin.js'

const MAX_PINS = 8
const ISSUE = { owner: 'grape-dev', repo: 'grape-dsh', number: '65', title: '详情查询慢' }

/** 假 addPin：记录是否被调用 + 返回预置结果（模拟观察列表的实际状态） */
function fakeAddPin(result) {
  const seen = { calls: 0, input: null }
  const fn = (input) => { seen.calls += 1; seen.input = input; return result }
  return { fn, seen }
}

// ───────────────────────── 开关 ─────────────────────────

test('开关关闭 → 不调用 addPin，watch=skipped（观察列表数量不变）', () => {
  const { fn, seen } = fakeAddPin('added')
  const plan = planAutoWatch({ autoWatchEnabled: false, issue: ISSUE, addPin: fn, maxPins: MAX_PINS })

  assert.equal(seen.calls, 0, '开关关闭时绝不能碰观察列表')
  assert.equal(plan.addPinCalled, false)
  assert.equal(plan.watch, 'skipped')
  assert.match(plan.notice.text, /开关已关闭/)
  assert.equal(plan.notice.text.includes('已加入观察'), false)
})

test('开关未配置（undefined）→ 按 true 处理（旧配置无需迁移）', () => {
  const { fn, seen } = fakeAddPin('added')
  const plan = planAutoWatch({ autoWatchEnabled: undefined, issue: ISSUE, addPin: fn, maxPins: MAX_PINS })
  assert.equal(seen.calls, 1, '缺省视为开启')
  assert.equal(plan.watch, 'added')
})

test('开关开启 → 调用 addPin 并把入参原样传下去', () => {
  const { fn, seen } = fakeAddPin('added')
  const plan = planAutoWatch({
    autoWatchEnabled: true,
    issue: { ...ISSUE, platform: 'gitcode' },
    addPin: fn,
    maxPins: MAX_PINS,
  })
  assert.equal(seen.calls, 1)
  assert.deepEqual(seen.input, {
    owner: 'grape-dev', repo: 'grape-dsh', number: '65', title: '详情查询慢', platform: 'gitcode',
  })
  assert.equal(plan.watch, 'added')
  assert.match(plan.notice.text, /已加入观察/)
})

// ───────────────────────── 满员与腾位 ─────────────────────────

test('满员 → watch=full、提示含「已满」+ 处理入口，且不说「已加入观察」', () => {
  const { fn } = fakeAddPin('full')
  const plan = planAutoWatch({ autoWatchEnabled: true, issue: ISSUE, addPin: fn, maxPins: MAX_PINS })

  assert.equal(plan.watch, 'full')
  assert.match(plan.notice.text, /已满/)
  assert.equal(plan.notice.action, PIN_FULL_ACTION, '满员必须给处理入口')
  assert.equal(plan.notice.text.includes('已加入观察'), false, '满员禁止出现「已加入观察」')
})

test('满员后取消一条再建单 → watch=added（同一决策点，状态变了结果就对）', () => {
  // 8 条时：full
  const full = planAutoWatch({ autoWatchEnabled: true, issue: ISSUE, addPin: fakeAddPin('full').fn, maxPins: MAX_PINS })
  assert.equal(full.watch, 'full')

  // 用户取消一条后（列表现有 7 条）同一调用返回 added
  const afterCancel = planAutoWatch({ autoWatchEnabled: true, issue: ISSUE, addPin: fakeAddPin('added').fn, maxPins: MAX_PINS })
  assert.equal(afterCancel.watch, 'added')
  assert.equal(afterCancel.notice.action, undefined, '成功分支不再需要处理入口')
})

test('已在观察中（exists）→ 幂等：提示「已在观察中」，不说重复加入', () => {
  const { fn } = fakeAddPin('exists')
  const plan = planAutoWatch({ autoWatchEnabled: true, issue: ISSUE, addPin: fn, maxPins: MAX_PINS })
  assert.equal(plan.watch, 'exists')
  assert.match(plan.notice.text, /已在观察中/)
})

test('脏单号（addPin 返回 invalid）→ watch=invalid，如实说未加入', () => {
  const { fn } = fakeAddPin('invalid')
  const plan = planAutoWatch({
    autoWatchEnabled: true,
    issue: { owner: 'o', repo: 'r', number: 'ABC-?' },
    addPin: fn,
    maxPins: MAX_PINS,
  })
  assert.equal(plan.watch, 'invalid')
  assert.equal(plan.notice.text.includes('已加入观察'), false)
  assert.match(plan.notice.text, /编号不合法/)
})

// ───────────────────────── 发布物（解码后）─────────────────────────

/** `lib/client.js` 中文被转义成 `\uXXXX`（esbuild 默认 charset=ascii），先反转义 */
function decodedBundle() {
  const raw = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  return raw.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
}

test('提示文案真的进了发布物：含「未自动加入观察」与「开关已关闭」', () => {
  const bundle = decodedBundle()
  assert.ok(bundle.includes('未自动加入观察'), '满员/跳过的原因说明必须随提示发出')
  assert.ok(bundle.includes('开关已关闭'), '开关关闭分支的提示必须进交付物')
  assert.ok(bundle.includes('观察列表已满'), '满员文案必须进交付物')
})
// ───────────────────────── 接线（R2：接管路径也不得丢处理入口）─────────────────────────

const REPO_ROOT = new URL('..', import.meta.url)

/** 读 client 源码（client 是 noEmit + esbuild bundle，接线只能按源码 seam 钉） */
function clientSource(rel) {
  return readFileSync(new URL(rel, REPO_ROOT), 'utf8')
}

test('「创建并接管」路径复用单一决策点 planAutoWatch（R2：不再自建一套编排）', () => {
  const source = clientSource('src/client/create-issue-flow.ts')
  assert.match(source, /planAutoWatch/, '接管路径必须走 planAutoWatch（与另两条建单路径同一决策点）')
  assert.doesNotMatch(source, /resolveWatchOutcome\s*\(/, '不得再自建 resolveWatchOutcome 编排')
  assert.doesNotMatch(source, /watchMessage\s*\(/, '不得再自建 watchMessage 文案编排')
})

test('「创建并接管」路径把 action 透传到 setNotice（R2：满员入口不得丢）', () => {
  const source = clientSource('src/client/create-issue-flow.ts')
  assert.match(
    source,
    /setNotice:\s*\(text: string,\s*ms\?: number,\s*action\?: WatchAction\)/,
    'hook 签名必须带上 action 形参（旧声明 `(text, ms?)` 会静默丢掉处理入口）',
  )
  assert.match(source, /watchNoticePayload/, '投递参数必须由 watchNoticePayload 统一生成')
  assert.match(source, /setNotice\([^)]*\.action\)/, 'setNotice 调用必须把 action 作为第三个参数传下去')
  assert.doesNotMatch(source, /setNotice\(message,\s*20000\)/, '不得再硬编码时长且丢掉 action')
})

test('「创建并接管」路径的返回值带 watch，面板可消费（R2 接线不断）', () => {
  const flow = clientSource('src/client/create-issue-flow.ts')
  const panel = clientSource('src/client/GrapeBrowsePanel.tsx')
  assert.match(flow, /watch: WatchOutcome/, '结果类型必须带 watch 字段')
  assert.match(flow, /return \{ created: true, number, message, tookOver: false, watch \}/, '超时分支也要带 watch')
  assert.match(panel, /r\.watch/, '面板必须消费 r.watch（否则返回值仍是死字段）')
})

test('自动观察入口复用 grape-theme 的 entry id 常量（S1：不再第三份字面量）', () => {
  const source = clientSource('src/client/auto-watch.ts')
  assert.match(source, /GRAPE_ENTRY_ID/, '必须 import 既有常量')
  assert.doesNotMatch(source, /'grape-tools'/, "不得再硬编码 'grape-tools'")
})
