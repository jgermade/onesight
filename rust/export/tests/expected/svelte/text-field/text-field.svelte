<!-- Generated from text-field.html. Do not edit. -->

<script lang="ts">
  import type { Snippet } from 'svelte'
  import './text-field.css'

  interface Props {
    id: string
    label: string
    value: string
    error?: string
    required?: boolean
    hint?: Snippet
    onChange?: (value: string) => void
    onLeave?: () => void
  }

  let { id, label, value, error, required = false, hint, onChange, onLeave }: Props = $props()
</script>

<div class="field" data-c-text-field="">
  <label for={id} data-c-text-field="">{label} {#if required}
    <span class="mark" data-c-text-field="">(required)</span>
  {/if}</label
  ><input
    id={id}
    type="text"
    value={value}
    required={required}
    oninput={(event) => onChange?.(event.currentTarget.value)}
    onblur={() => onLeave?.()}
    data-c-text-field=""
  />{#if error}
    <p class="error" role="alert" data-c-text-field="">{error}</p>
  {/if
  }{#if !error}
    {@render hint?.()}
  {/if}
</div>
