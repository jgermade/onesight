<!-- Generated from text-field.html. Do not edit. -->

<script setup lang="ts">
withDefaults(defineProps<{
  id: string
  label: string
  value: string
  error?: string
  required?: boolean
}>(), {
  required: false,
})

defineEmits<{
  change: [value: string]
  leave: []
}>()
</script>

<template>
  <div class="field">
    <label :for="id">{{ label }} <span v-if="required" class="mark">(required)</span></label>
    <input
      :id="id"
      type="text"
      :value="value"
      :required="required"
      @input="$emit('change', ($event.currentTarget as HTMLInputElement).value)"
      @blur="$emit('leave')"
    >
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <template v-if="!error">
      <slot name="hint"></slot>
    </template>
  </div>
</template>

<style scoped src="./text-field.css"></style>
