<!-- Generated from views.json. Do not edit. -->

<script setup lang="ts">
import { defineComponent, h, unref, watch, type Component, type PropType } from 'vue'
__ROUTER__import './tokens.css'
import { snapshot } from './links'
import { arrive, begin, codeOf, contextOf, listenersOf, propsOf, type View, type Visit } from './navigation'
__PLACE_IMPORT____IMPORTS__
const views: Record<View, Component> = {
__VIEWS__}

/** A view with what it shows, and what its code uses of Vue. */
const Page = defineComponent({
  props: { visit: { type: Object as PropType<Visit>, required: true } },
  setup({ visit: first }) {
    const used = codeOf(first.view).use?.(contextOf(first)) ?? {}
    return { used }
  },
  render() {
    const { visit, used } = this
    const own = Object.fromEntries(Object.entries(used).map(([name, value]) => [name, unref(value)]))
    return h(views[visit.view], { ...propsOf(visit), ...own, ...listenersOf(visit) })
  },
})

begin(__PLACE__)
watch(() => snapshot.value.now?.id, arrive, { flush: 'post' })
</script>

<template>
  <Page v-if="snapshot.now" :key="snapshot.now.id" :visit="snapshot.now" />
</template>
