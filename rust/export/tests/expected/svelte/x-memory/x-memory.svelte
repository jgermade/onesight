<!-- Generated from x-memory.html. Do not edit. -->

<script lang="ts">
  import '../away'
  import './x-memory.css'

  interface Props {
    label: string
    setIsOpen?: string
    onTold?: (value: string) => void
    onTyped?: (value: string) => void
  }

  let { label, setIsOpen, onTold, onTyped }: Props = $props()
  let isOpen = $state<boolean>(false)
  let text = $state<string>('a; b')
  let size = $state<'s' | 'l'>('s')
</script>

<div
  data-size={size}
  {...{ onescape: () => isOpen = false }}
  data-onesight-hears="escape"
  data-c-x-memory=""
>
  <button
    type="button"
    aria-expanded={isOpen}
    onclick={() => { onTold?.(label); isOpen = !isOpen }}
    data-c-x-memory=""
  >{label}</button
  >{#if isOpen}
    <input
      value={text}
      oninput={(event) => { onTyped?.(event.currentTarget.value); text = event.currentTarget.value }}
      data-c-x-memory=""
    /><p data-c-x-memory="">{text}{setIsOpen}</p>
  {/if
  }<form onsubmit={(event) => { event.preventDefault(); size = 'l'; text = '' }} data-c-x-memory="">
    <button data-c-x-memory="">Send</button>
  </form>
</div>
