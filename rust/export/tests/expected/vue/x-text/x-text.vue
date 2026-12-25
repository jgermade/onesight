<!-- Generated from x-text.html. Do not edit. -->

<script setup lang="ts">
import type { Person } from '../types'

defineProps<{
  person: Person
  zero: number
  empty: string
  missing?: string
}>()
</script>

<template>
  <div>
    <p>{{ person.name }} <b>bold</b><i>italic</i> <u>under</u> tail </p>
    <p>a b&nbsp;&nbsp;c &#123;x} &#123;&#123; y &lt;z> &amp;amp; "q" 'r' \n</p>
    <p title="&quot;a&quot; &amp;lt; {b} \ 'c'">[{{ zero }}][{{ empty }}][{{ missing }}][{{ missing?.length }}]</p>
    <p>{{ person.boss?.name }} {{ person.boss?.boss?.name }} {{ person.boss?.tags?.length }}</p>
    <pre>  kept   as
    written {{ person.name }}
  <b> in  bold </b>
</pre>
    <b v-if="zero">never</b>
    <template v-if="!zero">text only {{ zero }}</template>
    <b v-if="missing?.length">never</b>
    <b v-for="tag in person.tags" :key="tag">{{ tag }}</b>
    <template v-for="tag in person.boss?.tags" :key="tag">{{ tag }}, </template>
  </div>
</template>

<style scoped src="./x-text.css"></style>
