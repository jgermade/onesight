<!-- Generated from x-footer.html. Do not edit. -->

<script setup lang="ts">
defineProps<{
  label: string
}>()
</script>

<template>
  <div>{{ label }} <footer class="footer"><slot name="footer"></slot></footer></div>
</template>

<style scoped src="./x-footer.css"></style>
