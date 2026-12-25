<!-- Generated from x-box.html. Do not edit. -->

<script lang="ts">
  import type { Snippet } from 'svelte'
  import './x-box.css'

  interface Props {
    tone?: 'a' | 'b'
    open?: boolean
    count?: number
    icon?: Snippet
    children?: Snippet
    onToggle?: (value: boolean | undefined) => void
    onStep?: (value: number) => void
  }

  let { tone = 'a', open, count = 0, icon, children, onToggle, onStep }: Props = $props()
</script>

<span class="box" data-tone={tone} data-open={open} data-count={count} data-c-x-box="">
  {#if icon}{@render icon()}{:else}
    <i data-c-x-box="">fallback icon</i>
  {/if
  }{#if children}{@render children()}{:else}fallback text{/if
  }<button type="button" onclick={() => onToggle?.(open)} data-c-x-box="">toggle</button
  ><button type="button" onclick={() => onStep?.(count)} data-c-x-box="">step</button>
</span>
