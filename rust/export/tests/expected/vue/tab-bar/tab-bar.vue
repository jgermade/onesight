<!-- Generated from tab-bar.html. Do not edit. -->

<script setup lang="ts">
import type { Tab } from '../types'

withDefaults(defineProps<{
  label: string
  tabs: Tab[]
  orientation?: 'horizontal' | 'vertical'
}>(), {
  orientation: 'horizontal',
})

defineEmits<{
  select: [value: string]
}>()
</script>

<template>
  <nav class="tabs" :aria-label="label" :data-orientation="orientation">
    <button
      v-for="tab in tabs"
      :key="tab.id"
      type="button"
      class="tab"
      :aria-pressed="tab.active"
      @click="$emit('select', tab.id)"
    >{{ tab.label }} <span v-if="tab.badge" class="badge">{{ tab.badge }}</span></button>
    <slot name="actions"></slot>
  </nav>
</template>

<style scoped src="./tab-bar.css"></style>
