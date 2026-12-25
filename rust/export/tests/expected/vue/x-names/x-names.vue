<!-- Generated from x-names.html. Do not edit. -->

<script setup lang="ts">
import type { XBox as XBoxType } from '../types'
import XBox from '../x-box/x-box.vue'

withDefaults(defineProps<{
  box: XBoxType
  quote?: 'it' | 'a b'
}>(), {
  quote: 'a b',
})
</script>

<template>
  <p :data-quote="quote">
    <XBox>{{ box.id }}</XBox>
  </p>
</template>

<style scoped src="./x-names.css"></style>
