<!-- Generated from app-button.html. Do not edit. -->

<script setup lang="ts">
withDefaults(defineProps<{
  variant?: 'primary' | 'secondary'
  size?: 'sm' | 'md'
  disabled?: boolean
}>(), {
  variant: 'primary',
  size: 'md',
  disabled: false,
})

defineEmits<{
  press: []
}>()
</script>

<template>
  <button
    type="button"
    class="button"
    :data-variant="variant"
    :data-size="size"
    :disabled="disabled"
    @click="$emit('press')"
  >
    <slot>Button</slot>
  </button>
</template>

<style scoped src="./app-button.css"></style>
