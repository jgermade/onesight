<!-- Generated from x-form.html. Do not edit. -->

<script setup lang="ts">
defineProps<{
  value: string
  checked: boolean
  choice: string
  note?: string
}>()

defineEmits<{
  save: [value: string]
  typed: [value: string]
  enter: []
  exit: []
  check: [value: boolean]
  choose: [value: string]
  note2: [value: string]
}>()
</script>

<template>
  <form @submit.prevent="$emit('save', value)">
    <input
      type="text"
      :value="value"
      @input="$emit('typed', ($event.currentTarget as HTMLInputElement).value)"
      @focus="$emit('enter')"
      @blur="$emit('exit')"
    >
    <input type="text" value="initial &amp; static">
    <input type="number" :value="value.length">
    <input
      type="checkbox"
      value="v"
      :checked="checked"
      @change="$emit('check', ($event.currentTarget as HTMLInputElement).checked)"
    >
    <input type="checkbox" checked>
    <input type="checkbox" :checked="checked">
    <select :value="choice" @change="$emit('choose', ($event.currentTarget as HTMLSelectElement).value)">
      <option value="a">A</option>
      <option value="b">B</option>
    </select>
    <textarea
      :value="note"
      rows="2"
      @input="$emit('note2', ($event.currentTarget as HTMLTextAreaElement).value)"
    ></textarea>
    <textarea value="static"></textarea>
    <button type="submit">go</button>
  </form>
</template>

<style scoped src="./x-form.css"></style>
