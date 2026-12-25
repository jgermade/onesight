<script setup lang="ts">
import { ref, watch } from 'vue'

const props = defineProps<{ value: string }>()
const emit = defineEmits<{ commit: [value: string] }>()

const draft = ref(props.value)
let isTyping = false
// A change from outside does not take away what someone is typing.
watch(() => props.value, (value) => { if (!isTyping) draft.value = value })

function onInput(event: Event): void {
  draft.value = (event.currentTarget as HTMLInputElement).value
  isTyping = true
}
/** What is not right stays there, to be corrected. */
function onChange(): void {
  isTyping = false
  emit('commit', draft.value.trim())
}
</script>

<template>
  <input type="text" :value="draft" autocomplete="off" spellcheck="false" @input="onInput" @change="onChange">
</template>
