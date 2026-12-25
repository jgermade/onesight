<!-- Generated from invoice-table.html. Do not edit. -->

<script setup lang="ts">
import type { InvoiceLine } from '../types'
import AppButton from '../app-button/app-button.vue'

withDefaults(defineProps<{
  lines: InvoiceLine[]
  total: string
  removable?: boolean
}>(), {
  removable: false,
})

defineEmits<{
  remove: [value: string]
}>()
</script>

<template>
  <table class="invoice">
    <slot name="caption"></slot>
    <thead>
      <tr>
        <th scope="col">Concept</th>
        <th scope="col" class="number">Quantity</th>
        <th scope="col" class="number">Amount</th>
        <th v-if="removable" scope="col">Actions</th>
      </tr>
    </thead>
    <tbody>
      <template v-for="line in lines" :key="line.id">
        <tr>
          <td>{{ line.concept }}</td>
          <td class="number">{{ line.quantity }}</td>
          <td class="number">{{ line.amount }}</td>
          <td v-if="removable">
            <AppButton variant="secondary" size="sm" @press="$emit('remove', line.id)">Remove</AppButton>
          </td>
        </tr>
        <tr v-if="line.note" class="note">
          <td colspan="4">{{ line.note }}</td>
        </tr>
      </template>
      <template v-if="!lines.length">
        <slot name="empty">
          <tr>
            <td colspan="4">No lines</td>
          </tr>
        </slot>
      </template>
    </tbody>
    <tfoot>
      <slot name="footer">
        <tr>
          <th scope="row" colspan="2">Total</th>
          <td class="number">{{ total }}</td>
          <td v-if="removable"></td>
        </tr>
      </slot>
    </tfoot>
  </table>
</template>

<style scoped src="./invoice-table.css"></style>
