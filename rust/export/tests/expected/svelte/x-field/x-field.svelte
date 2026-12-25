<!-- Generated from x-field.html. Do not edit. -->

<script lang="ts">
  import './x-field.css'

  interface Props {
    value: string
    text: string
    onPageChange?: (value: string) => void
  }

  let { value, text, onPageChange }: Props = $props()
</script>

<p title="}} &#123;&#123; value" data-c-x-field="">{value} {text} <button type="button" onclick={() => onPageChange?.(value)} data-c-x-field="">&#123;&#123; go &#125;&#125;</button></p>
