<script setup lang="ts">
import ValueField from './ValueField.vue'
import type { ShownValue } from './values'

defineProps<{ values: readonly ShownValue[]; language: string | undefined }>()
const emit = defineEmits<{ change: [shown: ShownValue, value: string] }>()
</script>

<template>
  <section class="group">
    <h3>Values</h3>
    <div v-for="shown in values" :key="shown.label" class="shown">
      <ValueField :label="shown.label" class="stacked" :value="String(shown.value)" multiline @commit="emit('change', shown, $event)" />
      <p class="hint">
        {{ shown.source.kind === 'content' ? `In ${language}/${shown.source.file}` : 'Only in this example' }}
      </p>
    </div>
  </section>
</template>
