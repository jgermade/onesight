<!-- Generated from x-text.html. Do not edit. -->

<script lang="ts">
  import type { Person } from '../types'
  import './x-text.css'

  interface Props {
    person: Person
    zero: number
    empty: string
    missing?: string
  }

  let { person, zero, empty, missing }: Props = $props()
</script>

<div data-c-x-text="">
  <p data-c-x-text="">{person.name} <b data-c-x-text="">bold</b><i data-c-x-text="">italic</i> <u data-c-x-text="">under</u> tail{" "}</p
  ><p data-c-x-text="">a b&nbsp;&nbsp;c &#123;x&#125; &#123;&#123; y &lt;z> &amp;amp; "q" 'r' \n</p
  ><p title="&quot;a&quot; &amp;lt; &#123;b} \ 'c'" data-c-x-text="">[{zero}][{empty}][{missing}][{missing?.length}]</p
  ><p data-c-x-text="">{person.boss?.name} {person.boss?.boss?.name} {person.boss?.tags?.length}</p
  ><pre data-c-x-text="">{"  "}kept{"   "}as{"\n    "}written {person.name}{"\n  "}<b data-c-x-text="">{" "}in{"  "}bold{" "}</b>{"\n"}</pre
  >{#if zero}
    <b data-c-x-text="">never</b>
  {/if
  }{#if !zero}text only {zero}{/if
  }{#if missing?.length}
    <b data-c-x-text="">never</b>
  {/if
  }{#each person.tags as tag (tag)}
    <b data-c-x-text="">{tag}</b>
  {/each
  }{#each person.boss?.tags as tag (tag)}{tag},{" "}{/each}
</div>
