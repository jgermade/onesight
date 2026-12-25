// Generated from x-box.html. Do not edit.
import type { ReactNode } from 'react'
import './x-box.css'

export interface XBoxProps {
  tone?: 'a' | 'b'
  open?: boolean
  count?: number
  icon?: ReactNode
  children?: ReactNode
  onToggle?: (value: boolean | undefined) => void
  onStep?: (value: number) => void
}

export function XBox({
  tone = 'a',
  open,
  count = 0,
  icon,
  children,
  onToggle,
  onStep,
}: XBoxProps) {
  return (
    <span className="box" data-tone={tone} data-open={open} data-count={count} data-c-x-box="">
      {icon ?? <i data-c-x-box="">fallback icon</i>}
      {children ?? <>fallback text</>}
      <button type="button" onClick={() => onToggle?.(open)} data-c-x-box="">toggle</button>
      <button type="button" onClick={() => onStep?.(count)} data-c-x-box="">step</button>
    </span>
  )
}
