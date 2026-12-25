<!-- Generated from x-names.html. Do not edit. -->

<script lang="ts">
  import type { XBox as XBoxType } from '../types'
  import XBox from '../x-box/x-box.svelte'
  import './x-names.css'

  interface Props {
    box: XBoxType
    quote?: 'it' | 'a b'
  }

  let { box, quote = 'a b' }: Props = $props()
</script>

<p data-quote={quote} data-c-x-names="">
  <XBox>{box.id}</XBox>
</p>
