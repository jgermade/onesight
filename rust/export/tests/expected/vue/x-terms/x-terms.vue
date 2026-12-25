<!-- Generated from x-terms.html. Do not edit. -->

<script setup lang="ts">
import type { RichBlocks } from '../types'

defineProps<{
  body: RichBlocks
}>()
</script>

<template>
  <section data-c-x-terms="blocks" v-html="body"></section>
</template>

<style scoped src="./x-terms.css"></style>
