<script setup lang="ts">
/** What can be done with the selected node, next to it. */
defineProps<{
  /** An item of a list of the data, or a node of the component. */
  what: 'item' | 'element'
  canMoveBack: boolean
  canMoveForward: boolean
  /** The component to go into, if the node is one. */
  component: string | undefined
  /** Whether it is an image that can be another one. */
  isImage: boolean
}>()
const emit = defineEmits<{ enter: []; image: []; duplicate: []; move: [direction: -1 | 1]; remove: [] }>()
</script>

<template>
  <span class="node-tools" role="group" :aria-label="`Selected ${what}`">
    <button v-if="component" type="button" class="enter" :title="`Go into ${component} (double click)`" @click="emit('enter')">{{ component }} ›</button>
    <button v-if="isImage" type="button" class="enter" title="Change the image (double click)" @click="emit('image')">Change image</button>
    <button type="button" :aria-label="`Duplicate ${what}`" :title="`Duplicate ${what} (Ctrl+D)`" @click="emit('duplicate')">
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3" /></svg>
    </button>
    <button type="button" :aria-label="`Move ${what} back`" :title="`Move ${what} back (Alt+Up)`" :disabled="!canMoveBack" @click="emit('move', -1)">
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13V3M4 7l4-4 4 4" /></svg>
    </button>
    <button type="button" :aria-label="`Move ${what} forward`" :title="`Move ${what} forward (Alt+Down)`" :disabled="!canMoveForward" @click="emit('move', 1)">
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M4 9l4 4 4-4" /></svg>
    </button>
    <button type="button" :aria-label="`Delete ${what}`" :title="`Delete ${what} (Delete)`" @click="emit('remove')">
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.5h11M6 4.5v-2h4v2M4 4.5l.7 9h6.6l.7-9" /></svg>
    </button>
  </span>
</template>
