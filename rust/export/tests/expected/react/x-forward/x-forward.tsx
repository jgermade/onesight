// Generated from x-forward.html. Do not edit.
import type { ReactNode } from 'react'
import { XBox } from '../x-box/x-box'
import { XField } from '../x-field/x-field'
import './x-forward.css'

export interface XForwardProps {
  event: string
  value: string
  icon?: ReactNode
  children?: ReactNode
  onOpen?: (value: string) => void
  onTyped?: (value: string) => void
}

export function XForward({ event, value, icon, children, onOpen, onTyped }: XForwardProps) {
  return (
    <div data-c-x-forward="">
      <XBox
        onToggle={() => onOpen?.(value)}
        icon={(
          <>
            {icon ?? <>{event}</>}
          </>
        )}
      >
        <>
          {children}
        </>
      </XBox>
      <XField value={value} text="plain" onPageChange={($value) => onOpen?.($value)} />
      <input
        type="text"
        value={value}
        onInput={($event) => onTyped?.($event.currentTarget.value)}
        data-c-x-forward=""
      />
    </div>
  )
}
