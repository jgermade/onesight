// Generated from x-attributes.html. Do not edit.
import './x-attributes.css'

export interface XAttributesProps {
  on: boolean
  off: boolean
  maybe?: boolean
  text?: string
  n: number
  onA?: () => void
  onB?: (value: boolean | undefined) => void
  onC?: () => void
}

export function XAttributes({ on, off, maybe, text, n, onA, onB, onC }: XAttributesProps) {
  return (
    <div
      hidden={off}
      data-on={on}
      data-off={off}
      data-maybe={maybe}
      data-empty=""
      data-bare=""
      aria-hidden={off}
      title={text}
      tabIndex={n}
      data-c-x-attributes=""
    >
      <button type="button" disabled={on} onClick={() => onA?.()} data-c-x-attributes="">a</button>
      <button type="button" disabled={maybe} onClick={() => onB?.(maybe)} data-c-x-attributes="">b</button>
      <button type="button" disabled onClick={() => onC?.()} data-c-x-attributes="">c</button>
      <details open={on} data-c-x-attributes=""><summary data-c-x-attributes="">s</summary>details</details>
      <video playsInline={off} controls={on} width="60" height="40" data-c-x-attributes="" />
      <table data-c-x-attributes="">
        <tbody data-c-x-attributes="">
          <tr data-c-x-attributes="">
            <td colSpan={2} rowSpan={1} data-c-x-attributes="">cell</td>
          </tr>
        </tbody>
      </table>
      <svg
        viewBox="0 0 20 20"
        width="40"
        height="40"
        xmlnsXlink="http://www.w3.org/1999/xlink"
        data-c-x-attributes=""
      >
        <defs data-c-x-attributes="">
          <linearGradient id="g" data-c-x-attributes="">
            <stop offset="0" stopColor="red" data-c-x-attributes="" />
          </linearGradient>
        </defs>
        <circle cx="10" cy="10" r="8" fill="url(#g)" stroke="black" strokeWidth={n} data-c-x-attributes="" />
        <foreignObject width="10" height="10" data-c-x-attributes="">
          <p data-c-x-attributes="">f</p>
        </foreignObject>
      </svg>
    </div>
  )
}
