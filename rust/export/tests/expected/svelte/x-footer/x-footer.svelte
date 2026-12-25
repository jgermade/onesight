<!-- Generated from x-footer.html. Do not edit. -->

<script lang="ts">
  import type { Snippet } from 'svelte'
  import './x-footer.css'

  interface Props {
    label: string
    footer?: Snippet
  }

  let { label, footer }: Props = $props()
</script>

<div data-c-x-footer="">{label} <footer class="footer" data-c-x-footer="">
  {@render footer?.()}
</footer></div>
