<!-- Generated from app-button.html. Do not edit. -->

<script lang="ts">
  import type { Snippet } from 'svelte'
  import './app-button.css'

  interface Props {
    variant?: 'primary' | 'secondary'
    size?: 'sm' | 'md'
    disabled?: boolean
    children?: Snippet
    onPress?: () => void
  }

  let { variant = 'primary', size = 'md', disabled = false, children, onPress }: Props = $props()
</script>

<button
  type="button"
  class="button"
  data-variant={variant}
  data-size={size}
  disabled={disabled}
  onclick={() => onPress?.()}
  data-c-app-button=""
>
  {#if children}{@render children()}{:else}Button{/if}
</button>
