// Generated from x-terms.html. Do not edit.
import type { RichBlocks } from '../types'
import './x-terms.css'

export interface XTermsProps {
  body: RichBlocks
}

export function XTerms({ body }: XTermsProps) {
  return (
    <section data-c-x-terms="blocks" dangerouslySetInnerHTML={{ __html: body }} />
  )
}
