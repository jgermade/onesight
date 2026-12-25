// Generated from x-field.html. Do not edit.
import './x-field.css'

export interface XFieldProps {
  value: string
  text: string
  onPageChange?: (value: string) => void
}

export function XField({ value, text, onPageChange }: XFieldProps) {
  return (
    <p title="}} {{ value" data-c-x-field="">{value} {text} <button type="button" onClick={() => onPageChange?.(value)} data-c-x-field="">{"{{ go }}"}</button></p>
  )
}
