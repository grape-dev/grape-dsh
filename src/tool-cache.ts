/**
 * 工具层短 TTL + LRU 缓存（Issue #65）。
 *
 * 症状：`grape_get_issue_detail` 每次实调 `issues detail --json-out`（实测 1.0–1.5s），
 * AI 反复查同一条时每次都 spawn 一个 `grape` 子进程。
 *
 * 设计取舍（Spec「缓存落在哪层」）：面板层缓存覆盖 UI 打开路径，工具层覆盖 AI 反复查询，
 * 两层各带 scope 键、互不污染。工具层给 30s 短 TTL —— 够吃掉「连查同一条」的开销，
 * 又不会让模型读到很久以前的阶段；`fresh: true` 是显式逃生阀。
 *
 * 放在 `src/`（产出 `lib/tool-cache.js`）而不是 `src/client/`：纯逻辑才能被
 * `node --test` 机检（client 侧是 `noEmit` + esbuild bundle）。
 */

/** 工具层详情缓存 TTL（毫秒） */
export const DETAIL_TOOL_TTL_MS = 30_000

/**
 * 工具层缓存条数上限（LRU）。
 *
 * 50 条够覆盖「一次排查里反复看的那几十条 issue」，又不会让进程常驻一份大 payload
 * （详情单条 5–16KB，50 条 ≈ 0.25–0.8MB，可接受）。
 */
export const DETAIL_TOOL_CACHE_MAX = 50

export interface ToolCacheOptions {
  /** 成功结果 TTL（毫秒） */
  ttlMs?: number
  /** 条数上限（超出按 LRU 淘汰） */
  maxEntries?: number
  /** 时钟注入（单测用） */
  now?: () => number
}

export interface ToolCacheRunOptions {
  /** 强制重取（绕过缓存并刷新在途，结果写回缓存） */
  fresh?: boolean
}

export interface ToolCache {
  /**
   * 取一次结果：命中且未过期直接返回；否则调用 `loader` 并把结果写进缓存。
   *
   * 同 key 并发只真正取数一次（在途复用）；`fresh` 绕过缓存与在途。
   * `loader` 抛错时**不写缓存**（故障恢复后立刻能重试，不背 8s 失败缓存）。
   */
  run<T>(key: string, loader: () => Promise<T>, opts?: ToolCacheRunOptions): Promise<T>
  /** 当前缓存条数 */
  size(): number
  /** 当前缓存键快照（LRU 顺序：最久未用在前，单测用） */
  snapshot(): string[]
  /** 清空（切环境/调试用） */
  clear(): void
}

/**
 * 建一个进程内 LRU + TTL 缓存。
 *
 * LRU 顺序直接借 `Map` 的插入顺序：命中时「先删再插」即把它挪到队尾，
 * 超上限时淘汰队首（最久未用）。
 */
export function createToolCache(opts: ToolCacheOptions = {}): ToolCache {
  const ttlMs = Number.isFinite(opts.ttlMs) && (opts.ttlMs as number) > 0 ? (opts.ttlMs as number) : DETAIL_TOOL_TTL_MS
  const maxEntries = Number.isFinite(opts.maxEntries) && (opts.maxEntries as number) > 0
    ? Math.trunc(opts.maxEntries as number)
    : DETAIL_TOOL_CACHE_MAX
  const now = opts.now ?? (() => Date.now())

  /** key → { at, value }（插入顺序 = LRU 顺序） */
  const entries = new Map<string, { at: number; value: unknown }>()
  /** 在途取数（同 key 并发合并） */
  const inflight = new Map<string, Promise<unknown>>()
  /**
   * 每个 key 的取数代际（S6）。
   *
   * 每次真正发起取数都拿到一个递增代际；**写回缓存前比对代际** ——
   * 旧在途（尤其是被 `fresh` 越过的那次）完成时带回的是更旧的状态，
   * 若无条件 `put()` 就会把 fresh 的新值覆盖掉（原实现正是如此，
   * 注释承诺的「刷新在途」没有兑现）。代际不匹配 = 丢弃这次写回。
   */
  const generation = new Map<string, number>()

  /** 取一个新代际（并记为当前代际） */
  const nextGeneration = (key: string): number => {
    const gen = (generation.get(key) ?? 0) + 1
    generation.set(key, gen)
    return gen
  }

  /** 写缓存并按上限淘汰最久未用的一条 */
  const put = (key: string, value: unknown): void => {
    entries.delete(key)
    entries.set(key, { at: now(), value })
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next()
      if (oldest.done) break
      entries.delete(oldest.value)
    }
  }

  return {
    async run<T>(key: string, loader: () => Promise<T>, opts2: ToolCacheRunOptions = {}): Promise<T> {
      if (!opts2.fresh) {
        const hit = entries.get(key)
        if (hit) {
          if (now() - hit.at < ttlMs) {
            // 命中即「最近使用」：挪到队尾，保护它不被下一次插入淘汰
            entries.delete(key)
            entries.set(key, hit)
            return hit.value as T
          }
          entries.delete(key)   // 过期：允许重取
        }
        const running = inflight.get(key)
        if (running) return running as Promise<T>
      }

      const gen = nextGeneration(key)
      let task: Promise<unknown>
      task = loader()
        .then((value) => {
          // S6：只有仍是最新代际的这次取数才允许写回（旧在途不得覆盖 fresh 的新值）
          if (generation.get(key) === gen) put(key, value)
          return value
        })
        .finally(() => {
          // 只清理自己这条在途（fresh 可能已经覆盖成新的在途）
          if (inflight.get(key) === task) inflight.delete(key)
        })
      inflight.set(key, task)
      return task as Promise<T>
    },

    size(): number {
      return entries.size
    },

    snapshot(): string[] {
      return [...entries.keys()]
    },

    clear(): void {
      entries.clear()
      inflight.clear()
    },
  }
}