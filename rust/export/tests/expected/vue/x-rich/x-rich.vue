<!-- Generated from x-rich.html. Do not edit. -->

<script setup lang="ts">
import type { RichText, Writer } from '../types'

withDefaults(defineProps<{
  title: RichText
  note?: RichText
  people: Writer[]
  label?: RichText
}>(), {
  label: 'a <em>b</em>',
})
</script>

<template>
  <div class="rich">
    <h3 class="title" data-c-x-rich="rich" v-html="title"></h3>
    <p data-c-x-rich="rich" v-html="note"></p>
    <p v-if="note" data-c-x-rich="rich" v-html="note"></p>
    <li v-for="person in people" :key="person.id" data-c-x-rich="rich" v-html="person.bio"></li>
    <p><b data-c-x-rich="rich" v-html="label"></b> plain <em>own</em></p>
    <section>
      <slot>none</slot>
    </section>
  </div>
</template>

<style scoped src="./x-rich.css"></style>
