<script setup lang="ts">
import { computed, onMounted, ref, useTemplateRef } from 'vue'
import { componentName } from './names'

/** `suggestions` are for who starts from nothing. */
defineProps<{ suggestions?: readonly string[] }>()
const emit = defineEmits<{ create: [name: string] }>()
const typed = ref('')
const name = computed(() => componentName(typed.value))
const field = useTemplateRef<HTMLInputElement>('field')
onMounted(() => field.value?.focus())

function submit(): void {
  if (name.value !== '') emit('create', name.value)
}
</script>

<template>
  <form class="new" aria-label="New component" @submit.prevent="submit">
    <input ref="field" v-model="typed" aria-label="Name" placeholder="Hero, price card…" autocomplete="off" spellcheck="false">
    <button type="submit">Create</button>
    <small v-if="name !== '' && name !== typed.trim()">It will be “{{ name }}”.</small>
    <div v-if="suggestions" class="suggestions" role="group" aria-label="To start with">
      <button v-for="suggestion in suggestions" :key="suggestion" type="button" @click="emit('create', componentName(suggestion))">{{ suggestion }}</button>
    </div>
  </form>
</template>
