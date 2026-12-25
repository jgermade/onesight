<!-- Generated from invoice-table.html. Do not edit. -->

<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { InvoiceLine } from '../types'
  import AppButton from '../app-button/app-button.svelte'
  import './invoice-table.css'

  interface Props {
    lines: InvoiceLine[]
    total: string
    removable?: boolean
    caption?: Snippet
    empty?: Snippet
    footer?: Snippet
    onRemove?: (value: string) => void
  }

  let { lines, total, removable = false, caption, empty, footer, onRemove }: Props = $props()
</script>

<table class="invoice" data-c-invoice-table="">
  {@render caption?.()
  }<thead data-c-invoice-table="">
    <tr data-c-invoice-table="">
      <th scope="col" data-c-invoice-table="">Concept</th
      ><th scope="col" class="number" data-c-invoice-table="">Quantity</th
      ><th scope="col" class="number" data-c-invoice-table="">Amount</th
      >{#if removable}
        <th scope="col" data-c-invoice-table="">Actions</th>
      {/if}
    </tr>
  </thead
  ><tbody data-c-invoice-table="">
    {#each lines as line (line.id)}
      <tr data-c-invoice-table="">
        <td data-c-invoice-table="">{line.concept}</td
        ><td class="number" data-c-invoice-table="">{line.quantity}</td
        ><td class="number" data-c-invoice-table="">{line.amount}</td
        >{#if removable}
          <td data-c-invoice-table="">
            <AppButton variant="secondary" size="sm" onPress={() => onRemove?.(line.id)}>Remove</AppButton>
          </td>
        {/if}
      </tr
      >{#if line.note}
        <tr class="note" data-c-invoice-table="">
          <td colspan="4" data-c-invoice-table="">{line.note}</td>
        </tr>
      {/if}
    {/each
    }{#if !lines.length}
      {#if empty}{@render empty()}{:else}
        <tr data-c-invoice-table="">
          <td colspan="4" data-c-invoice-table="">No lines</td>
        </tr>
      {/if}
    {/if}
  </tbody
  ><tfoot data-c-invoice-table="">
    {#if footer}{@render footer()}{:else}
      <tr data-c-invoice-table="">
        <th scope="row" colspan="2" data-c-invoice-table="">Total</th
        ><td class="number" data-c-invoice-table="">{total}</td
        >{#if removable}
          <td data-c-invoice-table=""></td>
        {/if}
      </tr>
    {/if}
  </tfoot>
</table>
