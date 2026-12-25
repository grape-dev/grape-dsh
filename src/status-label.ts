/**
 * 状态词汇源（Issue #28 / #81）。
 *
 * 后端状态有三套历史口径：`status` 英文枚举、`status_num` 数字码（0–6）与
 * `issue_stage` 等阶段字段。此前 `pipeline-model.ts` 的 `statusLabelOf` 与
 * `focus.ts` 的 `statusNumText` 各写一套中文（「进行中 / 运行中」并存），
 * 未识别状态还会原样透传英文。本模块是插件内**唯一**状态词汇源：
 *
 *   · `STATUS_NUM_MAP`：`status_num` 0–6 → 规范 entry（单一事实源）；
 *   · `STATUS_MAP`：字符串状态（规范词 + 历史别名）→ 同一 entry（别名与主值同标签）；
 *   · 未识别值统一兜底「未知状态」，原文通过 `statusLabelTitle` 留给调用方做 title，
 *     保留排查线索而不把英文混进中文界面。
 *
 * 兼容导出：`STATUS_LABEL` / `statusLabel` / `statusNumText` / `statusToNum` 保持原签名。
 */

/** 生命周期阶段（对照表的 group/阶段维度） */
export type StatusPhase =
  | 'pending'
  | 'active'
  | 'review'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'skipped'
  | 'unknown'

/** UI 色调（与 client 侧 Tag tone 对齐，但不依赖 React） */
export type StatusTone = 'neutral' | 'quiet' | 'info' | 'success' | 'warning' | 'danger'

/** 一条状态词汇 */
export interface StatusEntry {
  label: string
  phase: StatusPhase
  tone: StatusTone
  /** 规范数字码（未知条目没有） */
  num?: GrapeStatusNum
}

/** 未知状态的稳定中文兜底 */
export const STATUS_UNKNOWN_LABEL = '未知状态'

/** 未知状态条目（原文不进 label，避免中文界面混种英文） */
export const STATUS_UNKNOWN_ENTRY: StatusEntry = {
  label: STATUS_UNKNOWN_LABEL,
  phase: 'unknown',
  tone: 'neutral',
}

/**
 * 状态词汇表（单一事实源）：以 status_num 0–6 的 7 个规范词为骨架，
 * 历史别名通过 ALIAS_TO_NUM 指向同一规范条目 —— 别名与主值共用同一 label/tone/phase，
 * 字符串标签与数字码标签因此恒等（不会再出现 awaiting_input=待澄清 而 0=待处理）。
 */
export type GrapeStatusNum = 0 | 1 | 2 | 3 | 4 | 5 | 6

/** 规范状态词（每个数字码唯一对应一个规范词） */
const CANONICAL_WORD: Record<GrapeStatusNum, string> = {
  0: 'pending',
  1: 'running',
  2: 'completed',
  3: 'failed',
  4: 'cancelled',
  5: 'skipped',
  6: 'pending_review',
}

/** 数字码 → 词汇（唯一规范条目；数字码与字符串码共用） */
export const STATUS_NUM_MAP: Record<GrapeStatusNum, StatusEntry> = {
  0: { num: 0, label: '待处理', phase: 'pending', tone: 'quiet' },
  1: { num: 1, label: '运行中', phase: 'active', tone: 'info' },
  2: { num: 2, label: '已完成', phase: 'done', tone: 'success' },
  3: { num: 3, label: '失败', phase: 'failed', tone: 'danger' },
  4: { num: 4, label: '已取消', phase: 'cancelled', tone: 'warning' },
  5: { num: 5, label: '已跳过', phase: 'skipped', tone: 'neutral' },
  6: { num: 6, label: '待审核', phase: 'review', tone: 'warning' },
}

/** 历史别名 → 数字码（与主值共用同一 entry；statusToNum 由该表派生） */
const ALIAS_TO_NUM: Record<string, GrapeStatusNum> = {
  queued: 0,
  awaiting_input: 0,
  active: 1,
  processing: 1,
  in_progress: 1,
  takeover: 1,
  taking_over: 1,
  success: 2,
  done: 2,
  error: 3,
  canceled: 4,
}

/** 字符串状态 → 词汇（规范词 + 别名，全部指向同一 entry） */
export const STATUS_MAP: Record<string, StatusEntry> = (() => {
  const map: Record<string, StatusEntry> = {}
  for (const [num, word] of Object.entries(CANONICAL_WORD)) {
    map[word] = STATUS_NUM_MAP[Number(num) as GrapeStatusNum]
  }
  for (const [alias, num] of Object.entries(ALIAS_TO_NUM)) {
    map[alias] = STATUS_NUM_MAP[num]
  }
  return map
})()

/** 兼容导出：旧调用方仍可按 `STATUS_LABEL[status]` 取中文 */
export const STATUS_LABEL: Record<string, string> = Object.fromEntries(
  Object.entries(STATUS_MAP).map(([word, entry]) => [word, entry.label]),
)

const normalizeWord = (s: unknown): string => (typeof s === 'string' ? s.trim().toLowerCase() : '')

/** 字符串状态 → 词汇（未收录 → 未知状态条目） */
export function statusEntry(status: unknown): StatusEntry {
  const word = normalizeWord(status)
  if (!word) return STATUS_UNKNOWN_ENTRY
  return STATUS_MAP[word] ?? STATUS_UNKNOWN_ENTRY
}

/** 数字码 → 词汇（非法/未知数字 → 未知状态条目） */
export function statusNumEntry(num: unknown): StatusEntry {
  if (typeof num !== 'number' || !Number.isInteger(num)) return STATUS_UNKNOWN_ENTRY
  return STATUS_NUM_MAP[num as GrapeStatusNum] ?? STATUS_UNKNOWN_ENTRY
}

/** 状态中文标签（未收录统一「未知状态」；旧调用方兼容） */
export const statusLabel = (s: string): string => statusEntry(s).label

/** 数字码中文标签（未收录/未知码统一「未知状态」） */
export function statusNumLabel(n: number | GrapeStatusNum): string {
  return statusNumEntry(n).label
}

/** 兼容别名：与 STATUS_LABEL 同源 */
export const statusNumText = statusNumLabel

/** 字符串状态 → UI 色调（未收录统一 neutral；与 STATUS_MAP 同源） */
export const statusTone = (s: unknown): StatusTone => statusEntry(s).tone

/** 数字码 → UI 色调（未收录/未知码统一 neutral；与 STATUS_NUM_MAP 同源） */
export function statusNumTone(n: unknown): StatusTone {
  return statusNumEntry(n).tone
}

/**
 * 未识别状态的原文（放进 `title` 便于排查）；已知状态返回空串。
 * 未知值展示「未知状态」但不丢掉原始英文/数字线索。
 */
export function statusLabelTitle(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return statusNumEntry(value) === STATUS_UNKNOWN_ENTRY ? String(value) : ''
  const raw = String(value).trim()
  if (!raw) return ''
  return STATUS_MAP[raw.toLowerCase()] ? '' : raw
}

/** 字符串状态 → 状态码（未收录 → 0，由同一词汇表派生） */
export function statusToNum(status: string | undefined | null): GrapeStatusNum {
  const word = normalizeWord(status)
  if (!word) return 0
  return STATUS_MAP[word]?.num ?? 0
}