<!-- Generated from views.json. Do not edit. -->

<!-- A view with what it shows, and what its code uses of Svelte. There is another one for each visit. -->
<script lang="ts">
  import { untrack, type Component } from 'svelte'
  import { codeOf, contextOf, listenersOf, propsOf, type View, type Visit } from './navigation'
__IMPORTS__
  const views: Record<View, Component<any>> = {
  __VIEWS__  }

  const { visit }: { visit: Visit } = $props()
  const { view } = untrack(() => visit)
  const Shown = views[view]
  const used = untrack(() => codeOf(view).use?.(contextOf(visit)) ?? {})
</script>

<Shown {...propsOf(visit)} {...used} {...listenersOf(visit)} />
