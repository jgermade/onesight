// Generated from invoice-table.html. Do not edit.
import { Fragment, type ReactNode } from 'react'
import type { InvoiceLine } from '../types'
import { AppButton } from '../app-button/app-button'
import './invoice-table.css'

export interface InvoiceTableProps {
  lines: InvoiceLine[]
  total: string
  removable?: boolean
  caption?: ReactNode
  empty?: ReactNode
  footer?: ReactNode
  onRemove?: (value: string) => void
}

export function InvoiceTable({
  lines,
  total,
  removable = false,
  caption,
  empty,
  footer,
  onRemove,
}: InvoiceTableProps) {
  return (
    <table className="invoice" data-c-invoice-table="">
      {caption}
      <thead data-c-invoice-table="">
        <tr data-c-invoice-table="">
          <th scope="col" data-c-invoice-table="">Concept</th>
          <th scope="col" className="number" data-c-invoice-table="">Quantity</th>
          <th scope="col" className="number" data-c-invoice-table="">Amount</th>
          {removable ? <th scope="col" data-c-invoice-table="">Actions</th> : null}
        </tr>
      </thead>
      <tbody data-c-invoice-table="">
        {lines.map((line) => (
          <Fragment key={line.id}>
            <tr data-c-invoice-table="">
              <td data-c-invoice-table="">{line.concept}</td>
              <td className="number" data-c-invoice-table="">{line.quantity}</td>
              <td className="number" data-c-invoice-table="">{line.amount}</td>
              {removable ? (
                <td data-c-invoice-table="">
                  <AppButton variant="secondary" size="sm" onPress={() => onRemove?.(line.id)}>Remove</AppButton>
                </td>
              ) : null}
            </tr>
            {line.note ? (
              <tr className="note" data-c-invoice-table="">
                <td colSpan={4} data-c-invoice-table="">{line.note}</td>
              </tr>
            ) : null}
          </Fragment>
        ))}
        {!lines.length ? (
          <>
            {empty ?? (
              <tr data-c-invoice-table="">
                <td colSpan={4} data-c-invoice-table="">No lines</td>
              </tr>
            )}
          </>
        ) : null}
      </tbody>
      <tfoot data-c-invoice-table="">
        {footer ?? (
          <tr data-c-invoice-table="">
            <th scope="row" colSpan={2} data-c-invoice-table="">Total</th>
            <td className="number" data-c-invoice-table="">{total}</td>
            {removable ? <td data-c-invoice-table="" /> : null}
          </tr>
        )}
      </tfoot>
    </table>
  )
}
