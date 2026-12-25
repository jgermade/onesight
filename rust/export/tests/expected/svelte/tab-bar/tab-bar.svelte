<!-- Generated from tab-bar.html. Do not edit. -->

<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { Tab } from '../types'
  import './tab-bar.css'

  interface Props {
    label: string
    tabs: Tab[]
    orientation?: 'horizontal' | 'vertical'
    actions?: Snippet
    onSelect?: (value: string) => void
  }

  let { label, tabs, orientation = 'horizontal', actions, onSelect }: Props = $props()
</script>

<nav class="tabs" aria-label={label} data-orientation={orientation} data-c-tab-bar="">
  {#each tabs as tab (tab.id)}
    <button
      type="button"
      class="tab"
      aria-pressed={tab.active}
      onclick={() => onSelect?.(tab.id)}
      data-c-tab-bar=""
    >{tab.label} {#if tab.badge}
      <span class="badge" data-c-tab-bar="">{tab.badge}</span>
    {/if}</button>
  {/each
  }{@render actions?.()}
</nav>
