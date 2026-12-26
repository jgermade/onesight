<!-- Generated from views.json. Do not edit. -->

<script lang="ts">
  import { untrack } from 'svelte'
  import './tokens.css'
  import { snapshotNow } from './links.svelte'
  import { arrive, begin } from './navigation'
  import Page from './Page.svelte'
__PLACE_IMPORT__
  begin(__PLACE__)
  const visit = $derived(snapshotNow().now)
  const id = $derived(visit?.id)
  $effect(() => {
    if (id) untrack(arrive)
  })
</script>

{#key id}
  {#if visit}<Page {visit} />{/if}
{/key}
