/**
 * 版本更新闸门：纯逻辑单测。
 *
 * 测试 seam：`src/version-gate.ts` 零 IO、零依赖，判定全在里面，
 * 所以这里只喂版本串与门限值，不碰网络也不碰配置。
 *
 * 重点覆盖"绝不把用户关在门外"的三条兜底：
 *   · installed 非法 → ok（unknown_installed）
 *   · 门限值非法   → 该档不设限
 *   · 等于阈值     → 放行
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  parseVersion,
  compareVersion,
  decideGate,
  pickServiceGate,
  gateBlockedMessage,
  upgradeTarget,
} from '../lib/version-gate.js'

// ==================== parseVersion ====================

test('parseVersion: 常规三段', () => {
  assert.deepEqual(parseVersion('1.1.9'), [1, 1, 9])
  assert.deepEqual(parseVersion('0.5.5'), [0, 5, 5])
})

test('parseVersion: 缺段补零', () => {
  assert.deepEqual(parseVersion('1.1'), [1, 1, 0])
  assert.deepEqual(parseVersion('1'), [1, 0, 0])
})

test('parseVersion: 前缀 v 与预发布/构建元数据', () => {
  assert.deepEqual(parseVersion('v0.5.5'), [0, 5, 5])
  assert.deepEqual(parseVersion('V1.2.3'), [1, 2, 3])
  assert.deepEqual(parseVersion('0.5.5-rc1'), [0, 5, 5])
  assert.deepEqual(parseVersion('0.5.5+track2'), [0, 5, 5])
  assert.deepEqual(parseVersion('1.1.9-rc1+build.7'), [1, 1, 9])
})

test('parseVersion: 超过三段只取前三段', () => {
  assert.deepEqual(parseVersion('0.5.5.1'), [0, 5, 5])
  // 第四段及以后是垃圾也照样忽略——判定只看前三段
  assert.deepEqual(parseVersion('1.1.9.2.3x'), [1, 1, 9])
})

test('parseVersion: 非法输入一律 null', () => {
  for (const bad of ['', '   ', 'abc', '1.x.9', 'v', '-rc1', '+meta', null, undefined, {}]) {
    assert.equal(parseVersion(bad), null, `应判非法: ${JSON.stringify(bad)}`)
  }
})

// ==================== compareVersion ====================

test('compareVersion: 相等/大于/小于', () => {
  assert.equal(compareVersion('1.1.9', '1.1.9'), 0)
  assert.equal(compareVersion('1.2.0', '1.1.9'), 1)
  assert.equal(compareVersion('1.1.8', '1.1.9'), -1)
})

test('compareVersion: 缺段与元数据按同一口径比较', () => {
  assert.equal(compareVersion('1.1', '1.1.0'), 0)
  assert.equal(compareVersion('0.5.5+track2', '0.5.5'), 0)
  assert.equal(compareVersion('0.5.5-rc1', '0.5.5'), 0)
})

test('compareVersion: 任一侧非法 → null', () => {
  assert.equal(compareVersion('abc', '1.0.0'), null)
  assert.equal(compareVersion('1.0.0', ''), null)
  assert.equal(compareVersion(null, '1.0.0'), null)
})

// ==================== decideGate ====================

test('decideGate: 两档空串 → ok', () => {
  const r = decideGate({ installed: '0.5.5', recommendMin: '', requiredMin: '' })
  assert.equal(r.level, 'ok')
  assert.equal(r.reason, 'ok')
})

test('decideGate: 仅 recommend 命中', () => {
  const r = decideGate({ installed: '0.5.5', recommendMin: '0.5.6', requiredMin: '' })
  assert.equal(r.level, 'recommend')
  assert.equal(r.reason, 'recommend')
})

test('decideGate: 仅 required 命中', () => {
  const r = decideGate({ installed: '0.5.5', recommendMin: '', requiredMin: '0.6.0' })
  assert.equal(r.level, 'required')
  assert.equal(r.reason, 'required')
})

test('decideGate: 两档同时命中 → 只按 required', () => {
  const r = decideGate({ installed: '0.5.5', recommendMin: '0.5.6', requiredMin: '0.6.0' })
  assert.equal(r.level, 'required')
})

test('decideGate: 等于阈值放行', () => {
  assert.equal(decideGate({ installed: '0.6.0', requiredMin: '0.6.0' }).level, 'ok')
  assert.equal(decideGate({ installed: '0.6.0', recommendMin: '0.6.0' }).level, 'ok')
  // 已高于门限当然也放行
  assert.equal(decideGate({ installed: '0.6.1', requiredMin: '0.6.0' }).level, 'ok')
})

test('decideGate: installed 非法 → ok + unknown_installed（不自锁）', () => {
  const r = decideGate({ installed: 'abc', recommendMin: '9.9.9', requiredMin: '9.9.9' })
  assert.equal(r.level, 'ok')
  assert.equal(r.reason, 'unknown_installed')
})

test('decideGate: 门限值非法 → 该档不设限', () => {
  assert.equal(decideGate({ installed: '0.5.5', requiredMin: 'abc' }).level, 'ok')
  assert.equal(decideGate({ installed: '0.5.5', recommendMin: 'x.y.z' }).level, 'ok')
  // required 非法但 recommend 合法：只按 recommend 判
  const r = decideGate({ installed: '0.5.5', recommendMin: '0.5.6', requiredMin: 'abc' })
  assert.equal(r.level, 'recommend')
})

test('decideGate: installed 带元数据时按三段比较', () => {
  assert.equal(decideGate({ installed: '0.5.6+track5', requiredMin: '0.5.6' }).level, 'ok')
  assert.equal(decideGate({ installed: '0.5.5+track5', requiredMin: '0.5.6' }).level, 'required')
})

// ==================== pickServiceGate ====================

test('pickServiceGate: 正常响应取 grape-dsh 一档', () => {
  const data = {
    services: {
      'grape-dsh': { recommend_min_version: '1.1.9', required_min_version: '2.0.0' },
      'grape-kit': { recommend_min_version: '', required_min_version: '2.0.1' },
    },
  }
  assert.deepEqual(pickServiceGate(data), { recommendMin: '1.1.9', requiredMin: '2.0.0' })
  assert.deepEqual(pickServiceGate(data, 'grape-kit'), { recommendMin: '', requiredMin: '2.0.1' })
})

test('pickServiceGate: 缺键 / 非对象 / 空响应 → 全空串（不抛）', () => {
  assert.deepEqual(pickServiceGate(null), { recommendMin: '', requiredMin: '' })
  assert.deepEqual(pickServiceGate({}), { recommendMin: '', requiredMin: '' })
  assert.deepEqual(pickServiceGate({ services: 'oops' }), { recommendMin: '', requiredMin: '' })
  assert.deepEqual(pickServiceGate({ services: {} }, 'grape-dsh'), { recommendMin: '', requiredMin: '' })
  assert.deepEqual(pickServiceGate({ services: { 'grape-dsh': null } }), { recommendMin: '', requiredMin: '' })
})

test('pickServiceGate: 值类型容错（数字/ null / 对象）', () => {
  const data = { services: { 'grape-dsh': { recommend_min_version: 110, required_min_version: null } } }
  assert.deepEqual(pickServiceGate(data), { recommendMin: '110', requiredMin: '' })
  const bad = { services: { 'grape-dsh': { recommend_min_version: { x: 1 }, required_min_version: [] } } }
  assert.deepEqual(pickServiceGate(bad), { recommendMin: '', requiredMin: '' })
  // 首尾空白要裁掉
  const ws = { services: { 'grape-dsh': { recommend_min_version: ' 1.0.0 ', required_min_version: '' } } }
  assert.equal(pickServiceGate(ws).recommendMin, '1.0.0')
})

// ==================== gateBlockedMessage ====================

test('gateBlockedMessage: 含前缀、当前版本与目标版本', () => {
  const msg = gateBlockedMessage({ installed: '0.5.5', targetMin: '0.6.0', cli: 'aishell', profile: 'desktop' })
  assert.ok(msg.startsWith('[grape-dsh]'), msg)
  assert.ok(msg.includes('0.5.5'), msg)
  assert.ok(msg.includes('0.6.0'), msg)
  assert.ok(msg.includes('重启客户端'), msg)
})

test('gateBlockedMessage: 缺 installed 时用 unknown，不产出 undefined', () => {
  const msg = gateBlockedMessage({ installed: '', targetMin: '0.6.0' })
  assert.ok(msg.includes('unknown'), msg)
  assert.ok(!msg.includes('undefined'), msg)
})


// ==================== 进位（0.5.9 vs 0.5.10）====================
//
// 这一组用例唯一的职责：钉死"逐段按数字比"。
// 若有人把实现改成字符串比较，`"0.5.9" > "0.5.10"` 会让下面三条立刻失败。

test('进位：0.5.10 大于 0.5.9（不是字符串比较）', () => {
  assert.equal(compareVersion('0.5.10', '0.5.9'), 1)
  assert.equal(compareVersion('0.5.9', '0.5.10'), -1)
  assert.equal(compareVersion('0.5.10', '0.5.10'), 0)
})

test('进位：recommend=0.5.10 对 0.5.9 判定为 recommend', () => {
  assert.equal(decideGate({ installed: '0.5.9', recommendMin: '0.5.10' }).level, 'recommend')
})

test('进位：等于阈值放行（0.5.10 vs 0.5.10）', () => {
  assert.equal(decideGate({ installed: '0.5.10', recommendMin: '0.5.10' }).level, 'ok')
  assert.equal(decideGate({ installed: '0.5.10', requiredMin: '0.5.10' }).level, 'ok')
})

// ==================== upgradeTarget（max(required, recommend)）====================
//
// 目的：required 命中时不要把用户引导到一个"升完还会被 recommend 追一次"的低版本。

test('upgradeTarget: required 命中且 recommend 更高 → 取 recommend', () => {
  assert.equal(upgradeTarget({ level: 'required', requiredMin: '0.5.6', recommendMin: '0.5.9' }), '0.5.9')
})

test('upgradeTarget: recommend 低于 required → 仍取 required', () => {
  assert.equal(upgradeTarget({ level: 'required', requiredMin: '0.5.9', recommendMin: '0.5.6' }), '0.5.9')
})

test('upgradeTarget: 进位场景取其中较大（0.5.9 vs 0.5.10）', () => {
  assert.equal(upgradeTarget({ level: 'required', requiredMin: '0.5.9', recommendMin: '0.5.10' }), '0.5.10')
  assert.equal(upgradeTarget({ level: 'required', requiredMin: '0.5.10', recommendMin: '0.5.9' }), '0.5.10')
})

test('upgradeTarget: recommend 档只用推荐值', () => {
  assert.equal(upgradeTarget({ level: 'recommend', requiredMin: '0.5.6', recommendMin: '0.5.9' }), '0.5.9')
})

test('upgradeTarget: 只有一档有效时用有效的那档；都空则空串', () => {
  assert.equal(upgradeTarget({ level: 'required', requiredMin: '0.5.6' }), '0.5.6')
  assert.equal(upgradeTarget({ level: 'required', requiredMin: '', recommendMin: '0.5.9' }), '0.5.9')
  assert.equal(upgradeTarget({ level: 'required' }), '')
})

test('gateBlockedMessage: 用 targetMin 且给出可执行命令（不是 pnpm add）', () => {
  const msg = gateBlockedMessage({ installed: '0.5.5', targetMin: '0.5.9', cli: 'aishell', profile: 'desktop' })
  assert.ok(msg.includes('0.5.9'), msg)
  assert.ok(msg.includes('aishell plugin --profile desktop add @grape-dev/grape-dsh@0.5.9'), msg)
  assert.ok(!msg.includes('pnpm add'), msg)
})
