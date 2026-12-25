/**
 * 「新建 issue 后是否进入观察中」的结果语义与提示文案（Issue #65）。
 *
 * 病灶（Spec 实读证据）：`create-issue-flow` 的 hook 声明 `=> void`、建单后丢弃
 * `addPin` 的返回值，面板再**无条件** `setNotice('已创建 #N，已加入观察')` ——
 * 观察列表满员（`MAX_PINS = 8`）时提示与真实行为相反，属静默失败。
 *
 * 修法：把判定与文案收敛到这一个纯模块（client 侧是 `noEmit` + esbuild bundle，
 * 无法被 `node --test` import，所以判定必须下沉到 `src/` 才能机检），
 * store 与面板只做「消费结果 + 渲染」。
 */

/** 建单后的观察结果：进入成功 / 已存在 / 满员未加入 / 开关关闭跳过 */
export type WatchResult = 'added' | 'exists' | 'full' | 'skipped'

/** 结果全集（含 `addPin` 对脏编号返回的 invalid） */
export type WatchOutcome = WatchResult | 'invalid'

/** 提示自带的处理入口：面板据此渲染可点击动作（不做静默替换） */
export type WatchAction = 'open-watch-picker'

/** 满员的唯一动作标识：打开观察列表 → 由用户选择替换/取消 */
export const PIN_FULL_ACTION: WatchAction = 'open-watch-picker'

/** 一条提示文案 + 可选处理入口 */
export interface WatchNotice {
  text: string
  action?: WatchAction
}

/**
 * 满员事实的**唯一字面量**（S2）：`观察列表已满（8 个）`。
 *
 * `pinFullNotice`（纯文本提示）与 `watchMessage('full')`（建单后的提示）说的是同一个
 * 事实，原先两处各写一套字面量，改一处就漂一处。现在都从这句拼出来。
 */
export function pinFullReason(maxPins: number): string {
  return `观察列表已满（${maxPins} 个）`
}

/**
 * 满员提示（`addPin` 返回 full 时的统一出口）。
 *
 * 文案必须含「已满」与上限数，让用户立刻知道为什么没加进去；
 * `action` 给出可点击的处理入口（打开观察列表 → 取消/替换）。
 */
export function pinFullNotice(maxPins: number): WatchNotice {
  return {
    text: `${pinFullReason(maxPins)}，请先取消一些再固定为观察`,
    action: PIN_FULL_ACTION,
  }
}

/** 提示里带 issue 标题（可能为空） */
function withTitle(text: string, title?: string): string {
  const t = String(title ?? '').trim()
  return t ? `${text} ${t}` : text
}

/**
 * 把观察结果翻成用户可读提示。
 *
 * 铁律：**只有 `added` / `exists` 才允许出现「已加入观察」** ——
 * 其余分支（满员/开关关闭/脏编号）如实说没加进去，并给出下一步。
 */
export function watchMessage(
  outcome: WatchOutcome,
  opts: { number: string; maxPins: number; title?: string },
): WatchNotice {
  const { number, maxPins, title } = opts
  switch (outcome) {
    case 'added':
      return { text: withTitle(`已创建 #${number}，已加入观察`, title) }
    case 'exists':
      return { text: withTitle(`已创建 #${number}，已在观察中`, title) }
    case 'full':
      return {
        // 与 pinFullNotice 同源（S2）：满员是同一个事实，由 pinFullReason 统一拼出来
        text: withTitle(`已创建 #${number}，${pinFullReason(maxPins)}，未自动加入`, title),
        action: PIN_FULL_ACTION,
      }
    case 'skipped':
      return { text: withTitle(`已创建 #${number}（未自动加入观察：开关已关闭）`, title) }
    default:
      return { text: `已创建 #${number}，但编号不合法，未加入观察` }
  }
}

/**
 * 建单后该记什么观察结果。
 *
 * · 开关关闭（`autoWatch=false`）→ `skipped`：**完全不碰**观察列表（连 addPin 都不该调）；
 * · 开关开启 → 原样透传 `addPin` 结果（added / exists / full / invalid），
 *   不做静默 LRU 替换：满员就让用户自己腾位（Spec Out of Scope 明确禁止静默替换）。
 */
export function resolveWatchOutcome(input: {
  autoWatch: boolean
  addPinResult: WatchOutcome
}): WatchOutcome {
  return input.autoWatch ? input.addPinResult : 'skipped'
}

/**
 * 把一条提示翻成 `setNotice` 的入参（R2：投递参数与文案同源，三处建单路径共用）。
 *
 * 满员提示带处理入口，给 8s 让用户读完再决定点不点；其余 3.5s（默认值）。
 * 单独成函数是为了让「action 有没有被投递出去」可机检 —— 旧代码在接管路径
 * 硬编码 `setNotice(message, 20000)`，把入口丢了。
 */
export function watchNoticePayload(notice: WatchNotice): {
  text: string
  ms: number
  action?: WatchAction
} {
  return {
    text: notice.text,
    ms: notice.action ? 8000 : 3500,
    action: notice.action,
  }
}

/** `addPin` 的最小签名（与 `pins-store.addPin` 的返回值形状一致） */
export type AddPinLike = (input: {
  owner: string
  repo: string
  number: string
  title?: string
  platform?: string
}) => WatchOutcome

/** 建单后「自动加入观察」的完整计划（纯函数，可注入 addPin 机检） */
export interface AutoWatchPlan {
  /** 实际是否调用了 addPin（开关关闭时必须为 false） */
  addPinCalled: boolean
  /** 观察结果 */
  watch: WatchOutcome
  /** 给用户的提示（含可选处理入口） */
  notice: WatchNotice
}

/**
 * 建单成功后是否加入观察 + 该说什么（Issue #65 的单一决策点）。
 *
 * client 侧（`src/client/auto-watch.ts`）只做两件事：读开关、把真实 `addPin` 传进来；
 * 判定与文案全在这里，因此可以在 `node --test` 里用假 addPin 精确断言：
 *   · 开关关闭 → 不调用 addPin（观察列表数量不变）、watch=skipped；
 *   · 满员 → watch=full、提示含「已满」+ 处理入口；
 *   · 满员后腾位（addPin 返回 added）→ watch=added。
 *
 * @param input.autoWatchEnabled 设置项值（`undefined` = 未配置 → 按 **true** 处理，
 *        与 Spec「缺省视为 true、旧配置无需迁移」一致）
 */
export function planAutoWatch(input: {
  autoWatchEnabled: boolean | undefined
  issue: { owner: string; repo: string; number: string; title?: string; platform?: string }
  addPin: AddPinLike
  maxPins: number
}): AutoWatchPlan {
  const autoWatch = input.autoWatchEnabled !== false
  if (!autoWatch) {
    return {
      addPinCalled: false,
      watch: 'skipped',
      notice: watchMessage('skipped', { number: input.issue.number, maxPins: input.maxPins, title: input.issue.title }),
    }
  }
  const addPinResult = input.addPin({
    owner: input.issue.owner,
    repo: input.issue.repo,
    number: input.issue.number,
    title: input.issue.title,
    platform: input.issue.platform,
  })
  const watch = resolveWatchOutcome({ autoWatch, addPinResult })
  return {
    addPinCalled: true,
    watch,
    notice: watchMessage(watch, { number: input.issue.number, maxPins: input.maxPins, title: input.issue.title }),
  }
}