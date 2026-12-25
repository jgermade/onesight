<script setup lang="ts">
import { ref } from 'vue'

/** Asks for the name of something new. */
defineProps<{ label: string; placeholder: string }>()
const emit = defineEmits<{ create: [name: string]; cancel: [] }>()
const name = ref('')
</script>

<template>
  <form class="naming" :aria-label="label" @submit.prevent="emit('create', name)" @keydown.esc="emit('cancel')">
    <input v-model="name" aria-label="Name" :placeholder="placeholder" maxlength="80" autocomplete="off" @vue:mounted="$event.el.focus()">
    <button type="submit" class="action primary" :disabled="name.trim() === ''">Create</button>
    <button type="button" class="action" @click="emit('cancel')">Cancel</button>
  </form>
</template>
