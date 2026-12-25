<!-- Generated from x-forward.html. Do not edit. -->

<script lang="ts">
  import type { Snippet } from 'svelte'
  import XBox from '../x-box/x-box.svelte'
  import XField from '../x-field/x-field.svelte'
  import './x-forward.css'

  interface Props {
    event: string
    value: string
    icon?: Snippet
    children?: Snippet
    onOpen?: (value: string) => void
    onTyped?: (value: string) => void
  }

  let { event, value, icon, children, onOpen, onTyped }: Props = $props()
</script>

<div data-c-x-forward="">
  {#snippet icon_1()}
    {#if icon}{@render icon()}{:else}{event}{/if}
  {/snippet}{#snippet children_2()}
    {@render children?.()}
  {/snippet}<XBox onToggle={() => onOpen?.(value)} icon={icon_1} children={children_2}
  /><XField value={value} text="plain" onPageChange={(value) => onOpen?.(value)}
  /><input
    type="text"
    value={value}
    oninput={(event_) => onTyped?.(event_.currentTarget.value)}
    data-c-x-forward=""
   />
</div>
