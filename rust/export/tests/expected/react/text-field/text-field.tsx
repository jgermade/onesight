// Generated from text-field.html. Do not edit.
import type { ReactNode } from 'react'
import './text-field.css'

export interface TextFieldProps {
  id: string
  label: string
  value: string
  error?: string
  required?: boolean
  hint?: ReactNode
  onChange?: (value: string) => void
  onLeave?: () => void
}

export function TextField({
  id,
  label,
  value,
  error,
  required = false,
  hint,
  onChange,
  onLeave,
}: TextFieldProps) {
  return (
    <div className="field" data-c-text-field="">
      <label htmlFor={id} data-c-text-field="">{label} {required ? <span className="mark" data-c-text-field="">(required)</span> : null}</label>
      <input
        id={id}
        type="text"
        value={value}
        required={required}
        onInput={($event) => onChange?.($event.currentTarget.value)}
        onBlur={() => onLeave?.()}
        data-c-text-field=""
      />
      {error ? <p className="error" role="alert" data-c-text-field="">{error}</p> : null}
      {!error ? (
        <>
          {hint}
        </>
      ) : null}
    </div>
  )
}
