<!-- Generated from x-memory.html. Do not edit. -->

<script setup lang="ts">
import { ref } from 'vue'
import '../away'

defineProps<{
  label: string
  setIsOpen?: string
}>()

defineEmits<{
  told: [value: string]
  typed: [value: string]
}>()

const isOpen = ref<boolean>(false)
const text = ref<string>('a; b')
const size = ref<'s' | 'l'>('s')
</script>

<template>
  <div :data-size="size" @escape="isOpen = false" data-onesight-hears="escape">
    <button type="button" :aria-expanded="isOpen" @click="$emit('told', label); isOpen = !isOpen">{{ label }}</button>
    <template v-if="isOpen">
      <input
        :value="text"
        @input="$emit('typed', ($event.currentTarget as HTMLInputElement).value); text = ($event.currentTarget as HTMLInputElement).value"
      >
      <p>{{ text }}{{ setIsOpen }}</p>
    </template>
    <form @submit.prevent="size = 'l'; text = ''">
      <button>Send</button>
    </form>
  </div>
</template>

<style scoped src="./x-memory.css"></style>
