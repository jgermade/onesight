<!-- Generated from x-blocks.html. Do not edit. -->

<script setup lang="ts">
import type { RichBlocks, RichText } from '../types'

defineProps<{
  body: RichBlocks
  title: RichText
  more?: RichBlocks
}>()
</script>

<template>
  <article>
    <h2 data-c-x-blocks="rich" v-html="title"></h2>
    <div class="body" data-c-x-blocks="blocks" v-html="body"></div>
    <section data-c-x-blocks="blocks" v-html="more"></section>
    <p>own <em>em</em></p>
    <ul>
      <li>own</li>
    </ul>
  </article>
</template>

<style scoped src="./x-blocks.css"></style>
