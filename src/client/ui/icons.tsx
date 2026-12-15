/**
 * 本地图标（P3）：从 Host primitives 的几何口径复刻，16px / currentColor。
 * 不 import 任何 Host Client 包。
 */
import type { ReactNode } from 'react'

export interface IconProps {
  size?: number
  className?: string
}

function svg(size: number, children: ReactNode, className?: string): ReactNode {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={className}
      style={{ display: 'block', flex: 'none' }}
    >
      {children}
    </svg>
  )
}

export function IconChevronRightOutlineRegular({ size = 16, className }: IconProps = {}): ReactNode {
  return svg(size, <path d="M6 3.5 10.5 8 6 12.5" />, className)
}

export function IconCloseOutlineRegular({ size = 16, className }: IconProps = {}): ReactNode {
  return svg(size, <><path d="M4 4l8 8" /><path d="M12 4l-8 8" /></>, className)
}

export function IconFolderCloseRegular({ size = 16, className }: IconProps = {}): ReactNode {
  return svg(size, <path d="M1.5 4.5h4l1.5 2h7.5v6.5h-13z" />, className)
}

export function IconFolderOpenRegular({ size = 16, className }: IconProps = {}): ReactNode {
  return svg(size, <path d="M1.5 4.5h4l1.5 2h6l-2 6.5h-9.5z" />, className)
}

export function IconSearchOutlineRegular({ size = 16, className }: IconProps = {}): ReactNode {
  return svg(size, <><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5 14 14" /></>, className)
}

export function IconPinOutlineRegular({ size = 16, className }: IconProps = {}): ReactNode {
  return svg(
    size,
    <>
      <path d="M8 1.8c-2.6 0-4.7 2.1-4.7 4.7 0 3.5 4.7 7.7 4.7 7.7s4.7-4.2 4.7-7.7c0-2.6-2.1-4.7-4.7-4.7z" />
      <circle cx="8" cy="6.5" r="1.7" />
    </>,
    className,
  )
}

export function IconPinFillRegular({ size = 16, className }: IconProps = {}): ReactNode {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden
      className={className}
      style={{ display: 'block', flex: 'none' }}
    >
      <path d="M8 1.8c-2.6 0-4.7 2.1-4.7 4.7 0 3.5 4.7 7.7 4.7 7.7s4.7-4.2 4.7-7.7c0-2.6-2.1-4.7-4.7-4.7zm0 6.6a1.9 1.9 0 1 1 0-3.8 1.9 1.9 0 0 1 0 3.8z" />
    </svg>
  )
}