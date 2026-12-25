<!-- Generated from x-forward.html. Do not edit. -->

<script setup lang="ts">
import XBox from '../x-box/x-box.vue'
import XField from '../x-field/x-field.vue'

defineProps<{
  event: string
  value: string
}>()

defineEmits<{
  open: [value: string]
  typed: [value: string]
}>()
</script>

<template>
  <div>
    <XBox @toggle="$emit('open', value)">
      <template #icon>{{ '' }}<slot name="icon">{{ event }}</slot></template>
      <template #default>{{ '' }}<slot></slot></template>
    </XBox>
    <XField :value="value" text="plain" @pageChange="$emit('open', $event)" />
    <input
      type="text"
      :value="value"
      @input="$emit('typed', ($event.currentTarget as HTMLInputElement).value)"
    >
  </div>
</template>

<style scoped src="./x-forward.css"></style>
