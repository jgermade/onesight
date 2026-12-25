// Generated from app-button.html. Do not edit.
import type { ReactNode } from 'react'
import './app-button.css'

export interface AppButtonProps {
  variant?: 'primary' | 'secondary'
  size?: 'sm' | 'md'
  disabled?: boolean
  children?: ReactNode
  onPress?: () => void
}

export function AppButton({
  variant = 'primary',
  size = 'md',
  disabled = false,
  children,
  onPress,
}: AppButtonProps) {
  return (
    <button
      type="button"
      className="button"
      data-variant={variant}
      data-size={size}
      disabled={disabled}
      onClick={() => onPress?.()}
      data-c-app-button=""
    >
      {children ?? <>Button</>}
    </button>
  )
}
