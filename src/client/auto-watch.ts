/**
 * 建单成功后「自动加入观察」的统一入口（Issue #65，client 侧）。
 *
 * 三处建单路径（浏览页创建 / 浏览页创建并接管 / 需求卡「复制需求」）此前各自
 * `addPin(...)` 丢掉返回值再无条件 `setNotice('已创建 #N，已加入观察')` ——
 * 满员（`MAX_PINS = 8`）或开关关闭时，提示与实际行为相反。
 *
 * 现在收敛成一处：
 *   · 先读设置项 `autoWatchOnCreate`（缺省 true，读不到也按 true）；
 *   · 开关关 → **不碰观察列表**（结果为 skipped，列表数量不变）；
 *   · 开关开 → 调 `addPin` 并按真实结果（added/exists/full/invalid）生成提示；
 *   · 满员提示带处理入口（由实时面板渲染「打开观察列表」）。
 *
 * 判定与文案在纯模块 `src/watch-pin.ts`（可 `node --test` 机检），这里只做接线。
 */

import { planAutoWatch, watchNoticePayload, type WatchAction, type WatchOutcome } from '../watch-pin.js'
import { getClientCtx } from './panel-control.js'
import { MAX_PINS, addPin, setNotice } from './pins-store.js'
// S1：entry id 与配置页 / 主题同源（grape-theme.ts 的 GRAPE_ENTRY_ID），不再第三份字面量
import { GRAPE_ENTRY_ID } from './grape-theme.js'

/** 配置表单最小快照形状（只读用到的字段） */
interface ConfigFormLike {
  getSnapshot?: () => { value?: { autoWatchOnCreate?: boolean } } | undefined
}

/**
 * 读设置项 `autoWatchOnCreate`。
 *
 * 缺省语义：**未配置 / 配置服务不可用 / 读取异常 → 视为 true**（旧配置无需迁移，
 * 与 Spec「缺省视为 true」一致）。
 */
export function autoWatchOnCreateEnabled(): boolean {
  try {
    const ctx = getClientCtx() as { configForms?: { get?: (id: string) => ConfigFormLike | undefined } } | null
    const snap = ctx?.configForms?.get?.(GRAPE_ENTRY_ID)?.getSnapshot?.()
    const value = snap?.value
    return value?.autoWatchOnCreate !== false
  } catch {
    return true
  }
}

/** 建单后的观察结果（面板可据此决定额外 UI） */
export interface AutoWatchResult {
  /** 实际结果：added / exists / full / skipped / invalid */
  watch: WatchOutcome
  /** 已发给用户的提示文案 */
  text: string
  /** 提示随附的处理入口（满员时为 'open-watch-picker'） */
  action?: WatchAction
}

/**
 * 建单成功后按开关自动加入观察，并按**真实结果**发提示。
 *
 * 幂等：同一 issue 已在观察中时 `addPin` 返回 exists（提示「已在观察中」，不算失败）。
 */
export function attachWatchAfterCreate(input: {
  owner: string
  repo: string
  platform?: string
  number: string
  title?: string
}): AutoWatchResult {
  // 判定与文案全在纯模块 planAutoWatch（可 node --test 机检）；这里只传真实 addPin
  const plan = planAutoWatch({
    autoWatchEnabled: autoWatchOnCreateEnabled(),
    issue: {
      owner: input.owner,
      repo: input.repo,
      number: input.number,
      title: input.title,
      platform: input.platform,
    },
    addPin: (i) => addPin(i, { source: 'auto' }),
    maxPins: MAX_PINS,
  })
  // 投递参数（时长/入口）与文案同源，由 watchNoticePayload 统一生成（满员 8s 带入口，其余 3.5s）
  const payload = watchNoticePayload(plan.notice)
  setNotice(payload.text, payload.ms, payload.action)
  return { watch: plan.watch, text: plan.notice.text, action: plan.notice.action }
}