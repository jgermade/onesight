<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import AppIcon from './AppIcon.vue'
import { iconOfRow } from './icons'
import type { Place } from './place'
import { chooseEffect, dragged, endDrag, startDrag } from './place'
import type { Row } from './tree'
import { contains, idOf } from './tree'

const props = defineProps<{ rows: Row[]; selected: string | undefined; hovered: string | undefined; place: Place | undefined; holds: (row: Row) => boolean }>()
const emit = defineEmits<{ select: [id: string | undefined]; hover: [id: string | undefined]; place: [place: Place | undefined]; drop: [] }>()

const list = ref<HTMLElement>()

function onDragstart(event: DragEvent, row: Row): void {
  // The root element stays where it is.
  if (row.path.length < 2) return event.preventDefault()
  emit('select', row.id)
  startDrag(event, { label: row.name, tag: row.name, path: row.path })
}

function onDragover(event: DragEvent, row: Row): void {
  chooseEffect(event)
  if (!dragged.value) return
  const { top, height } = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const at = (event.clientY - top) / height
  const holds = props.holds(row)
  const kind = holds && (row.path.length < 2 || (at > 0.25 && at < 0.75)) ? 'inside' : at < 0.5 ? 'before' : 'after'
  emit('place', { kind, path: row.path })
}

const dropClass = (row: Row): string => (props.place && idOf(props.place.path) === row.id ? `drop-${props.place.kind}` : '')

function onKeydown(event: KeyboardEvent): void {
  if (event.altKey || event.ctrlKey || event.metaKey) return
  const index = props.rows.findIndex(({ id }) => id === props.selected)
  const row = props.rows[index]
  let target: Row | undefined
  switch (event.key) {
    case 'ArrowDown':
      target = props.rows[index + 1]
      break
    case 'ArrowUp':
      target = index === -1 ? props.rows.at(-1) : props.rows[index - 1]
      break
    case 'ArrowLeft':
      target = row && props.rows.find(({ id }) => id === idOf(row.path.slice(0, -1)))
      break
    case 'ArrowRight': {
      const next = props.rows[index + 1]
      target = row && next && contains(row.path, next.path) ? next : undefined
      break
    }
    case 'Home':
      target = props.rows[0]
      break
    case 'End':
      target = props.rows.at(-1)
      break
    default:
      return
  }
  event.preventDefault()
  if (target) emit('select', target.id)
}

watch(() => props.selected, async () => {
  await nextTick()
  const row = list.value?.querySelector<HTMLElement>('[aria-selected="true"]')
  row?.scrollIntoView({ block: 'nearest' })
  // Follow the selection with the focus only when the tree already has it.
  if (row && list.value?.contains(document.activeElement)) row.focus()
})
</script>

<template>
  <ul ref="list" class="tree" role="tree" aria-label="Nodes" @keydown="onKeydown" @pointerleave="emit('hover', undefined)" @dragover.prevent @drop.prevent="emit('drop')">
    <li
      v-for="(row, index) in rows"
      :key="row.id"
      role="treeitem"
      class="row"
      :class="[row.kind, { hovered: row.id === hovered }, dropClass(row)]"
      :style="{ '--depth': row.path.length - 1 }"
      :aria-level="row.path.length"
      :aria-selected="row.id === selected"
      :tabindex="row.id === selected || (selected === undefined && index === 0) ? 0 : -1"
      :data-node="row.id"
      :draggable="row.path.length > 1"
      @dragstart="onDragstart($event, row)"
      @dragend="endDrag"
      @dragover="onDragover($event, row)"
      @click="emit('select', row.id)"
      @pointerenter="emit('hover', row.id)"
    >
      <AppIcon :name="iconOfRow(row)" />
      <span class="name">{{ row.name }}</span>
      <span v-if="row.detail" class="detail">{{ row.detail }}</span>
    </li>
  </ul>
</template>
