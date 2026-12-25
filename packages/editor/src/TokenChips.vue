<script setup lang="ts">
import type { Offered, ValueKind } from './design'
import { shortLength } from './design'

/** The values of the design system for a field, at one click. */
defineProps<{ kind: ValueKind; items: readonly Offered[]; value: string }>()
const emit = defineEmits<{ pick: [reference: string] }>()
</script>

<template>
  <!-- The field keeps the focus. -->
  <div class="tokens" role="group" aria-label="Design values" @pointerdown.prevent>
    <button
      v-for="item in items" :key="item.name" type="button" tabindex="-1" :title="`${item.name}: ${item.resolved}`" :aria-label="item.name" :aria-pressed="value === item.reference"
      :class="{ dye: kind === 'color' }" @click="emit('pick', item.reference)"
    >
      <i v-if="kind === 'color'" :style="{ background: item.resolved }"></i>
      <span v-else aria-hidden="true">{{ shortLength(item.resolved) }}</span>
    </button>
  </div>
</template>
