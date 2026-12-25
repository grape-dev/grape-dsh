/**
 * Issue #89 0.7.1-next.0 发布披露/口径自检：CHANGELOG 本版披露节、README 与中文 README next 口径、
 * RELEASE-RECORD next 段现行口径，以及与历史 0.7.0 披露节（A/C/B/token）同步核验。
 *
 * 0.7.0 口径（D2=a / D8=a）：token 通道身份可关联、未配 token 宿主丢样本；
 * 默认开 + GRAPE_TELEMETRY=0 一票关；tool.invoke / 心跳两字段 / 通道头。
 * 0.7.1-next.0 口径：承载 #88 renderDashboard 嵌套对象字段渲染修复，走 next 预发通道，
 * `latest` 保持 `0.7.0` 不动（与 Issue #89 发版单口径同步，防断言停留在上一版）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const read = (rel) => readFileSync(join(root, rel), 'utf8')

test('CHANGELOG.md 存在并登记 0.7.1-next.0（含 #88 renderDashboard 与 next 待发布口径）及历史 0.7.0 披露口径', () => {
  const file = join(root, 'CHANGELOG.md')
  assert.ok(existsSync(file), '应新增 CHANGELOG.md')
  const text = read('CHANGELOG.md')
  // 本版（Issue #89）：0.7.1-next.0 next 预发披露节
  const current = text.slice(text.indexOf('## [0.7.1-next.0]'), text.indexOf('## [0.7.0]'))
  assert.ok(current.length > 0, 'CHANGELOG.md 应登记 [0.7.1-next.0] 披露节且位于 [0.7.0] 之前')
  assert.match(current, /renderDashboard/, '0.7.1-next.0 披露节应说明 #88 renderDashboard 修复')
  assert.match(current, /#88/, '0.7.1-next.0 披露节应引用 Issue #88')
  assert.match(current, /嵌套对象字段/, '0.7.1-next.0 披露节应说明嵌套对象字段渲染修复')
  assert.match(current, /`next`\s*预发通道/, '0.7.1-next.0 披露节应说明走 next 预发通道')
  assert.match(current, /`latest`\s*保持\s*`0\.7\.0`\s*不动/, '0.7.1-next.0 披露节应写明 latest 保持 0.7.0 不动')
  assert.match(current, /待发布/, '0.7.1-next.0 披露节应标注待发布')

  // 历史 0.7.0 披露节（A/C/B 与披露口径）仍须在场
  assert.match(text, /0\.7\.0/)
  for (const token of ['tool.invoke', 'local_tool_invokes', 'local_tool_dropped', 'x-grape-app', 'GRAPE_TELEMETRY=0']) {
    assert.ok(text.includes(token), `CHANGELOG 应披露 ${token}`)
  }
  assert.match(text, /token/i, '应披露 token 通道身份可关联/未配 token 丢样本口径')
})

test('README.md / docs/README.zh.md 同步 0.7.1-next.0 next 口径与 latest 0.7.0 不动', () => {
  const en = read('README.md')
  assert.ok(en.includes('0.7.1-next.0'), 'README 应披露 0.7.1-next.0（Issue #89）')
  assert.ok(en.includes('#88') && en.includes('renderDashboard'), 'README 应说明 0.7.1-next.0 承载 #88 renderDashboard 修复')
  assert.match(en, /`?next`?\s*预发通道/, 'README 应说明 0.7.1-next.0 走 next 预发通道')
  assert.match(en, /`latest`\s*保持\s*`?0\.7\.0`?\s*不动/, 'README 应写明 latest 保持 0.7.0 不动')
  assert.match(en, /`latest`\s*已推进至\s*`?0\.7\.0`?/, 'README 应保留 0.7.0 已推进 latest 的历史口径')

  const zh = read('docs/README.zh.md')
  assert.ok(zh.includes('0.7.1-next.0'), '中文 README 应披露 0.7.1-next.0（Issue #89）')
  assert.ok(zh.includes('#88') && zh.includes('renderDashboard'), '中文 README 应说明 0.7.1-next.0 承载 #88 renderDashboard 修复')
  assert.match(zh, /`latest`\s*当前为稳定版\s*`?0\.7\.0`?/, '中文 README 应写明 latest 当前为稳定版 0.7.0')
  assert.match(zh, /`next`\s*预发通道/, '中文 README 应说明走 next 预发通道')
  assert.match(zh, /`latest`\s*保持\s*`?0\.7\.0`?\s*不动/, '中文 README 应写明 latest 保持 0.7.0 不动')
})

test('RELEASE-RECORD next 预发通道节引言：历史/当前口径一致，无旧 latest/0.6.0 残留', () => {
  const record = read('docs/RELEASE-RECORD.md')
  const start = record.indexOf('### next 预发通道条目')
  assert.ok(start >= 0, 'RELEASE-RECORD 应包含 next 预发通道条目节')
  const end = record.indexOf('| 日期 |', start)
  const intro = record.slice(start, end > start ? end : record.length)

  // 现行口径：current latest=0.7.0，本轮 next 从 0.7.1-next.0 起
  assert.match(intro, /`?latest`?\s*=`?0\.7\.0`?|`latest`\s*已推进至\s*`?0\.7\.0`?/, '引言须写明 current latest=0.7.0')
  assert.ok(intro.includes('0.7.1-next.0'), '引言须写明本轮 next 从 0.7.1-next.0 起')
  assert.match(intro, /历史/, '引言须把 0.6.0 转正标为历史口径')

  // 旧口径残留防线：不得再写「latest 已推进至 0.6.0」或「0.6.0 稳定版真值行见」
  assert.doesNotMatch(intro, /`?latest`?\s*已推进至\s*`?0\.6\.0`?/, '引言不得残留「latest 已推进至 0.6.0」旧口径')
  assert.doesNotMatch(intro, /`?0\.6\.0`?\s*稳定版真值行/, '引言不得残留「0.6.0 稳定版真值行见」旧口径')
})

test('README.md 披露节：D2=a 代价句 + D8=a 默认开与 GRAPE_TELEMETRY=0 一票关', () => {
  const text = read('README.md')
  assert.match(text, /tool\.invoke/, 'README 应披露宿主工具事件 tool.invoke')
  assert.ok(text.includes('local_tool_invokes') && text.includes('local_tool_dropped'), 'README 应披露心跳两字段')
  assert.ok(text.includes('x-grape-app'), 'README 应披露通道头 x-grape-app')
  assert.ok(text.includes('GRAPE_TELEMETRY=0'), 'README 应披露 GRAPE_TELEMETRY=0 一票关')
  assert.match(text, /未配\s*token|无\s*token|未配置\s*token|no token/i, 'README 应披露未配 token 宿主丢样本')
  assert.match(text, /关联|associat/i, 'README 应披露 token 通道身份可关联的代价')
  assert.match(text, /默认(开启|开)|enabled by default/i, 'README 应披露默认开')
})

test('package.json / package-lock.json 版本同源且 CHANGELOG.md 随包 files[]', () => {
  const pkg = JSON.parse(read('package.json'))
  const lock = JSON.parse(read('package-lock.json'))
  assert.equal(lock.version, pkg.version, 'package-lock.json.version 应与 package.json.version 一致')
  assert.equal(lock.packages?.['']?.version, pkg.version, 'package-lock.json.packages[""] 版本应与 package.json 一致')
  assert.ok((pkg.files || []).includes('README.md'))
  assert.ok((pkg.files || []).includes('CHANGELOG.md'), 'CHANGELOG.md 应在 package.json files[] 随包')
})
