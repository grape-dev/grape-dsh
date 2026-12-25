/**
 * 版本更新横幅。
 *
 * 设计要点（2026-12-02 按用户反馈整改）：
 * - **提示条的价值是促成一个行动**：右侧必须有主 CTA（复制升级命令），
 *   而不是只留一个"把它关掉"的按钮；
 * - 信息分层：第一行图标 + 标题；第二行版本跳转（tabular-nums）+ 简短说明；
 * - 低饱和底色 + 语义边框收边，避免整块高饱和色压屏（原先像错误堆栈）；
 * - required 不可关闭；recommend 可关（12h 冷却，版本一变立即重现）。
 *
 * 约束（`npm run check:ui` 会卡）：只用 `--dsw-*` token、字号 11–18/20、圆角 0/2/999、不用 emoji。
 */
import { useEffect, useState, type ReactNode } from 'react'
import { upgradeTarget } from '../version-gate.js'

export type GateLevel = 'ok' | 'recommend' | 'required'

export interface VersionGateInfo {
  level: GateLevel
  installed: string
  recommendMin: string
  requiredMin: string
  /** 当前 profile 名（宿主下发）；用于拼 <cli> plugin --profile <name> add ... */
  profile?: string
  /** 当前应用的 CLI 名（宿主下发）：aishell / dsh，避免命令装到隔壁应用 */
  cli?: string
}

/** 关闭记录：值 `{ version, level, at }`；本地版本一变立即重新提示 */
const DISCARD_KEY = 'grape-dsh:version-gate:discard'
const DISCARD_HOURS = 12

interface DiscardRecord {
  version: string
  level: string
  at: number
}

function readDiscard(): DiscardRecord | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(DISCARD_KEY)
    if (!raw) return null
    const v = JSON.parse(raw) as { version?: unknown; level?: unknown; at?: unknown }
    if (typeof v.version !== 'string' || typeof v.at !== 'number') return null
    return { version: v.version, level: String(v.level ?? ''), at: v.at }
  } catch {
    return null
  }
}

function writeDiscard(version: string, level: string): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(DISCARD_KEY, JSON.stringify({ version, level, at: Date.now() }))
  } catch {
    /* 隐私模式：忽略，下次照常提示 */
  }
}

/** 现在是否还该提示（导出供单测/其它调用方复用） */
export function shouldShowGate(info: VersionGateInfo): boolean {
  if (!info || info.level === 'ok') return false
  if (info.level === 'required') return true   // 强制档：关掉也还会再弹
  const d = readDiscard()
  if (!d) return true
  if (d.version !== info.installed) return true   // 升过版本立即重新提示
  return Date.now() - d.at >= DISCARD_HOURS * 3600 * 1000
}

/**
 * 升级命令（用户可直接粘贴执行）。
 *
 * 必须是 `dsh plugin ... add`，**不能是裸 `pnpm add`**：
 * grape-dsh 依赖 @deepseek-ai/dsh-type-meta 等 DSH 内部包，它们只从 DSH 安装目录解析，
 * 在普通工程里执行 pnpm add 会 404（实测 ERR_PNPM_FETCH_404）。
 * `dsh plugin` 会把参数转发给 **profile 目录**里的 pnpm，依赖才能正确解析。
 */
export function upgradeCommand(target: string, profile = '', cli = ''): string {
  const v = String(target || '').trim()
  const p = String(profile || '').trim()
  const c = String(cli || '').trim() || 'dsh'
  const spec = v ? `@grape-dev/grape-dsh@${v}` : '@grape-dev/grape-dsh'
  // --profile 是必填：拿不到名字时给占位符，绝不生成一条缺参、必然报错的命令
  return `${c} plugin --profile ${p || '<你的 profile 名>'} add ${spec}`
}

/** 语义图标（内联 SVG，不用 emoji） */
function GateIcon({ required }: { required: boolean }): ReactNode {
  return required ? (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden fill="none">
      <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.4" />
      <path d="M4.2 11.8 11.8 4.2" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  ) : (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden fill="none">
      <path d="M8 12.5V3.5M4.2 7.3 8 3.5l3.8 3.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )
}

export function VersionGateBanner({ info }: { info: VersionGateInfo }): ReactNode {
  const [dismissed, setDismissed] = useState(false)
  const [copied, setCopied] = useState(false)

  // 版本/档位变化 → 重新评估（不沿用上一次的关闭态）
  useEffect(() => {
    setDismissed(false)
    setCopied(false)
  }, [info?.level, info?.installed])

  if (!info || info.level === 'ok') return null
  if (dismissed || !shouldShowGate(info)) return null

  const required = info.level === 'required'
  // required 命中时取 max(required, recommend)：一次引导到位，不让人经历两轮升级
  const target = upgradeTarget({
    level: info.level,
    requiredMin: info.requiredMin,
    recommendMin: info.recommendMin,
  })
  const cmd = upgradeCommand(target, info.profile, info.cli)
  const accent = required ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-state-warn-primary)'

  const title = required ? '当前版本已停用' : '有新版本可用'

  const copy = (): void => {
    try {
      void navigator.clipboard?.writeText(cmd)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      /* 剪贴板不可用：不阻断，命令本身也显示在停用页 */
    }
  }

  // 浓度定稿：与**真实图层 token** `--dsw-alias-bg-layer-2` 混 22% 语义色。
  // ⚠️ 踩过的坑：之前写的是 `--dsw-alias-bg-l1`，它不是 DSH 的真实 token（只出现在本仓库自写代码里），
  // 变量未定义 → 整条 color-mix 失效 → 退化成透明 → 「改了却看不出变化」。
  // 真实图层色是 bg-layer-1/2/3。10% 在浅色下≈浅奶油底、深色下≈极淡暗杏（22% 实测偏重）。
  const tint = `color-mix(in srgb, ${accent} 10%, var(--dsw-alias-bg-layer-2))`
  const edge = `color-mix(in srgb, ${accent} 45%, transparent)`
  return (
    <div
      role="status"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '10px 12px',
        gap: 12,
        boxSizing: 'border-box',
        margin: '6px 12px 16px',
        background: tint,
        border: `1px solid ${edge}`,
        borderRadius: 'var(--dsw-radius-sm)',
      }}
    >
      {/* 文案区：图标 + 标题（墨色）/ 版本跳转 + 说明（次要色） */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
        <span style={{ flex: 'none', display: 'flex', color: accent }}>
          <GateIcon required={required} />
        </span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--dsw-alias-label-primary)', lineHeight: 1.4 }}>
            {title}
          </span>
          <span style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.4 }}>
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>
              {info.installed || 'unknown'} → {target}
            </span>
            <span style={{ marginLeft: 8 }}>
              {required ? '面板与工具已停用，升级后重启恢复' : '建议升级后重启客户端生效'}
            </span>
          </span>
        </div>
      </div>

      {/* 按钮区：实心主按钮 + 透明次按钮 */}
      <div style={{ display: 'flex', gap: 8, flexShrink: 0, alignItems: 'center' }}>
        <button
          type="button"
          onClick={copy}
          style={{
            padding: '5px 10px',
            background: copied ? 'var(--dsw-alias-state-success-primary)' : accent,
            color: 'var(--dsw-alias-label-primary-foreground)',
            border: 'none',
            borderRadius: 'var(--dsw-radius-sm)',
            cursor: 'pointer',
            fontSize: 13,
            whiteSpace: 'nowrap',
          }}
        >
          {copied ? '已复制' : '复制升级命令'}
        </button>
        {required ? null : (
          <button
            type="button"
            onClick={() => {
              writeDiscard(info.installed, info.level)
              setDismissed(true)
            }}
            style={{
              padding: '5px 8px',
              background: 'transparent',
              color: 'var(--dsw-alias-label-secondary)',
              border: 'none',
              borderRadius: 'var(--dsw-radius-sm)',
              cursor: 'pointer',
              fontSize: 13,
              whiteSpace: 'nowrap',
            }}
          >
            稍后
          </button>
        )}
      </div>
    </div>
  )
}
