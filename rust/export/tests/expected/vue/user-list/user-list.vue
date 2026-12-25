<!-- Generated from user-list.html. Do not edit. -->

<script setup lang="ts">
import type { User } from '../types'

withDefaults(defineProps<{
  title: string
  users: User[]
  compact?: boolean
}>(), {
  compact: false,
})

defineEmits<{
  select: [value: string]
}>()
</script>

<template>
  <section class="list" :data-compact="compact">
    <slot name="header">
      <h2>{{ title }}</h2>
    </slot>
    <ul>
      <li v-for="user in users" :key="user.id">
        <button type="button" @click="$emit('select', user.id)">{{ user.name }}</button>
        <small v-if="!compact">{{ user.email }}</small>
      </li>
    </ul>
    <template v-if="!users.length">
      <slot name="empty">No users</slot>
    </template>
  </section>
</template>

<style scoped src="./user-list.css"></style>
