/**
 * 事件列表 store 接线：在途刷新补投（Issue #65 复审 O3 / 第 2 轮 N3）。
 *
 * 症状：首屏取数在途时用户点「刷新」，`ensureEvents` 在 `eventsInflight` 分支直接 return，
 * 刷新意图被静默吞掉（用户以为刷新了，其实没有）。修复方向：在途时把意图记进
 * `eventsPendingRefresh`，取数结束后**补投一次** force 刷新。
 *
 * 测试 seam 的选取（与 `create-watch-wiring.test.mjs` 同一套路）：
 *   · `src/client/**` 走 `tsconfig.client.json` 的 `noEmit`，只由 esbuild 打成 `lib/client.js`，
 *     且以 minify 发布（标识符被改写、中文转 `\uXXXX`）→ 无法 `node --test` 直取，文本断言发布物既脆弱又假绿；
 *   · 该行为的判定（`shouldRefetchEvents` / `eventsFetchPlan` / `nextEventsState`）已在
 *     `test/event-page.test.mjs` 按纯函数覆盖；剩下的只是 store 侧的**接线**（何时记意图、何时补投），
 *     因此按源码 seam 钉：抽取块体后断言语句内容与**顺序**，而不是全文件 includes 的弱断言。
 */
import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const SOURCE = readFileSync(new URL('../src/client/browse-store.ts', import.meta.url), 'utf8')

/** 从 `open`（指向一个 `{`）起按花括号配对取回块体（不含外层花括号） */
function blockAt(source, open) {
  assert.equal(source[open], '{', 'blockAt 的起点必须是 `{`')
  let depth = 0
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(open + 1, i)
    }
  }
  assert.fail('块体未闭合')
}

/** 含 `marker` 的 `} finally {` 块体（文件里另有 3 个 finally，必须先定位 marker 再回溯） */
function finallyBlockContaining(source, marker) {
  const at = source.indexOf(marker)
  assert.notEqual(at, -1, `源码中找不到标记：${marker}`)
  const finallyAt = source.lastIndexOf('} finally {', at)
  assert.notEqual(finallyAt, -1, `标记不在任何 finally 块内：${marker}`)
  return blockAt(source, source.indexOf('{', finallyAt))
}

test('O3：pending 意图集合是模块级单例，与 eventsInflight 同键（按 issue 维度）', () => {
  assert.match(
    SOURCE,
    /const eventsPendingRefresh = new Set<string>\(\)/,
    '必须有模块级 pending 集合（放在函数内会在重入时丢意图）',
  )
  // 键必须在进入在途分支之前由 eventsKey 统一生成，避免 pending 与 inflight 用不同键前缀
  const keyAt = SOURCE.indexOf('const key = eventsKey(owner, repo, number)')
  const inflightAt = SOURCE.indexOf('if (eventsInflight.has(key))')
  assert.notEqual(keyAt, -1, 'ensureEvents 必须用 eventsKey 生成键')
  assert.ok(keyAt < inflightAt, '键必须在在途判定之前生成（pending/inflight 同键）')
})

test('O3：在途时点刷新 → 记入 pending 而不是静默 return（不再吞掉用户意图）', () => {
  const inflightAt = SOURCE.indexOf('if (eventsInflight.has(key)) {')
  assert.notEqual(inflightAt, -1, 'ensureEvents 必须有在途分支')
  const inflight = blockAt(SOURCE, SOURCE.indexOf('{', inflightAt))

  // 只允许一处 add，且必须挂在 `if (trigger === 'refresh')` 上（同一行条件语句）
  const addLines = inflight.split('\n').filter((line) => line.includes('eventsPendingRefresh.add('))
  assert.equal(addLines.length, 1, '在途分支必须且只能记一次 refresh 意图')
  assert.match(
    addLines[0],
    /if \(trigger === 'refresh'\) eventsPendingRefresh\.add\(key\)/,
    '排队必须限定 refresh（open/load-more 仍按原语义丢弃，不堆积取数）',
  )

  assert.ok(
    inflight.indexOf('eventsPendingRefresh.add(key)') < inflight.indexOf('return'),
    '记意图必须在 return 之前（否则永远记不上）',
  )
})

test('O3：取数结束后按 pending 闸补投一次 force 刷新（delete 作闸，不重复补投）', () => {
  const finallyBlock = finallyBlockContaining(SOURCE, 'eventsPendingRefresh.delete(key)')

  const gateAt = finallyBlock.indexOf('if (eventsPendingRefresh.delete(key))')
  assert.notEqual(gateAt, -1, 'finally 必须用 delete 的返回值作闸（一次消费即清除）')

  const replayAt = finallyBlock.indexOf("ensureEvents(owner, repo, number, 'refresh')")
  assert.notEqual(replayAt, -1, '补投必须走 refresh 触发（force 只属于显式刷新）')
  assert.ok(replayAt > gateAt, '补投必须发生在 delete 闸之后（否则会补投未排队的 issue）')

  // 补投前必须先摘掉在途标记，否则 ensureEvents 会再次命中 eventsInflight 分支而自我 return
  const inflightClearAt = finallyBlock.indexOf('eventsInflight.delete(key)')
  assert.notEqual(inflightClearAt, -1, 'finally 必须清除在途标记')
  assert.ok(inflightClearAt < replayAt, '在途标记必须先摘掉，补投才不会被自己的在途判断拦下')

  assert.doesNotMatch(finallyBlock, /eventsPendingRefresh\.clear\(\)/, '不得整表清空（会丢掉其他 issue 的意图）')
  assert.doesNotMatch(finallyBlock, /setInterval|setTimeout/, '补投不得靠定时器（时序不可测、会叠加轮询成本）')
})