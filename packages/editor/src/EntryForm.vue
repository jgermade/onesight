<script setup lang="ts">
import { onMounted, ref, useTemplateRef } from 'vue'

/** Asks for the name of something new. */
const props = defineProps<{ label: string; placeholder?: string; value?: string; action?: string }>()
const emit = defineEmits<{ create: [name: string]; cancel: [] }>()
const name = ref(props.value ?? '')
const field = useTemplateRef<HTMLInputElement>('field')
onMounted(() => {
  field.value?.focus()
  field.value?.select()
})
</script>

<template>
  <form class="naming" :aria-label="label" @submit.prevent="emit('create', name)" @keydown.esc="emit('cancel')">
    <input ref="field" v-model="name" aria-label="Name" :placeholder="placeholder" maxlength="80" autocomplete="off">
    <button type="submit" class="action primary" :disabled="name.trim() === ''">{{ action ?? 'Create' }}</button>
    <button type="button" class="action" @click="emit('cancel')">Cancel</button>
  </form>
</template>
