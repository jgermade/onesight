// Generated from x-names.html. Do not edit.
import type { XBox as XBoxType } from '../types'
import { XBox } from '../x-box/x-box'
import './x-names.css'

export interface XNamesProps {
  box: XBoxType
  quote?: 'it' | 'a b'
}

export function XNames({ box, quote = 'a b' }: XNamesProps) {
  return (
    <p data-quote={quote} data-c-x-names="">
      <XBox>
        <>{box.id}</>
      </XBox>
    </p>
  )
}
