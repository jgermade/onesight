<!-- Generated from x-attributes.html. Do not edit. -->

<script setup lang="ts">
withDefaults(defineProps<{
  on: boolean
  off: boolean
  maybe?: boolean
  text?: string
  n: number
}>(), {
  maybe: undefined,
})

defineEmits<{
  a: []
  b: [value: boolean | undefined]
  c: []
}>()
</script>

<template>
  <div
    :hidden="off"
    :data-on="on"
    :data-off="off"
    :data-maybe="maybe"
    data-empty=""
    data-bare=""
    :aria-hidden="off"
    :title="text"
    :tabindex="n"
  >
    <button type="button" :disabled="on" @click="$emit('a')">a</button>
    <button type="button" :disabled="maybe" @click="$emit('b', maybe)">b</button>
    <button type="button" disabled @click="$emit('c')">c</button>
    <details :open="on"><summary>s</summary>details</details>
    <video :playsinline="off ? '' : undefined" :controls="on" width="60" height="40"></video>
    <table>
      <tbody>
        <tr>
          <td colspan="2" rowspan="1">cell</td>
        </tr>
      </tbody>
    </table>
    <svg viewBox="0 0 20 20" width="40" height="40" xmlns:xlink="http://www.w3.org/1999/xlink">
      <defs>
        <linearGradient id="g">
          <stop offset="0" stop-color="red"></stop>
        </linearGradient>
      </defs>
      <circle cx="10" cy="10" r="8" fill="url(#g)" stroke="black" :stroke-width="n"></circle>
      <foreignObject width="10" height="10">
        <p>f</p>
      </foreignObject>
    </svg>
  </div>
</template>

<style scoped src="./x-attributes.css"></style>
