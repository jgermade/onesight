<script setup lang="ts">
import { computed } from 'vue'
import { lookOf } from './styles'

const props = defineProps<{
  property: string
  label: string
  /** As the rule has it. */
  value: string
  options: readonly string[]
  /** What the element has now. */
  shown: CSSStyleDeclaration
}>()
const emit = defineEmits<{ commit: [value: string] }>()

const current = computed(() => {
  const value = props.shown.getPropertyValue(props.property)
  // The browser says it in its own way.
  const same: Record<string, string> = { normal: props.property === 'justify-content' ? 'start' : 'stretch', 'flex-start': 'start', 'flex-end': 'end', left: 'start', right: 'end' }
  return same[value] ?? value
})
const isKnown = computed(() => [...props.options, ''].includes(props.value) && props.options.includes(props.value || current.value))
/** Three lines for a text, and three pieces for what places them. */
const kind = computed(() => (props.property === 'text-align' ? 'lines' : 'flow'))
const pieces = computed(() => (props.property === 'align-self' ? 1 : props.property === 'flex-wrap' ? 5 : 3))
const nameOf = (value: string): string => value.replaceAll('-', ' ').replace(/^./, (letter) => letter.toUpperCase())
</script>

<template>
  <div class="value">
    <span class="label">{{ label }}</span>
    <div class="choices" role="group" :aria-label="label">
      <button
        v-for="option in options" :key="option" type="button" :title="nameOf(option)" :aria-label="nameOf(option)" :aria-pressed="value === option"
        :class="[property, { now: value === '' && current === option }]" @click="emit('commit', value === option ? '' : option)"
      >
        <span :class="kind" :style="lookOf(property, option, shown)"><i v-for="piece in pieces" :key="piece"></i></span>
      </button>
      <small v-if="!isKnown">{{ value || current }}</small>
    </div>
  </div>
</template>
