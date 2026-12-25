/**
 * issue 事件明细的分页口径（Issue #65）。
 *
 * 背景：`issues detail` / `issues events` 的 payload 随事件数线性增长（实测 5–16KB，
 * 打开时 1.0–1.5s）。详情首屏只需要「阶段节点 + 最近几条事件」，全量事件应当按需加载。
 *
 * 放在 `src/`（随 tsc 产出 `lib/event-page.js`）而不是 `src/client/`：client 侧按
 * `tsconfig.client.json` 以 `noEmit` 编译（只由 esbuild 打包），无法被 `node --test`
 * 直接 import。分页是**纯函数**，下沉到这里才能进红绿机检。
 *
 * 两个消费方：
 *   · 宿主 `/events` 路由（`panel-api.ts`）—— 服务端切片，首屏只回首页；
 *   · 浏览面板（`browse-store.ts`）—— 合并后续页、失败时保留旧数据标 stale。
 */

/** 事件明细首页条数：详情首屏只取这一页 */
export const EVENTS_PAGE_SIZE = 50

/**
 * 单页上限：再大就起不到「首屏不等全量」的作用，也让一次 CLI 子进程的 payload 失控。
 * 触顶合法（等于上限本身可请求），超一即 400。
 */
export const EVENTS_MAX_LIMIT = 200

/** 分页入参（已校验） */
export interface EventPageRequest {
  limit: number
  offset: number
}

/** 一页的元数据（响应里回给前端，便于「加载全部」算下一页） */
export interface EventPageMeta {
  limit: number
  offset: number
  /** 事件总数（切片前的总条数） */
  total: number
  /** 后面是否还有未取到的页 */
  hasMore: boolean
}

/** 一页的切片结果 */
export interface EventPageSlice<T> {
  items: T[]
  meta: EventPageMeta
}

/**
 * 从全量事件里切出一页。
 *
 * 越界（offset 超出总数）返回空 items 且 `hasMore=false`，不抛错：
 * 事件在两次请求之间变少（重派/回退）时前端只是看到空页，不该变成红色错误。
 */
export function sliceEvents<T>(events: T[], page: EventPageRequest): EventPageSlice<T> {
  const total = events.length
  const offset = Math.max(0, Math.trunc(page.offset) || 0)
  const limit = Math.max(1, Math.trunc(page.limit) || 1)
  const items = events.slice(offset, offset + limit)
  return {
    items,
    meta: { limit, offset, total, hasMore: offset + items.length < total },
  }
}

/** 安全取对象 */
function asObj(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

/**
 * 把分页结果套回 `issues events` 的信封。
 *
 * 实测该接口返回 `{ events, segments, total }`，其中 `segments` 与 `events` 内容完全相同
 * （别名）。切片时必须**同步切片**，否则前端两处读到的条数会对不上。
 *
 * `page = null` 表示调用方没传 `limit`（旧调用）——保持全量返回，**不塞 `page` 字段**，
 * 保证向后兼容（Risk：事件分页影响浏览页已有交互）。
 */
export function paginateEventsEnvelope(raw: unknown, page: EventPageRequest | null): unknown {
  const o = asObj(raw)
  if (!o) return raw
  if (!page) return o
  const events = Array.isArray(o.events) ? o.events : []
  const slice = sliceEvents(events, page)
  const out: Record<string, unknown> = { ...o, events: slice.items, page: slice.meta }
  if (Array.isArray(o.segments)) out.segments = slice.items
  return out
}

/** 合并两页事件（按 `seq` 去重、升序），供「加载全部」逐页累积 */
export function mergeEventPages<T>(prev: T[], next: T[]): T[] {
  const seen = new Set<string>()
  const merged: T[] = []
  for (const e of [...prev, ...next]) {
    const o = asObj(e)
    const seq = o?.seq
    const key = seq === undefined || seq === null ? '' : String(seq)
    // 没有 seq 的事件无法去重（不该出现）：直接追加，宁可重复也不丢
    if (key) {
      if (seen.has(key)) continue
      seen.add(key)
    }
    merged.push(e)
  }
  return merged
}

/**
 * 事件明细的取数触发场景。
 *
 * `open` = 进入详情视图（含二次打开）；`refresh` = 用户点「刷新 / 重试」；`load-more` = 加载全部。
 */
export type EventsTrigger = 'open' | 'refresh' | 'load-more'

/** 一次取数的计划（直接映射成 `/events` 的查询参数） */
export interface EventsFetchPlan {
  /** 是否绕过宿主缓存（只有显式刷新才允许） */
  force: boolean
  limit: number
  offset: number
}

/**
 * 详情视图该怎样取事件（Issue #65 核心口径）。
 *
 * 旧行为：进详情就带 `force=1` → 命中前先 `cache.delete(key)` 且绕开在途复用，
 * 每次点开都是一次全新 CLI 子进程 + 平台聚合（实测 1.0–1.5s）。
 *
 * 新口径：**打开不 force**（复用宿主缓存），只有用户点刷新才 force；
 * 且首屏只取首页 50 条 —— 「加载全部」按**已加载条数**作 offset 续取，
 * 这样首屏耗时与事件总数解耦（6 条与 300 条的首屏都是同一页）。
 *
 * 刷新（O2）：取数条数**沿用已加载条数**（夹在首页 50 与单页上限 200 之间）——
 * 用户已经「加载全部」到 300 条后点刷新，不该只回 50 条再把列表折回去；
 * 超过 200 条的部分由 store 侧的合并保住（见 `nextEventsState`）。
 */
export function eventsFetchPlan(trigger: EventsTrigger, loadedCount = 0): EventsFetchPlan {
  const loaded = Math.max(0, Math.trunc(loadedCount) || 0)
  const offset = trigger === 'load-more' ? loaded : 0
  const limit = trigger === 'refresh' && loaded > 0
    ? Math.min(Math.max(loaded, EVENTS_PAGE_SIZE), EVENTS_MAX_LIMIT)
    : EVENTS_PAGE_SIZE
  return {
    force: trigger === 'refresh',
    limit,
    offset,
  }
}

/** 从 `/events` 信封里取事件数组（缺字段 → 空数组，脏结构不抛错） */
export function eventsOf(data: unknown): unknown[] {
  const o = asObj(data)
  return o && Array.isArray(o.events) ? (o.events as unknown[]) : []
}

/**
 * 把「加载全部」取到的新一页并进已加载的信封。
 *
 * 事件在两次请求之间可能变多/变少（重派/回退），因此：
 *   · events 按 `seq` 去重合并（不重复、不丢）；
 *   · `page.total` 以**新页**为准（平台侧总数才是真相），`hasMore` 也取新页。
 */
export function mergeEventsEnvelope(prev: unknown, next: unknown): unknown {
  const p = asObj(prev)
  const n = asObj(next)
  if (!n) return prev
  const merged = mergeEventPages(eventsOf(prev), eventsOf(next))
  const out: Record<string, unknown> = { ...n, events: merged }
  if (p && Array.isArray(p.segments) && Array.isArray(n.segments)) {
    // segments 与 events 是同一份内容的别名：合并后两边必须一致
    out.segments = merged
  }
  return out
}

/** 从 `/events` 信封里取分页元数据（未分页 → null） */
export function eventPageOf(data: unknown): EventPageMeta | null {
  const o = asObj(data)
  const page = asObj(o?.page)
  if (!page) return null
  const limit = Number(page.limit)
  const offset = Number(page.offset)
  const total = Number(page.total)
  if (!Number.isFinite(limit) || !Number.isFinite(offset) || !Number.isFinite(total)) return null
  return { limit, offset, total, hasMore: page.hasMore === true }
}

/** 事件明细的取数结果状态（前端 store 直接存这一份） */
export interface EventsEntryState {
  loading: boolean
  error: string | null
  data: unknown
  /** 数据是上一次成功取到的（本次刷新失败 / 或已超过 `EVENTS_STALE_MS`）—— 面板据此标注「可能已过期」 */
  stale: boolean
  /**
   * 本份数据最后一次**成功取数**的时刻（毫秒，O1）。
   *
   * 没有它就说不清「这屏事件是什么时候的」：原实现只在失败时才标过期，成功态下
   * 数据可能已经存在几分钟却看不出来。面板据此显示「采集于 HH:MM:SS」/
   * 「可能已过期（N 分钟前）」。
   */
  fetchedAt: number | null
}

/**
 * 同一屏内的取数复用窗口（毫秒，O1）。
 *
 * 打开详情会连续触发「骨架渲染 → 事件补全 → 切回再打开」，5s 内不重复向宿主取数；
 * 超过这个窗口就**重新校验一次**（宿主侧 5min 内是 cache=hit，几乎零开销，
 * 超过 5min 才真 spawn CLI —— 两层 TTL 各司其职，不是「有数据就永远不取」）。
 */
export const EVENTS_REUSE_MS = 5_000

/**
 * 「可能已过期」阈值（毫秒，O1）：与宿主详情路由的 `CACHE_TTL_MS`（5min）对齐。
 *
 * 超过它说明下一次打开必然触发真取数，此时**提前**标记可能过期（不等取数失败），
 * 让用户知道手上这屏是什么时候的。
 */
export const EVENTS_STALE_MS = 300_000

/** 采集时间 / 数据年龄 / 是否可能已过期（纯函数，面板与 store 共用） */
export function eventsFreshness(
  entry: { data?: unknown; stale?: boolean; fetchedAt?: number | null } | undefined,
  now: number,
): { fetchedAt: number | null; ageMs: number | null; stale: boolean } {
  const at = typeof entry?.fetchedAt === 'number' ? entry.fetchedAt : null
  const ageMs = at === null ? null : Math.max(0, now - at)
  const expired = ageMs !== null && ageMs > EVENTS_STALE_MS
  return { fetchedAt: at, ageMs, stale: entry?.stale === true || expired }
}

/**
 * 打开详情时是否该重新向宿主取数（O1）。
 *
 * 原实现「有数据即返回」让短 TTL 在事件列表上完全不生效，且用户永远看不到新事件。
 * 现在：复用窗口内直接用；窗口外重新校验（宿主缓存命中时几乎零成本）；显式刷新永远取。
 */
export function shouldRefetchEvents(
  trigger: EventsTrigger,
  entry: { data?: unknown; stale?: boolean; fetchedAt?: number | null } | undefined,
  now: number,
): boolean {
  if (trigger === 'refresh') return true
  if (entry?.data == null) return true
  if (entry.stale === true) return true
  const { ageMs } = eventsFreshness(entry, now)
  return ageMs === null || ageMs > EVENTS_REUSE_MS
}

/** 把一页信封的 `page` 元数据改写成本地已加载窗口（offset 0 / limit=已加载条数） */
function withLoadedWindow(data: unknown, loadedCount: number, total: number): unknown {
  const o = asObj(data)
  if (!o || !asObj(o.page)) return data
  return {
    ...o,
    page: { limit: loadedCount, offset: 0, total, hasMore: loadedCount < total },
  }
}

/**
 * 成功取到数据后的下一份状态（O2）。
 *
 * · `open`（首屏）/ 从未成功过 → 直接替换；
 * · `refresh` / `load-more` → **按 `seq` 去重合并**到已加载信封，绝不把用户
 *   「加载全部」的成果折回首屏 50 条；合并后 `page` 元数据改写成「已加载窗口」，
 *   这样 `hasMore` 仍然正确（少了它前端会一直显示「加载全部」）。
 */
export function nextEventsState(
  prev: { data?: unknown; fetchedAt?: number | null } | undefined,
  data: unknown,
  trigger: EventsTrigger,
  now: number,
): EventsEntryState {
  const prevData = prev?.data ?? null
  if (trigger === 'open' || prevData === null) {
    return { loading: false, error: null, data, stale: false, fetchedAt: now }
  }
  const merged = mergeEventsEnvelope(prevData, data)
  const owned = eventsOf(merged).length
  const total = eventPageOf(merged)?.total ?? owned
  return {
    loading: false,
    error: null,
    data: withLoadedWindow(merged, owned, total),
    stale: false,
    fetchedAt: now,
  }
}

/**
 * 取数失败时的状态：**保留旧数据**并标 stale（Issue #65 验收 ⑦）。
 *
 * 原实现（`browse-store.ensureEvents`）失败时把 `data` 置空 → 用户正在看的事件列表
 * 整块消失；事件明细是阅读型内容，宁可标注「可能已过期」也不该清空。
 */
export function eventsFailureState(
  prev: { data: unknown; fetchedAt?: number | null } | undefined,
  message: string,
): EventsEntryState {
  const kept = prev?.data ?? null
  return { loading: false, error: message, data: kept, stale: kept != null, fetchedAt: prev?.fetchedAt ?? null }
}