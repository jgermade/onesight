<!-- Generated from x-field.html. Do not edit. -->

<script setup lang="ts">
defineProps<{
  value: string
  text: string
}>()

defineEmits<{
  pageChange: [value: string]
}>()
</script>

<template>
  <p title="}} {{ value">{{ value }} {{ text }} <button type="button" @click="$emit('pageChange', value)">&#123;&#123; go }}</button></p>
</template>

<style scoped src="./x-field.css"></style>
