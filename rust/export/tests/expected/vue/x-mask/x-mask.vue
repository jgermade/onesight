<!-- Generated from x-mask.html. Do not edit. -->

<script setup lang="ts">
import { ref } from 'vue'
import { masked, unmasked } from '../mask'

defineProps<{
  phone: string
}>()

defineEmits<{
  typed: [value: string]
}>()

const text = ref<string>('12')
</script>

<template>
  <p>
    <input
      data-onesight-mask="0000 0000"
      :value="masked(text, '0000 0000')"
      @input="$emit('typed', unmasked(($event.currentTarget as HTMLInputElement).value)); text = unmasked(($event.currentTarget as HTMLInputElement).value)"
    >
    <input type="tel" data-onesight-mask="+00 000" :value="masked(phone, '+00 000')">
  </p>
</template>

<style scoped src="./x-mask.css"></style>
