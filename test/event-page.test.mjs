/**
 * 事件明细分页/状态的纯函数契约（Issue #65）。
 *
 * 测试 seam：`lib/event-page.js` —— 浏览面板与宿主 `/events` 路由共用同一份判定，
 * 所以这里测的是**行为口径**，不测 client 组件的渲染细节：
 *   · 首屏只取首页 50（与总事件数无关，不等全量）；
 *   · 打开详情**不 force**、只有显式刷新才 force；
 *   · 「加载全部」按已加载条数作 offset 续取；
 *   · 多页合并按 seq 去重且保持升序；
 *   · 取数失败**保留旧数据**并标 stale（原实现会把列表清空）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  EVENTS_MAX_LIMIT,
  EVENTS_PAGE_SIZE,
  EVENTS_REUSE_MS,
  EVENTS_STALE_MS,
  eventPageOf,
  eventsFailureState,
  eventsFetchPlan,
  eventsFreshness,
  eventsOf,
  nextEventsState,
  shouldRefetchEvents,
  mergeEventPages,
  paginateEventsEnvelope,
  sliceEvents,
} from '../lib/event-page.js'

/** 造 n 条事件（seq 从 100 起） */
function makeEvents(n, from = 100) {
  return Array.from({ length: n }, (_, i) => ({ seq: from + i, event_type: 'agent_started' }))
}

// ───────────────────────── 切片 ─────────────────────────

test('sliceEvents：首页固定 50，与总事件数无关（6 条与 300 条都只回一页）', () => {
  assert.equal(EVENTS_PAGE_SIZE, 50)
  assert.equal(sliceEvents(makeEvents(6), { limit: EVENTS_PAGE_SIZE, offset: 0 }).items.length, 6)
  const big = sliceEvents(makeEvents(300), { limit: EVENTS_PAGE_SIZE, offset: 0 })
  assert.equal(big.items.length, 50, '事件再多，首屏也只给 50 条')
  assert.deepEqual(big.meta, { limit: 50, offset: 0, total: 300, hasMore: true })
})

test('sliceEvents：中段页与末页 hasMore 判定', () => {
  const events = makeEvents(120)
  const mid = sliceEvents(events, { limit: 50, offset: 50 })
  assert.deepEqual(mid.items.map((e) => e.seq), events.slice(50, 100).map((e) => e.seq))
  assert.deepEqual(mid.meta, { limit: 50, offset: 50, total: 120, hasMore: true })

  const tail = sliceEvents(events, { limit: 50, offset: 100 })
  assert.equal(tail.items.length, 20)
  assert.equal(tail.meta.hasMore, false, '末页不再有更多')
})

test('sliceEvents：offset 越界（事件变少）→ 空页且 hasMore=false，不抛错', () => {
  const r = sliceEvents(makeEvents(3), { limit: 50, offset: 100 })
  assert.deepEqual(r.items, [])
  assert.deepEqual(r.meta, { limit: 50, offset: 100, total: 3, hasMore: false })
})

// ───────────────────────── 信封 ─────────────────────────

test('paginateEventsEnvelope：切片时 segments（events 别名）同步切片', () => {
  const raw = { events: makeEvents(120), segments: makeEvents(120), total: 120 }
  const out = paginateEventsEnvelope(raw, { limit: 50, offset: 0 })
  assert.equal(out.events.length, 50)
  assert.equal(out.segments.length, 50, 'segments 必须与 events 同步，否则前端两处条数对不上')
  assert.deepEqual(out.page, { limit: 50, offset: 0, total: 120, hasMore: true })
  assert.equal(out.total, 120, '原始 total 字段保留')
})

test('paginateEventsEnvelope：page=null（未传 limit）→ 原样全量，且不塞 page 字段', () => {
  const raw = { events: makeEvents(120), segments: makeEvents(120), total: 120 }
  const out = paginateEventsEnvelope(raw, null)
  assert.equal(out.events.length, 120, '旧调用拿全量')
  assert.equal('page' in out, false, '未分页不得出现 page')
})

test('paginateEventsEnvelope：脏结构（非对象 / 缺 events）原样返回，不抛错', () => {
  assert.deepEqual(paginateEventsEnvelope([], { limit: 50, offset: 0 }), [])
  assert.equal(paginateEventsEnvelope(null, { limit: 50, offset: 0 }), null)
  const empty = paginateEventsEnvelope({ total: 0 }, { limit: 50, offset: 0 })
  assert.deepEqual(empty.events, [])
  assert.equal(empty.page.total, 0)
})

// ───────────────────────── 合并 ─────────────────────────

test('mergeEventPages：按 seq 去重并保持升序（重派/回退导致的重复不叠加）', () => {
  const page1 = makeEvents(3, 100)   // 100,101,102
  const page2 = [{ seq: 102, event_type: 'dup' }, { seq: 103, event_type: 'a' }]
  const merged = mergeEventPages(page1, page2)
  assert.deepEqual(merged.map((e) => e.seq), [100, 101, 102, 103])
  assert.equal(merged[2].event_type, 'agent_started', '先到的那条为准')
})

test('mergeEventPages：缺 seq 的事件不参与去重、也不丢（宁可重复不丢数据）', () => {
  const merged = mergeEventPages([{ event_type: 'x' }], [{ event_type: 'x' }, { seq: 5 }])
  assert.equal(merged.length, 3, 'prev 1 条 + next 2 条全部保留（无 seq 无法判重）')
  assert.equal(merged[2].seq, 5)
})

// ───────────────────────── 取数计划（首屏不倒全量）─────────────────────────

test('eventsFetchPlan：打开详情不 force、只取首页（cache=hit 的前提）', () => {
  assert.deepEqual(eventsFetchPlan('open', 0), { force: false, limit: EVENTS_PAGE_SIZE, offset: 0 })
  assert.equal(eventsFetchPlan('open', 0).force, false, '打开详情不得带 force（否则每次都是全量 CLI）')
})

test('eventsFetchPlan：只有显式刷新才 force，且刷新仍只取首页', () => {
  assert.deepEqual(eventsFetchPlan('refresh', 0), { force: true, limit: EVENTS_PAGE_SIZE, offset: 0 })
})

test('eventsFetchPlan：加载全部按已加载条数续取，不 force', () => {
  assert.deepEqual(eventsFetchPlan('load-more', 50), { force: false, limit: EVENTS_PAGE_SIZE, offset: 50 })
  assert.deepEqual(eventsFetchPlan('load-more', 100), { force: false, limit: EVENTS_PAGE_SIZE, offset: 100 })
})

test('eventsFetchPlan：limit 永不超过单页上限（一次不拉爆子进程）', () => {
  const plan = eventsFetchPlan('load-more', 50)
  assert.ok(plan.limit <= EVENTS_MAX_LIMIT)
})

test('eventsFetchPlan：刷新沿用已加载条数（O2：不得把 300 条折回 50 条）', () => {
  const plan = eventsFetchPlan('refresh', 300)
  assert.equal(plan.force, true, '刷新必须 force')
  assert.equal(plan.offset, 0, '刷新从首页开始')
  assert.equal(plan.limit, EVENTS_MAX_LIMIT, '已加载 300 条 → 刷新按上限 200 取，而不是 50')
  const mid = eventsFetchPlan('refresh', 80)
  assert.equal(mid.limit, 80, '已加载 80 条 → 刷新取 80 条，不塌回首屏')
})

// ───────────────────────── 新鲜度（O1）─────────────────────────

test('eventsFreshness：采集时间可见，超过宿主 TTL 即视为可能过期（不等失败）', () => {
  const entry = { data: { events: makeEvents(3) }, stale: false, fetchedAt: 1_000 }
  assert.deepEqual(eventsFreshness(entry, 3_000), { fetchedAt: 1_000, ageMs: 2_000, stale: false })
  const late = eventsFreshness(entry, 1_000 + EVENTS_STALE_MS + 1)
  assert.equal(late.stale, true, '超过 EVENTS_STALE_MS 必须提前标记可能过期')
  assert.equal(eventsFreshness(entry, 1_000 + EVENTS_STALE_MS).stale, false, '恰好等于阈值不算过期')
})

test('eventsFreshness：从未取到数据 → fetch 时间与 age 均为 null，不假装过期', () => {
  const st = eventsFreshness({ data: null, stale: false, fetchedAt: null }, 9_999)
  assert.equal(st.fetchedAt, null)
  assert.equal(st.ageMs, null)
  assert.equal(st.stale, false)
})

test('eventsFreshness：失败保留的旧数据（stale=true）一直标过期，直到下次成功', () => {
  const st = eventsFreshness({ data: { events: makeEvents(2) }, stale: true, fetchedAt: 5_000 }, 6_000)
  assert.equal(st.stale, true)
})

test('shouldRefetchEvents：打开时按 REUSE 窗口决定是否重新向宿主取数（O1 不让 15s/300s 失效）', () => {
  const entry = { data: { events: makeEvents(3) }, stale: false, fetchedAt: 1_000 }
  assert.equal(shouldRefetchEvents('open', entry, 2_000), false, '同屏连点不重复取数')
  assert.equal(shouldRefetchEvents('open', entry, 1_000 + EVENTS_REUSE_MS + 1), true,
    '复用窗口外必须重新校验（宿主侧 5min 内命中，超过才真取）')
  assert.equal(shouldRefetchEvents('open', undefined, 1_000), true, '没有数据必须取')
  assert.equal(shouldRefetchEvents('refresh', entry, 2_000), true, '显式刷新永远取')
})

// ───────────────────────── 成功后状态（O2）─────────────────────────

test('nextEventsState：open 直接替换（不命中旧数据）', () => {
  const prev = { data: { events: makeEvents(3, 900), page: { limit: 50, offset: 0, total: 3, hasMore: false } }, fetchedAt: 1 }
  const next = { events: makeEvents(3), page: { limit: 50, offset: 0, total: 3, hasMore: false } }
  const st = nextEventsState(prev, next, 'open', 42)
  assert.deepEqual(st.data, next)
  assert.equal(st.fetchedAt, 42, '必须记下采集时间')
  assert.equal(st.stale, false)
})

test('nextEventsState：刷新不得把已「加载全部」的 300 条覆盖回 50 条（O2）', () => {
  const prev = { data: { events: makeEvents(300), page: { limit: 300, offset: 0, total: 300, hasMore: false } }, fetchedAt: 1 }
  const next = { events: makeEvents(50), page: { limit: 200, offset: 0, total: 300, hasMore: true } }
  const st = nextEventsState(prev, next, 'refresh', 7)
  const events = eventsOf(st.data)
  assert.equal(events.length, 300, '刷新后仍保留已加载的 300 条（按 seq 去重合并）')
  const meta = eventPageOf(st.data)
  assert.equal(meta.total, 300)
  assert.equal(meta.hasMore, false, '已全部加载 → 不再显示「加载全部」')
  assert.equal(meta.offset, 0)
  assert.equal(st.fetchedAt, 7)
})

test('nextEventsState：加载全部把新页按 seq 去重并进已加载信封', () => {
  const prev = { data: { events: makeEvents(50), page: { limit: 50, offset: 0, total: 120, hasMore: true } }, fetchedAt: 1 }
  const next = { events: makeEvents(70, 130), page: { limit: 50, offset: 50, total: 120, hasMore: true } }
  // next 覆盖 seq 130..199，与 prev 的 130..149 重叠 20 条 → 去重后 = 50 + 50 = 100 条
  const st = nextEventsState(prev, next, 'load-more', 9)
  const events = eventsOf(st.data)
  assert.equal(events.length, 100, '重叠的 seq 必须只留一条')
  assert.equal(new Set(events.map((e) => e.seq)).size, 100, '不得有重复 seq')
  assert.equal(events[0].seq, 100)
  assert.equal(eventPageOf(st.data).hasMore, true, '100 < total 120 → 仍可继续加载')
  assert.equal(eventPageOf(st.data).limit, 100, 'page 元数据改写为已加载窗口')
})

test('nextEventsState：续取到 total 之后 hasMore 变 false（不再显示「加载全部」）', () => {
  const prev = { data: { events: makeEvents(100), page: { limit: 100, offset: 0, total: 120, hasMore: true } }, fetchedAt: 1 }
  const next = { events: makeEvents(20, 200), page: { limit: 50, offset: 100, total: 120, hasMore: false } }
  const st = nextEventsState(prev, next, 'load-more', 9)
  assert.equal(eventsOf(st.data).length, 120)
  assert.equal(eventPageOf(st.data).hasMore, false)
})

test('nextEventsState：从未成功过时（prev 无数据）取到的页直接落地', () => {
  const data = { events: makeEvents(50), page: { limit: 50, offset: 0, total: 120, hasMore: true } }
  const st = nextEventsState(undefined, data, 'load-more', 3)
  assert.deepEqual(st.data, data)
  assert.equal(st.fetchedAt, 3)
})

// ───────────────────────── 失败状态 ─────────────────────────

test('eventsFailureState：取数失败保留旧数据并标 stale（不清空列表）', () => {
  const prev = { data: { events: makeEvents(50), page: { total: 120 } } }
  const st = eventsFailureState(prev, 'CLI 超时')
  assert.equal(st.loading, false)
  assert.equal(st.error, 'CLI 超时')
  assert.equal(st.data, prev.data, '旧数据必须保留（事件明细是阅读型内容）')
  assert.equal(st.stale, true)
})

test('eventsFailureState：从未成功过 → 无数据且 stale=false（不假装过期数据存在）', () => {
  const st = eventsFailureState(undefined, 'CLI 超时')
  assert.equal(st.data, null)
  assert.equal(st.stale, false)
})