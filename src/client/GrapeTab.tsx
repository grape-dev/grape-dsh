/**
 * 侧栏 Tab 的外壳：在同一个 Tab 内切换两种模式。
 *
 *   [ 实时 · 浏览 · 本机 ]
 *    实时 = GrapeFocusPanel（主动：我钉住的 issue 观察列表）
 *    浏览 = GrapeBrowsePanel（主动：仓库 → issue → 流水线）
 *    本机 = GrapeMachinePanel（把当前这台机器接入为 Grape Worker）
 *
 * 为什么合并成一个 Tab：右栏的 tab 位是稀缺资源，两种模式看的是同一件事
 * （Grape 平台状态）的不同切面，分两个 Tab 会把右栏塞满。
 *
 * ⚠️ 这里原本还有一段"AI 产生**新焦点**时自动切回「实时」模式"的副作用。
 * 随 AI 焦点卡一起删除了（2026-10-23）：
 *   · 实时面板现在只是**用户自己钉的观察列表**，AI 在别的 issue 上干活并不会改变它；
 *   · pin 卡本来就自己轮询，切不切模式都不会"错过更新"；
 *   · 而"AI 动起来了"这件事已由 `autoOpenOrSwitch()` 把整个 Tab 推到前面来体现，
 *     再顺手改掉用户当前正在看的模式（浏览 ↔ 实时）反而是抢他的注意力。
 */

import { useEffect, useSyncExternalStore, useState, type ReactNode } from 'react'
import { Button, SegmentedControl, UiStyle } from './ui/primitives.js'
import { GrapeFocusPanel } from './GrapeFocusPanel.js'
import { GrapeBrowsePanel } from './GrapeBrowsePanel.js'
import { GrapeMachinePanel } from './GrapeMachinePanel.js'
import { FeedbackDialog } from './FeedbackDialog.js'
import { getMode, setMode, subscribeMode } from './tab-mode.js'
import { prewarmRoot } from './browse-store.js'
import { track, useTrackPage } from './track.js'
import { VersionGateBanner, upgradeCommand, type VersionGateInfo } from './version-gate-banner.js'

/** 版本闸门结论的重读间隔：保证应用内多个窗口在 ~30s 内收敛到同一结论 */
const GATE_REFRESH_MS = 30_000

/** SegmentedControl 的 base id（它会给每个 tab 生成 `<id>-<value>` 与面板 id） */
const SEG_ID = 'grape-tab-mode'

/** 模式 → 埋点 page id（方案 §5.4：页面 id 端无关、不带业务标识） */
const PAGE_BY_MODE = {
  live: 'grape.panel.live',
  browse: 'grape.panel.browse',
  machine: 'grape.panel.machine',
} as const

/** 侧栏 Tab 主体 */
export function GrapeTab(): ReactNode {
  // 模式放在模块级 store 里：浏览面板的「跟随此 issue」也要能切到实时模式
  const mode = useSyncExternalStore(subscribeMode, getMode)
  // 反馈弹层（Issue #45）：三模式共用，挂在顶栏与 SegmentedControl 同层
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [copiedGateCmd, setCopiedGateCmd] = useState(false)
  // 版本闸门结论：只读宿主的结论（token 在宿主，浏览器拿不到门限原始值也不需要）
  const [gate, setGate] = useState<VersionGateInfo | null>(null)
  useEffect(() => {
    let alive = true
    const pull = async (): Promise<void> => {
      try {
        const r = await fetch(new URL('grape-worker-api/version-gate', document.baseURI).toString(), {
          headers: { accept: 'application/json' },
        })
        const d = (await r.json().catch(() => ({}))) as Record<string, unknown>
        if (!alive) return
        const level = String(d.level || 'ok')
        if (level !== 'recommend' && level !== 'required') { setGate(null); return }
        setGate({
          level,
          installed: String(d.installed || ''),
          recommendMin: String(d.recommend_min_version || ''),
          requiredMin: String(d.required_min_version || ''),
          profile: String(d.profile || ''),
          cli: String(d.cli || ''),
        })
      } catch {
        // 门禁永不挡人
        if (alive) setGate(null)
      }
    }

    // 首次（含挂载）+ **定时重读**：宿主只有一份判定，但每个窗口必须自己重新读，
    // 否则会永远停在"打开那一刻"的结论 —— 实测两个窗口一个 required、一个 recommend（各自缓存了自己的旧结果）。
    // 窗口重新可见 / 获得焦点时也立刻重读，切回来就能看到最新结论。
    void pull()
    const timer = window.setInterval(() => { void pull() }, GATE_REFRESH_MS)
    const onWake = (): void => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void pull()
    }
    document.addEventListener('visibilitychange', onWake)
    window.addEventListener('focus', onWake)

    return () => {
      alive = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onWake)
      window.removeEventListener('focus', onWake)
    }
  }, [])
  // 页面 PV：每次进入/切回该视图计一次（1.5s 同页去重由 SDK 完成）
  useTrackPage(PAGE_BY_MODE[mode])

  // 停用页的复制命令：让用户一步拿到可粘贴的升级命令，而不是自己去拼
  const copyGateCmd = (): void => {
    try {
      void navigator.clipboard?.writeText(upgradeCommand(gate?.requiredMin || '', gate?.profile || '', gate?.cli || ''))
      setCopiedGateCmd(true)
      window.setTimeout(() => setCopiedGateCmd(false), 1500)
    } catch {
      /* 剪贴板不可用：不阻断，命令本身也显示在页面上 */
    }
  }

  return (
    <div
      style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}
      // Issue #27 R4：预热改由「鼠标真的进入 Grape Tab」触发，而不是模块加载即发请求
      onMouseEnter={() => prewarmRoot()}
    >
      <UiStyle />
      <div style={{ padding: '12px 16px 0', display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <SegmentedControl
            id={SEG_ID}
            value={mode}
            options={[
              { value: 'live', label: '实时' },
              { value: 'browse', label: '浏览' },
              { value: 'machine', label: '本机' },
            ]}
            onChange={(next) => setMode(next)}
            label="Grape 面板模式"
          />
        </div>
        <Button variant="outline" size="sm" onClick={() => { track('grape.feedback.open'); setFeedbackOpen(true) }}>反馈</Button>
      </div>

      <FeedbackDialog open={feedbackOpen} onClose={() => setFeedbackOpen(false)} />

      {/* 版本闸门横幅：required 不可关，recommend 可关 12h */}
      {gate ? <VersionGateBanner info={gate} /> : null}

      <div
        id={`${SEG_ID}-${mode}-panel`}
        role="tabpanel"
        style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}
      >
        {gate?.level === 'required' ? (
          // required：业务面板不渲染，换成卡片式升级指引（工具侧同样被拒，见宿主 pre-execute）
          <div style={{ padding: '20px 16px' }}>
            <div
              style={{
                border: '0.5px solid var(--dsw-alias-state-error-primary)',
                borderRadius: 2,
                background: 'var(--dsw-alias-bg-layer-2)',
                padding: '16px 18px',
                color: 'var(--dsw-alias-label-primary)',
                fontSize: 13,
                lineHeight: 1.8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 600, color: 'var(--dsw-alias-state-error-primary)' }}>Grape 面板已停用</span>
                <span style={{ fontVariantNumeric: 'tabular-nums', fontSize: 12, color: 'var(--dsw-alias-label-secondary)' }}>
                  {gate.installed || 'unknown'} → {gate.requiredMin}
                </span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary)', marginBottom: 10 }}>
                当前版本低于必须升级的版本，面板与 Grape 工具都已停用。按下面任一方式升级即可恢复。
              </div>
              <ol style={{ margin: '0 0 12px 18px', padding: 0, fontSize: 12, color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.9 }}>
                <li>插件市场 → 找到 Grape → 更新（推荐）</li>
                <li>或在终端执行 <code style={{ fontSize: 12 }}>{upgradeCommand(gate.requiredMin, gate.profile || '', gate.cli || '')}</code></li>
                <li>升级后重启客户端生效</li>
              </ol>
              <Button variant="outline" size="sm" onClick={copyGateCmd}>
                {copiedGateCmd ? '已复制' : '复制升级命令'}
              </Button>
            </div>
          </div>
        ) : mode === 'live' ? <GrapeFocusPanel /> : mode === 'browse' ? <GrapeBrowsePanel /> : <GrapeMachinePanel />}
      </div>
    </div>
  )
}