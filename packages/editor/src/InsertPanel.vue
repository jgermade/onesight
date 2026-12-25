<script setup lang="ts">
import { computed } from 'vue'
import AppIcon from './AppIcon.vue'
import { iconOfTag } from './icons'
import type { PaletteItem } from './palette'
import { ELEMENTS } from './palette'
import { endDrag, startDrag } from './place'

const props = defineProps<{ components: readonly PaletteItem[] }>()
const usable = computed(() => [...ELEMENTS, ...props.components.filter(({ problem }) => problem === undefined)])
const others = computed(() => props.components.filter(({ problem }) => problem !== undefined))
const emit = defineEmits<{ insert: [item: PaletteItem] }>()
</script>

<template>
  <div class="palette" role="group" aria-label="Insert">
    <button
      v-for="item in usable" :key="item.label" type="button" draggable="true" :class="{ instance: item.tag.includes('-') }"
      @click="emit('insert', item)" @dragstart="startDrag($event, item)" @dragend="endDrag"
    >
      <AppIcon :name="iconOfTag(item.tag)" /><span>{{ item.label }}</span>
    </button>
    <details v-if="others.length > 0">
      <summary>{{ others.length }} need other data</summary>
      <button v-for="item in others" :key="item.label" type="button" disabled :title="item.problem">{{ item.label }}</button>
    </details>
  </div>
</template>
