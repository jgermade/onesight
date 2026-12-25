<script setup lang="ts">
import type { IconName } from './icons'
import { ICONS } from './icons'

defineProps<{ name: IconName }>()
</script>

<template>
  <svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path :d="ICONS[name]" /></svg>
</template>
