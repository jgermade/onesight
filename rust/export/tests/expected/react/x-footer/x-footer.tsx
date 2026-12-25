// Generated from x-footer.html. Do not edit.
import type { ReactNode } from 'react'
import './x-footer.css'

export interface XFooterProps {
  label: string
  footer?: ReactNode
}

export function XFooter({ label, footer }: XFooterProps) {
  return (
    <div data-c-x-footer="">{label} <footer className="footer" data-c-x-footer="">{footer}</footer></div>
  )
}
