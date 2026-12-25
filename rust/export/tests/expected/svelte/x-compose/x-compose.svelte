<!-- Generated from x-compose.html. Do not edit. -->

<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { Person } from '../types'
  import XBox from '../x-box/x-box.svelte'
  import './x-compose.css'

  interface Props {
    people: Person[]
    show: boolean
    label?: string
    inner?: Snippet
    children?: Snippet
    onToggled?: (value: boolean | undefined) => void
    onStepped?: (value: number) => void
    onPicked?: (value: string) => void
  }

  let { people, show, label, inner, children, onToggled, onStepped, onPicked }: Props = $props()
</script>

<div class="compose" data-c-x-compose="">
  <XBox
  /><XBox>
    {#if show}shown{/if}
  </XBox
  ><XBox>{label}</XBox
  ><XBox>
    {#snippet icon()}{/snippet}
  </XBox
  ><XBox>
    {#snippet icon()}
      {#if show}
        <i data-c-x-compose="">mine</i>
      {/if}
    {/snippet}
  </XBox
  ><XBox>
    {@render inner?.()}
  </XBox
  ><XBox>
    {#if children}{@render children()}{:else}own fallback{/if}
  </XBox
  ><XBox
    open={true}
    count={7}
    tone="b"
    onToggle={(value) => onToggled?.(value)}
    onStep={(value) => onStepped?.(value)}
  >
    {#snippet icon()}<i data-c-x-compose="">mine</i> and text{/snippet}
    {#snippet children()}{" "}Some <i data-c-x-compose="">content</i>{/snippet}
  </XBox
  >{#each people as person (person.id)}
    <XBox open={show} onStep={() => onPicked?.(person.id)}>{person.name}</XBox
    >{#each person.tags as tag (tag)}
      <XBox>{tag}</XBox>
    {/each}
  {/each}
</div>
