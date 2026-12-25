/**
 * 「新建 issue 后是否进入观察」的结果语义与提示文案（Issue #65）。
 *
 * 症状（Spec 实读证据）：建单流程里 `addPin` 的返回值被**丢弃**，面板再无条件
 * `setNotice('已创建 #N，已加入观察')` —— 满员（`MAX_PINS=8`）时提示与真实行为相反，
 * 属**静默失败**。
 *
 * 测试 seam：`lib/watch-pin.js` 的纯函数（client 侧 `noEmit`，判定必须下沉才能机检）：
 *   · `pinFullNotice` / `watchMessage`：满员提示必须含「已满」+ 处理入口，
 *     任何非成功分支都**不得**出现「已加入观察」；
 *   · `resolveWatchOutcome`：开关关闭 → skipped；满员 → full；脏编号 → invalid。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  PIN_FULL_ACTION,
  pinFullNotice,
  pinFullReason,
  resolveWatchOutcome,
  watchMessage,
  watchNoticePayload,
} from '../lib/watch-pin.js'

const MAX_PINS = 8

/** 「谎称成功」的判定：这些分支的共同错误就是说了「已加入观察」 */
const MUST_NOT_CLAIM_ADDED = ['full', 'skipped', 'invalid']

// ───────────────────────── 满员提示 ─────────────────────────

test('pinFullNotice：含「已满」与总数，且带可点击处理入口', () => {
  const n = pinFullNotice(MAX_PINS)
  assert.match(n.text, /已满/)
  assert.match(n.text, new RegExp(String(MAX_PINS)))
  assert.equal(n.action, PIN_FULL_ACTION, '满员必须给处理入口，不能只是纯文本')
  assert.equal(n.text.includes('已加入观察'), false, '满员不得说「已加入观察」')
})

test('watchMessage：added / exists 才说「已加入观察」/「已在观察中」', () => {
  const added = watchMessage('added', { number: '65', maxPins: MAX_PINS })
  assert.match(added.text, /已创建 #65/)
  assert.match(added.text, /已加入观察/)
  assert.equal(added.action, undefined, '成功分支不需要处理入口')

  const exists = watchMessage('exists', { number: '65', maxPins: MAX_PINS })
  assert.match(exists.text, /已在观察中/)
  assert.equal(exists.action, undefined)
})

test('watchMessage：full → 含「已满」+ 处理入口，且不说「已加入观察」', () => {
  const full = watchMessage('full', { number: '65', maxPins: MAX_PINS })
  assert.match(full.text, /已创建 #65/)
  assert.match(full.text, /已满/)
  assert.equal(full.action, PIN_FULL_ACTION)
  assert.equal(full.text.includes('已加入观察'), false)
  assert.match(full.text, /未自动加入/, '要明确说没加进去')
})

test('watchMessage：skipped → 说明开关已关闭（未自动加入观察）', () => {
  const skipped = watchMessage('skipped', { number: '65', maxPins: MAX_PINS })
  assert.match(skipped.text, /已创建 #65/)
  assert.match(skipped.text, /开关已关闭/)
  assert.equal(skipped.text.includes('已加入观察'), false)
})

test('watchMessage：invalid（脏单号）→ 如实说未加入，不谎称成功', () => {
  const invalid = watchMessage('invalid', { number: 'ABC-?', maxPins: MAX_PINS })
  assert.equal(invalid.text.includes('已加入观察'), false)
  assert.match(invalid.text, /编号不合法/)
})

test('watchMessage：非成功分支一律不带「已加入观察」（穷举，防回归）', () => {
  for (const outcome of MUST_NOT_CLAIM_ADDED) {
    for (const number of ['65', 'IKXR3B', '0']) {
      const n = watchMessage(outcome, { number, maxPins: MAX_PINS })
      assert.equal(
        n.text.includes('已加入观察'), false,
        `${outcome}(${number}) 不得出现「已加入观察」`,
      )
      assert.ok(n.text.length > 0)
    }
  }
})

test('watchMessage：标题非空时带在提示里，便于用户对上号', () => {
  const n = watchMessage('added', { number: '65', maxPins: MAX_PINS, title: '详情查询慢' })
  assert.match(n.text, /详情查询慢/)
})

// ───────────────────────── 结果判定 ─────────────────────────

test('resolveWatchOutcome：开关关闭 → skipped（完全不碰观察列表）', () => {
  assert.equal(resolveWatchOutcome({ autoWatch: false, addPinResult: 'added' }), 'skipped')
  assert.equal(resolveWatchOutcome({ autoWatch: false, addPinResult: 'full' }), 'skipped')
})

test('resolveWatchOutcome：开关开启 → 透传 addPin 结果（含满员与脏编号）', () => {
  const cases = [
    ['added', 'added'],
    ['exists', 'exists'],
    ['full', 'full'],
    ['invalid', 'invalid'],
  ]
  for (const [input, expected] of cases) {
    assert.equal(resolveWatchOutcome({ autoWatch: true, addPinResult: input }), expected, input)
  }
})

test('resolveWatchOutcome：满员后取消一条再建单 → added（不做静默替换，靠用户腾位）', () => {
  // 语义：观察列表现有 7 条 → addPin 返回 added
  assert.equal(resolveWatchOutcome({ autoWatch: true, addPinResult: 'added' }), 'added')
  // 反证：8 条时同一调用返回 full（上限不上调，Spec Out of Scope）
  assert.equal(resolveWatchOutcome({ autoWatch: true, addPinResult: 'full' }), 'full')
})
// ───────────────────────── 文案单源与投递（复审 S2 / R2）─────────────────────────

test('pinFullReason：满员事实只有一个字面量（pinFullNotice 与 watchMessage 同源，S2）', () => {
  const reason = pinFullReason(MAX_PINS)
  assert.match(reason, /已满/)
  assert.match(reason, new RegExp(String(MAX_PINS)))
  assert.ok(pinFullNotice(MAX_PINS).text.startsWith(reason), 'pinFullNotice 必须由 pinFullReason 拼出')
  assert.ok(
    watchMessage('full', { number: '65', maxPins: MAX_PINS }).text.includes(reason),
    'watchMessage 的满员分支必须复用同一句事实（原先两处各写一套字面量）',
  )
})

test('watchNoticePayload：把提示翻成 setNotice 的入参（text/ms/action 一并带走，R2）', () => {
  const full = watchNoticePayload(watchMessage('full', { number: '65', maxPins: MAX_PINS }))
  assert.match(full.text, /已满/)
  assert.equal(full.action, PIN_FULL_ACTION, '满员入口必须随投递参数一路带到 setNotice')
  assert.equal(full.ms, 8000, '带入口的提示给更久，用户要读完再决定点不点')

  const added = watchNoticePayload(watchMessage('added', { number: '65', maxPins: MAX_PINS }))
  assert.equal(added.action, undefined, '成功分支不带入口')
  assert.equal(added.ms, 3500, '普通提示 3.5s')
})
