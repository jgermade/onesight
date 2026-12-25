<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, useTemplateRef } from 'vue'
import AppIcon from './AppIcon.vue'
import type { Choice, ImageGroup, SiteImage } from './images'
import { choiceOf, groupImages, sizeOf } from './images'

const props = defineProps<{
  /** Address of the image that is shown now. */
  current: string | undefined
  isBusy: boolean
}>()
const emit = defineEmits<{ choose: [choice: Choice]; file: [file: File]; close: [] }>()

const dialog = useTemplateRef<HTMLDialogElement>('dialog')
const images = shallowRef<readonly SiteImage[]>()
const problem = ref<string>()
const search = ref('')
const isCurrent = ({ sizes }: ImageGroup): boolean => sizes.some(({ url }) => url === props.current)
/** The one that is shown now goes first. */
const groups = computed(() => groupImages(images.value ?? []).filter(({ name }) => name.toLowerCase().includes(search.value.trim().toLowerCase()))
  .sort((a, b) => Number(isCurrent(b)) - Number(isCurrent(a))))
const dimensions = ref<Record<string, string>>({})

onMounted(async () => {
  dialog.value?.showModal()
  try {
    const response = await fetch('/api/images')
    if (!response.ok) throw new Error(response.statusText)
    images.value = (await response.json()) as SiteImage[]
  } catch {
    problem.value = 'The images cannot be read now.'
  }
})

async function choose({ sizes, url, isOfBrand }: ImageGroup): Promise<void> {
  problem.value = undefined
  try {
    if (isOfBrand) {
      // The site needs a file of its own. The same one is not saved twice.
      const file = await (await fetch(url)).blob()
      return emit('file', new File([file], decodeURIComponent(url.split('/').at(-1)!), { type: file.type }))
    }
    emit('choose', choiceOf(await Promise.all(sizes.map(({ url }) => sizeOf(url)))))
  } catch {
    problem.value = 'The browser cannot show that image.'
  }
}
function setSearch(event: Event): void {
  search.value = (event.currentTarget as HTMLInputElement).value
}
function onLoad(event: Event, url: string): void {
  const { naturalWidth, naturalHeight } = event.currentTarget as HTMLImageElement
  dimensions.value = { ...dimensions.value, [url]: `${naturalWidth} × ${naturalHeight}` }
}
function onFile(event: Event): void {
  const input = event.currentTarget as HTMLInputElement
  const file = input.files?.[0]
  if (file) emit('file', file)
  input.value = ''
}
function onDrop(event: DragEvent): void {
  const file = event.dataTransfer?.files[0]
  if (file) emit('file', file)
}
function onClick(event: MouseEvent): void {
  // The space around it.
  if (event.target === dialog.value) dialog.value?.close()
}
const weight = (bytes: number): string => (bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`)
</script>

<template>
  <!-- Its keys are not for the selected element. -->
  <dialog ref="dialog" class="images" aria-label="Choose an image" @close="emit('close')" @keydown.stop @click="onClick" @dragover.prevent @drop.prevent.stop="onDrop">
    <div class="images-body">
      <header>
        <input type="search" aria-label="Find an image" placeholder="Find" autofocus :value="search" @input="setSearch">
        <label class="action">{{ isBusy ? 'Adding…' : 'Add a file' }}<input type="file" accept="image/*" :disabled="isBusy" @change="onFile"></label>
        <button type="button" class="action" @click="dialog?.close()">Close</button>
      </header>
      <p v-if="problem" class="problem" role="alert">{{ problem }}</p>
      <ul aria-label="Images">
        <li v-for="group in groups" :key="group.url">
          <button type="button" :aria-pressed="isCurrent(group)" :aria-label="group.name" :title="group.name" :disabled="isBusy" @click="choose(group)">
            <span class="thumb"><img :src="group.url" alt="" loading="lazy" @load="onLoad($event, group.url)"></span>
            <span class="name"><AppIcon v-if="group.isOfBrand" name="brand" />{{ group.name.split('/').at(-1) }}</span>
            <small>{{ dimensions[group.url] }} · {{ weight(group.bytes) }}{{ group.sizes.length > 1 ? ` · ${group.sizes.length} sizes` : '' }}</small>
          </button>
        </li>
      </ul>
      <p v-if="images && groups.length === 0" class="note">{{ images.length === 0 ? 'The site has no images yet.' : 'No image has that name.' }}</p>
      <p class="hint">You can also drop a file here, or on the canvas. A heavy photo is saved as WebP in two sizes.</p>
    </div>
  </dialog>
</template>
