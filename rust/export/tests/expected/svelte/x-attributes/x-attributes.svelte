<!-- Generated from x-attributes.html. Do not edit. -->

<script lang="ts">
  import './x-attributes.css'

  interface Props {
    on: boolean
    off: boolean
    maybe?: boolean
    text?: string
    n: number
    onA?: () => void
    onB?: (value: boolean | undefined) => void
    onC?: () => void
  }

  let { on, off, maybe, text, n, onA, onB, onC }: Props = $props()
</script>

<div
  hidden={off}
  data-on={on}
  data-off={off}
  data-maybe={maybe}
  data-empty=""
  data-bare=""
  aria-hidden={off}
  title={text}
  tabindex={n}
  data-c-x-attributes=""
>
  <button type="button" disabled={on} onclick={() => onA?.()} data-c-x-attributes="">a</button
  ><button type="button" disabled={maybe} onclick={() => onB?.(maybe)} data-c-x-attributes="">b</button
  ><button type="button" disabled onclick={() => onC?.()} data-c-x-attributes="">c</button
  ><details open={on} data-c-x-attributes=""><summary data-c-x-attributes="">s</summary>details</details
  ><video playsinline={off} controls={on} width="60" height="40" data-c-x-attributes=""></video
  ><table data-c-x-attributes="">
    <tbody data-c-x-attributes="">
      <tr data-c-x-attributes="">
        <td colspan="2" rowspan="1" data-c-x-attributes="">cell</td>
      </tr>
    </tbody>
  </table
  ><svg
    viewBox="0 0 20 20"
    width="40"
    height="40"
    xmlns:xlink="http://www.w3.org/1999/xlink"
    data-c-x-attributes=""
  >
    <defs data-c-x-attributes="">
      <linearGradient id="g" data-c-x-attributes="">
        <stop offset="0" stop-color="red" data-c-x-attributes=""></stop>
      </linearGradient>
    </defs
    ><circle cx="10" cy="10" r="8" fill="url(#g)" stroke="black" stroke-width={n} data-c-x-attributes=""></circle
    ><foreignObject width="10" height="10" data-c-x-attributes="">
      <p data-c-x-attributes="">f</p>
    </foreignObject>
  </svg>
</div>
