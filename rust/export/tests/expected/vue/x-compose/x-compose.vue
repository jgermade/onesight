<!-- Generated from x-compose.html. Do not edit. -->

<script setup lang="ts">
import type { Person } from '../types'
import XBox from '../x-box/x-box.vue'

defineProps<{
  people: Person[]
  show: boolean
  label?: string
}>()

defineEmits<{
  toggled: [value: boolean | undefined]
  stepped: [value: number]
  picked: [value: string]
}>()
</script>

<template>
  <div class="compose">
    <XBox />
    <XBox>
      <template #default>{{ '' }}<template v-if="show">shown</template></template>
    </XBox>
    <XBox>{{ label }}</XBox>
    <XBox>
      <template #icon>{{ '' }}</template>
    </XBox>
    <XBox>
      <template #icon>{{ '' }}<i v-if="show">mine</i></template>
    </XBox>
    <XBox>
      <template #default>{{ '' }}<slot name="inner"></slot></template>
    </XBox>
    <XBox>
      <template #default>{{ '' }}<slot>own fallback</slot></template>
    </XBox>
    <XBox
      :open="true"
      :count="7"
      tone="b"
      @toggle="$emit('toggled', $event)"
      @step="$emit('stepped', $event)"
    >
      <template #icon><i>mine</i> and text</template>
      <template #default> Some <i>content</i></template>
    </XBox>
    <template v-for="person in people" :key="person.id">
      <XBox :open="show" @step="$emit('picked', person.id)">{{ person.name }}</XBox>
      <XBox v-for="tag in person.tags" :key="tag">{{ tag }}</XBox>
    </template>
  </div>
</template>

<style scoped src="./x-compose.css"></style>
