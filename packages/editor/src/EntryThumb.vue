<script setup lang="ts">
import { computed, provide } from 'vue'
import ComponentThumb from './ComponentThumb.vue'
import type { Look } from './entries'
import { THUMBS } from './thumbs'

/** The miniature of a project: its main component. */
const props = defineProps<{ main: NonNullable<Look['main']> }>()
provide(THUMBS, computed(() => props.main.thumbs))
</script>

<template>
  <ComponentThumb :name="main.name" />
</template>
