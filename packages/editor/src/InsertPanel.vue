<script setup lang="ts">
import type { PaletteItem } from './palette'
import { ELEMENTS } from './palette'
import { endDrag, startDrag } from './place'

defineProps<{ components: readonly PaletteItem[] }>()
const emit = defineEmits<{ insert: [item: PaletteItem] }>()
</script>

<template>
  <div class="palette" role="group" aria-label="Insert">
    <button
      v-for="item in [...ELEMENTS, ...components]" :key="item.label" type="button" :draggable="!item.problem"
      :disabled="item.problem !== undefined" :title="item.problem" :class="{ instance: item.tag.includes('-') }"
      @click="emit('insert', item)" @dragstart="startDrag($event, item)" @dragend="endDrag"
    >
      {{ item.label }}
    </button>
  </div>
</template>
