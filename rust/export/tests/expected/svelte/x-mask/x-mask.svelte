<!-- Generated from x-mask.html. Do not edit. -->

<script lang="ts">
  import { masked, unmasked } from '../mask'
  import './x-mask.css'

  interface Props {
    phone: string
    onTyped?: (value: string) => void
  }

  let { phone, onTyped }: Props = $props()
  let text = $state<string>('12')
</script>

<p data-c-x-mask="">
  <input
    data-onesight-mask="0000 0000"
    value={masked(text, '0000 0000')}
    oninput={(event) => { onTyped?.(unmasked(event.currentTarget.value)); text = unmasked(event.currentTarget.value) }}
    data-c-x-mask=""
  /><input type="tel" data-onesight-mask="+00 000" value={masked(phone, '+00 000')} data-c-x-mask="" />
</p>
