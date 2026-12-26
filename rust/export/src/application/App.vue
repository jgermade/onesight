<!-- Generated from views.json. Do not edit. -->

<script setup lang="ts">
import { defineComponent, h, nextTick, unref, watch, watchEffect, type Component, type PropType } from 'vue'
import './tokens.css'
import { codeOf, contextOf, headOf, isLoading, language, listenersOf, now, propsOf, restart, type View, type Visit } from './navigation'
__IMPORTS__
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
    const View = views[visit.view] as Component & { emits?: readonly string[] | Record<string, unknown> }
    const events = Array.isArray(View.emits) ? View.emits as readonly string[] : Object.keys(View.emits ?? {})
    const own = Object.fromEntries(Object.entries(used).map(([name, value]) => [name, unref(value)]))
    return h(View, { ...propsOf(visit), ...own, ...listenersOf(visit, events) })
  },
})

if (!now.value) void restart()

watchEffect(() => {
  const { title } = now.value ? headOf(now.value) : {}
  if (title) document.title = title
  if (language.value) document.documentElement.lang = language.value
})
/** Where each view was, to find it as it was. */
const places = new Map<number, number>()
watch(() => now.value?.id, async (id, last) => {
  if (last !== undefined) places.set(last, window.scrollY)
  await nextTick()
  if (last !== undefined && id !== undefined) window.scrollTo(0, places.get(id) ?? 0)
}, { flush: 'pre' })
</script>

<template>
  <Page v-if="now" :key="now.id" :visit="now" :aria-busy="isLoading || undefined" />
</template>
