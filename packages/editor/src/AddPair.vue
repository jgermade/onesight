<script setup lang="ts">
import { ref, useId } from 'vue'

/** A form that adds a name with its value. */
defineProps<{ title: string; names?: readonly string[] }>()
const emit = defineEmits<{ add: [name: string, value: string] }>()

const id = useId()
const name = ref('')
const value = ref('')

function submit(): void {
  if (name.value.trim() === '') return
  emit('add', name.value.trim(), value.value.trim())
  name.value = ''
  value.value = ''
}
</script>

<template>
  <form class="add" :aria-label="title" @submit.prevent="submit">
    <input v-model="name" aria-label="Name" placeholder="name" autocomplete="off" spellcheck="false" :list="names ? id : undefined">
    <datalist v-if="names" :id="id"><option v-for="option in names" :key="option" :value="option"></option></datalist>
    <input v-model="value" aria-label="Value" placeholder="value" autocomplete="off" spellcheck="false">
    <button type="submit">Add</button>
  </form>
</template>
