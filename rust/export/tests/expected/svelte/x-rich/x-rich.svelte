<!-- Generated from x-rich.html. Do not edit. -->

<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { RichText, Writer } from '../types'
  import './x-rich.css'

  interface Props {
    title: RichText
    note?: RichText
    people: Writer[]
    label?: RichText
    children?: Snippet
  }

  let { title, note, people, label = 'a <em>b</em>', children }: Props = $props()
</script>

<div class="rich" data-c-x-rich="">
  <h3 class="title" data-c-x-rich="rich">{@html title}</h3
  ><p data-c-x-rich="rich">{@html note ?? ''}</p
  >{#if note}
    <p data-c-x-rich="rich">{@html note ?? ''}</p>
  {/if
  }{#each people as person (person.id)}
    <li data-c-x-rich="rich">{@html person.bio}</li>
  {/each
  }<p data-c-x-rich=""><b data-c-x-rich="rich">{@html label}</b> plain <em data-c-x-rich="">own</em></p
  ><section data-c-x-rich="">
    {#if children}{@render children()}{:else}none{/if}
  </section>
</div>
