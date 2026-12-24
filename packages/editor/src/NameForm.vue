<script setup lang="ts">
import { ref } from 'vue'

const emit = defineEmits<{ create: [name: string] }>()
const name = ref('')

function submit(): void {
  if (name.value.trim() !== '') emit('create', name.value.trim())
}
</script>

<template>
  <form class="new" aria-label="New component" @submit.prevent="submit">
    <input v-model="name" aria-label="Name" placeholder="price-card" autocomplete="off" spellcheck="false" autofocus>
    <button type="submit">Create</button>
  </form>
</template>
