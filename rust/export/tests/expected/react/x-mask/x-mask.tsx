// Generated from x-mask.html. Do not edit.
import { useState } from 'react'
import { masked, unmasked } from '../mask'
import './x-mask.css'

export interface XMaskProps {
  phone: string
  onTyped?: (value: string) => void
}

export function XMask({ phone, onTyped }: XMaskProps) {
  const [text, setText] = useState<string>('12')
  return (
    <p data-c-x-mask="">
      <input
        data-onesight-mask="0000 0000"
        value={masked(text, '0000 0000')}
        onInput={($event) => { onTyped?.(unmasked($event.currentTarget.value)); setText(unmasked($event.currentTarget.value)) }}
        data-c-x-mask=""
      />
      <input
        type="tel"
        data-onesight-mask="+00 000"
        value={masked(phone, '+00 000')}
        onChange={() => {}}
        data-c-x-mask=""
      />
    </p>
  )
}
