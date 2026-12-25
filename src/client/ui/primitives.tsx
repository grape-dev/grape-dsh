/**
 * 本地 UI 基元（P3）：Button / Input / Tag / StateDot / SegmentedControl / Modal /
 * writeClipboard，以及 `UiStyle`（把 `UI_CSS` 作为 React `<style>` 渲染）。
 *
 * 为什么自己实现：DSH 官方要求插件**不得** import `@deepseek-ai/dsh-client-ui-*`
 * 这些 Host Client 包（它们会变，组件抛错会让整个 slot 变白）。这里按官方 CSS 的
 * token 规则复刻，行为只保留 grape-dsh 用到的部分。
 */
import {
  useEffect,
  useRef,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react'
import { UI_CSS } from './styles.js'
import { IconCloseOutlineRegular } from './icons.js'

export * from './icons.js'

export function UiStyle(): ReactNode {
  return <style>{UI_CSS}</style>
}

// ── Button ──

export type ButtonVariant = 'primary' | 'ghost' | 'outline' | 'toolbar'
export type ButtonSize = 'md' | 'sm'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
}

export function Button({ variant = 'ghost', size = 'md', className = '', type = 'button', ...rest }: ButtonProps): ReactNode {
  return <button type={type} className={`gu-btn ${size} ${variant} ${className}`.trim()} {...rest} />
}

// ── Input ──

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  icon?: ReactNode
}

export function Input({ icon, className = '', ...rest }: InputProps): ReactNode {
  return (
    <span className="gu-input-wrap">
      {icon ? <span className="gu-input-icon">{icon}</span> : null}
      <input className={`gu-input ${className}`.trim()} {...rest} />
    </span>
  )
}

// ── Tag ──

export type TagTone = 'outline' | 'solid' | 'neutral' | 'quiet' | 'success' | 'info' | 'warning' | 'danger'

export function Tag({ tone = 'neutral', title, children }: { tone?: TagTone; title?: string; children: ReactNode }): ReactNode {
  return <span className="gu-tag" data-tone={tone} title={title}>{children}</span>
}

// ── StateDot ──

export type StateDotState = 'done' | 'warning' | 'error' | 'idle' | 'ongoing'

export function StateDot({ state, size = 10 }: { state: StateDotState; size?: number }): ReactNode {
  if (state === 'ongoing') {
    return (
      <svg className="gu-dot-spinner" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
        <g className="gu-dot-spinner-motion">
          <circle className="gu-dot-track" cx="8" cy="8" r="6" />
          <circle className="gu-dot-arc" cx="8" cy="8" r="6" />
        </g>
      </svg>
    )
  }
  return <span className="gu-dot" data-state={state} style={{ width: size, height: size }} aria-hidden />
}

// ── SegmentedControl ──

export interface SegmentedOption<T extends string = string> {
  value: T
  label: string
  disabled?: boolean
}

export interface SegmentedControlProps<T extends string = string> {
  id: string
  value: T
  options: readonly SegmentedOption<T>[]
  onChange: (value: T) => void
  label: string
  disabled?: boolean
}

export function SegmentedControl<T extends string = string>(
  { id, value, options, onChange, label, disabled = false }: SegmentedControlProps<T>,
): ReactNode {
  const index = Math.max(0, options.findIndex((o) => o.value === value))
  const style = { '--gu-count': options.length, '--gu-index': index } as CSSProperties
  return (
    <div className="gu-seg" role="tablist" aria-label={label} style={style}>
      <span className="gu-seg-indicator" aria-hidden />
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          id={`${id}-${o.value}`}
          aria-controls={`${id}-${o.value}-panel`}
          aria-selected={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          disabled={disabled || o.disabled === true}
          className="gu-seg-tab"
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
            e.preventDefault()
            const dir = e.key === 'ArrowRight' ? 1 : -1
            let n = i
            for (let k = 0; k < options.length; k += 1) {
              n = (n + dir + options.length) % options.length
              if (!options[n].disabled) { onChange(options[n].value); break }
            }
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

// ── Modal ──

export interface ModalProps {
  open: boolean
  onClose: () => void
  title: string
  closeLabel: string
  description?: string
  children?: ReactNode
  footer?: ReactNode
  /** 额外卡片 class（用于按场景调宽，如反馈弹窗对齐 Host 的 488px） */
  className?: string
}

export function Modal({ open, onClose, title, closeLabel, description, children, footer, className = '' }: ModalProps): ReactNode {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    if (!open) return
    const previous = document.activeElement as HTMLElement | null
    const root = rootRef.current
    const initial = root?.querySelector<HTMLElement>('[data-modal-autofocus]')
    ;(initial ?? root)?.focus?.()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      closeRef.current()
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      previous?.focus?.()
    }
  }, [open])

  if (!open) return null
  return (
    <div className="gu-modal-root">
      <div className="gu-modal-mask" onClick={() => closeRef.current()} />
      <div className={`gu-modal ${className}`.trim()} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={rootRef}>
        <div className="gu-modal-header">
          <h2 className="gu-modal-title">{title}</h2>
          <button type="button" className="gu-modal-close" aria-label={closeLabel} onClick={() => closeRef.current()}>
            <IconCloseOutlineRegular />
          </button>
        </div>
        {description ? <p className="gu-modal-description">{description}</p> : null}
        <div className="gu-modal-body">{children}</div>
        {footer ? <div className="gu-modal-footer">{footer}</div> : null}
      </div>
    </div>
  )
}

// ── Clipboard ──

export async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch { /* 回退到 execCommand */ }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.documentElement.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}