<!-- Generated from x-box.html. Do not edit. -->

<script setup lang="ts">
withDefaults(defineProps<{
  tone?: 'a' | 'b'
  open?: boolean
  count?: number
}>(), {
  tone: 'a',
  open: undefined,
  count: 0,
})

defineEmits<{
  toggle: [value: boolean | undefined]
  step: [value: number]
}>()
</script>

<template>
  <span class="box" :data-tone="tone" :data-open="open" :data-count="count">
    <slot name="icon">
      <i>fallback icon</i>
    </slot>
    <slot>fallback text</slot>
    <button type="button" @click="$emit('toggle', open)">toggle</button>
    <button type="button" @click="$emit('step', count)">step</button>
  </span>
</template>

<style scoped src="./x-box.css"></style>
