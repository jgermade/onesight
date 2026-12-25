<script setup lang="ts">
import { computed } from 'vue'
import type { Shade } from './shade'
import { parseShade, writeShade } from './shade'

const props = defineProps<{
  /** The layer as it is written, or empty. */
  value: string
  /** A color that makes the text easy to read. */
  suggested: string
  colors: readonly { readonly reference: string; readonly value: string }[]
}>()
const emit = defineEmits<{ preview: [value: string]; back: []; save: [value: string] }>()

const SIDES = [
  { side: undefined, label: 'Even' }, { side: 'to right', label: 'From the left' }, { side: 'to left', label: 'From the right' },
  { side: 'to bottom', label: 'From the top' }, { side: 'to top', label: 'From the bottom' },
] as const
const USUAL = 60

const saved = computed(() => parseShade(props.value))
const now = computed<Shade>(() => saved.value ?? { color: props.suggested, strength: 0, side: undefined })
/** All the colors, with the suggested one first. */
const choices = computed(() => {
  const own = props.colors.filter(({ reference }) => reference !== props.suggested)
  return [{ reference: props.suggested, value: props.colors.find(({ reference }) => reference === props.suggested)?.value ?? props.suggested }, ...own]
})
const nameOf = (color: string): string => (color.startsWith('var(') ? color.slice(4, -1) : color)

/** What a choice gives: one that cannot be seen yet gets the usual strength. */
const withChange = (change: Partial<Shade>): string => writeShade({ ...now.value, strength: now.value.strength || USUAL, ...change })
const forStrength = (strength: number): string => (strength === 0 ? '' : withChange({ strength }))
const amountOf = (event: Event): number => Number((event.currentTarget as HTMLInputElement).value)
</script>

<template>
  <div class="gradient">
    <label class="range">
      <input type="range" aria-label="Strength" min="0" max="100" step="5" :value="now.strength" @input="emit('preview', forStrength(amountOf($event)))" @change="emit('save', forStrength(amountOf($event)))">
      <output>{{ now.strength }}%</output>
    </label>
    <div class="options">
      <button
        v-for="{ side, label } in SIDES" :key="label" type="button" :title="label" :aria-label="label" :aria-pressed="saved !== undefined && saved.side === side"
        @pointerenter="emit('preview', withChange({ side }))" @pointerleave="emit('back')" @click="emit('save', withChange({ side }))"
      ><i class="sample" :style="{ background: side ? `linear-gradient(${side}, #14181c, #fff)` : '#6b737c' }"></i></button>
    </div>
    <div class="swatches row" role="group" aria-label="Color of the shade">
      <button
        v-for="color in choices" :key="color.reference" type="button" class="swatch" :style="{ '--color': color.value }"
        :title="nameOf(color.reference)" :aria-label="nameOf(color.reference)" :aria-pressed="saved?.color === color.reference"
        @pointerenter="emit('preview', withChange({ color: color.reference }))" @pointerleave="emit('back')" @click="emit('save', withChange({ color: color.reference }))"
      ></button>
    </div>
  </div>
</template>
