<!-- Generated from x-blocks.html. Do not edit. -->

<script lang="ts">
  import type { RichBlocks, RichText } from '../types'
  import './x-blocks.css'

  interface Props {
    body: RichBlocks
    title: RichText
    more?: RichBlocks
  }

  let { body, title, more }: Props = $props()
</script>

<article data-c-x-blocks="">
  <h2 data-c-x-blocks="rich">{@html title}</h2
  ><div class="body" data-c-x-blocks="blocks">{@html body}</div
  ><section data-c-x-blocks="blocks">{@html more ?? ''}</section
  ><p data-c-x-blocks="">own <em data-c-x-blocks="">em</em></p
  ><ul data-c-x-blocks="">
    <li data-c-x-blocks="">own</li>
  </ul>
</article>
