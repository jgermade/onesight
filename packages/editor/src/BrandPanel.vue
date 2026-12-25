<script setup lang="ts">
import { onMounted, ref, shallowRef, watch } from 'vue'
import AppIcon from './AppIcon.vue'
import type { Brand, BrandAction } from './project'

/** What the project shares with others: its brand. */
const props = defineProps<{ brand: Brand | undefined; component: string | undefined; isBusy: boolean }>()
const emit = defineEmits<{ act: [action: BrandAction]; logo: [file: File] }>()

const name = ref('')
const isNaming = ref(false)
const found = shallowRef<readonly { name: string; path: string }[]>([])
async function find(): Promise<void> {
  if (props.brand) return
  // Without the list, one can still be created.
  found.value = await fetch('/api/brands').then((response) => (response.ok ? response.json() : []), () => [])
}
onMounted(find)
watch(() => props.brand, find)

function onFile(event: Event): void {
  const input = event.currentTarget as HTMLInputElement
  const file = input.files?.[0]
  if (file) emit('logo', file)
  input.value = ''
}
</script>

<template>
  <section class="group brand" aria-label="Brand">
    <template v-if="brand">
      <div class="title">
        <h3><AppIcon name="brand" />{{ brand.name }}</h3>
        <label class="adder">{{ isBusy ? 'Adding…' : 'Add a logo' }}<input type="file" accept="image/*" :disabled="isBusy" @change="onFile"></label>
      </div>
      <ul v-if="brand.images.length > 0" class="logos" aria-label="Images of the brand">
        <li v-for="url in brand.images" :key="url"><img :src="url" :alt="decodeURIComponent(url.split('/').at(-1)!)"></li>
      </ul>
      <p class="hint">What has <AppIcon name="brand" /> is of the brand: a change in it is for all of its projects.</p>
      <div v-if="component" class="sharing">
        <span><b>{{ component }}</b> {{ brand.components.includes(component) ? 'is of the brand.' : 'is only in this project.' }}</span>
        <button v-if="brand.components.includes(component)" type="button" class="action" @click="emit('act', { action: 'copy', component })">Make a copy only for this project</button>
        <button v-else type="button" class="action" @click="emit('act', { action: 'share', component })">Share it with the brand</button>
      </div>
    </template>
    <template v-else>
      <div class="title"><h3>Brand</h3></div>
      <p class="hint">Projects of one brand share its values, logos and components.</p>
      <button v-for="{ name: known, path } in found" :key="path" type="button" class="action" :title="path" @click="emit('act', { action: 'use', path })">Use {{ known }}</button>
      <form v-if="isNaming" class="naming" aria-label="New brand" @submit.prevent="emit('act', { action: 'create', name })">
        <input v-model="name" aria-label="Name of the brand" placeholder="Name of the brand" autocomplete="off" @vue:mounted="$event.el.focus()">
        <button type="submit" class="action" :disabled="name.trim() === ''">Create</button>
      </form>
      <button v-else type="button" class="action" @click="isNaming = true">Create a brand</button>
    </template>
  </section>
</template>
