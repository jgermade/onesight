<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import AppIcon from './AppIcon.vue'
import type { Entry, Look } from './entries'
import { filesOf, lookOf } from './entries'
import EntryForm from './EntryForm.vue'
import EntryThumb from './EntryThumb.vue'

/* The first screen: every brand with its projects, and the projects that have none. */

const folder = ref('')
const entries = shallowRef<readonly Entry[]>()
const looks = shallowRef<ReadonlyMap<string, Look>>(new Map())
const problem = ref<string>()
/** What is being named: a brand, or a project of the brand with this path (`null` for none). */
const naming = ref<{ kind: 'brand' } | { kind: 'project'; brand: string | null }>()
const isBusy = ref(false)
/** The path of what is getting another name. */
const renaming = ref<string>()
/** What was deleted last, which can come back. */
const removed = ref<{ id: string; name: string }>()

const brands = computed(() => entries.value?.filter(({ isBrand }) => isBrand) ?? [])
const groups = computed(() => {
  const projects = entries.value?.filter(({ isBrand }) => !isBrand) ?? []
  const paths = new Set(brands.value.map(({ path }) => path))
  const all = brands.value.map((brand) => ({ brand, projects: projects.filter((project) => project.brand === brand.path) }))
  return [...all, { brand: undefined, projects: projects.filter(({ brand }) => brand === null || !paths.has(brand)) }]
})
const isNamingIn = (brand: Entry | undefined): boolean => naming.value?.kind === 'project' && naming.value.brand === (brand?.path ?? null)

const OFFLINE = 'Not connected. Check that the onesight process is running.'
let last = ''
async function load(): Promise<void> {
  try {
    const response = await fetch('/api/home')
    if (!response.ok) throw new Error(response.statusText)
    const text = await response.text()
    // Not what an action could not do.
    if (problem.value === OFFLINE) problem.value = undefined
    if (text === last) return
    last = text
    const found = JSON.parse(text) as { name: string; entries: Entry[] }
    folder.value = found.name
    entries.value = found.entries
    document.title = `${found.name} · onesight`
    await Promise.all(found.entries.map(async (entry) => {
      const look = await lookOf(entry)
      if (look) looks.value = new Map(looks.value).set(entry.path, look)
    }))
  } catch {
    last = ''
    problem.value = OFFLINE
  }
}

async function send<Answer extends object = { url: string | null }>(path: string, body: unknown): Promise<Answer | undefined> {
  if (isBusy.value) return undefined
  isBusy.value = true
  problem.value = undefined
  try {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const answer = (await response.json()) as Answer | { error: string }
    if (!('error' in answer)) return answer
    problem.value = answer.error
  } catch {
    problem.value = 'It could not be done. The onesight process tells why.'
  } finally {
    isBusy.value = false
  }
  return undefined
}

async function open({ path }: Entry): Promise<void> {
  const opened = await send('/api/home/open', { path })
  if (opened?.url) location.assign(opened.url)
}
async function create(name: string): Promise<void> {
  const what = naming.value
  if (!what) return
  const created = await send('/api/home/create', { kind: what.kind, name, ...('brand' in what && what.brand !== null && { brand: what.brand }) })
  if (!created) return
  if (created.url) return location.assign(created.url)
  naming.value = undefined
  await load()
}

async function rename({ path }: Entry, name: string): Promise<void> {
  if (!(await send('/api/home/rename', { path, name }))) return
  renaming.value = undefined
  await load()
}
async function remove({ path, name }: Entry): Promise<void> {
  const done = await send<{ id: string }>('/api/home/remove', { path })
  if (!done) return
  removed.value = { id: done.id, name }
  await load()
}
async function restore(): Promise<void> {
  if (!removed.value || !(await send('/api/home/restore', { id: removed.value.id }))) return
  removed.value = undefined
  await load()
}

function ago(time: number): string {
  if (time === 0) return 'Nothing in it yet'
  const days = Math.round((time - Date.now()) / 86_400_000)
  const words = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  return `Changed ${days > -31 ? words.format(days, 'day') : words.format(Math.round(days / 30), 'month')}`
}
const count = (components: number): string => (components === 1 ? '1 component' : `${components} components`)

onMounted(() => {
  void load()
  window.addEventListener('focus', load)
  // Also when the browser comes back to it from a project.
  window.addEventListener('pageshow', load)
})
onUnmounted(() => {
  window.removeEventListener('focus', load)
  window.removeEventListener('pageshow', load)
})
</script>

<template>
  <div class="home">
    <header class="home-bar">
      <svg class="logo" viewBox="0 0 28 28" role="img" aria-label="onesight"><rect width="28" height="28" rx="8" /><circle cx="14" cy="14" r="7.5" /><circle class="pupil" cx="16.5" cy="11.5" r="3" /></svg>
      <h1>{{ folder }}</h1>
      <button type="button" class="action" @click="naming = { kind: 'brand' }"><AppIcon name="brand" />New brand</button>
    </header>
    <p v-if="problem" class="alert" role="alert">{{ problem }}</p>
    <div v-if="removed" class="alert notice dismissible" role="status">
      <span><b>{{ removed.name }}</b> is in the trash (<code>.onesight/trash</code>).</span>
      <button type="button" :disabled="isBusy" @click="restore">Undo</button>
      <button type="button" @click="removed = undefined">Dismiss</button>
    </div>
    <section v-if="naming?.kind === 'brand'" class="home-new">
      <h2>What is the brand called?</h2>
      <p>Its colors, fonts, logos and components are for all of its projects.</p>
      <EntryForm label="New brand" placeholder="Acme" @create="create" @cancel="naming = undefined" />
    </section>

    <main v-if="entries">
      <section v-for="{ brand, projects } in groups" :key="brand?.path ?? ' '" class="home-group" :aria-label="brand?.name ?? 'Projects without a brand'">
        <header v-if="brand" class="home-brand">
          <span class="home-logo">
            <img v-if="brand.images[0]" :src="filesOf(brand.path) + brand.images[0]" alt="">
            <AppIcon v-else name="brand" />
          </span>
          <EntryForm v-if="renaming === brand.path" :label="`Rename ${brand.name}`" :value="brand.name" action="Rename" @create="rename(brand, $event)" @cancel="renaming = undefined" />
          <h2 v-else :style="{ fontFamily: looks.get(brand.path)?.font }">{{ brand.name }}</h2>
          <span class="home-colors" aria-hidden="true"><i v-for="color in looks.get(brand.path)?.colors.slice(0, 10)" :key="color" :style="{ background: color }"></i></span>
          <span class="tools">
            <button type="button" :aria-label="`Rename ${brand.name}`" title="Rename" @click="renaming = brand.path"><AppIcon name="pencil" /></button>
            <button type="button" :aria-label="`Delete ${brand.name}`" title="Delete" :disabled="isBusy" @click="remove(brand)"><AppIcon name="trash" /></button>
          </span>
          <button type="button" class="action" :disabled="isBusy" @click="open(brand)">Edit the brand</button>
        </header>
        <h2 v-else-if="brands.length > 0">Without a brand</h2>
        <h2 v-else>Projects</h2>
        <ul class="home-cards">
          <li v-for="project in projects" :key="project.path" class="card">
            <EntryThumb v-if="looks.get(project.path)?.main" :main="looks.get(project.path)!.main!" />
            <div v-else class="thumb"><AppIcon name="page" /></div>
            <EntryForm v-if="renaming === project.path" :label="`Rename ${project.name}`" :value="project.name" action="Rename" @create="rename(project, $event)" @cancel="renaming = undefined" />
            <button v-else type="button" class="opens" :title="project.path || folder" :disabled="isBusy" @click="open(project)">{{ project.name }}</button>
            <small>{{ count(project.components) }} · {{ ago(project.changed) }}</small>
            <span class="tools">
              <button type="button" :aria-label="`Rename ${project.name}`" title="Rename" @click="renaming = project.path"><AppIcon name="pencil" /></button>
              <button v-if="project.path !== ''" type="button" :aria-label="`Delete ${project.name}`" title="Delete" :disabled="isBusy" @click="remove(project)"><AppIcon name="trash" /></button>
            </span>
          </li>
          <li class="home-add">
            <EntryForm v-if="isNamingIn(brand)" label="New project" placeholder="Website" @create="create" @cancel="naming = undefined" />
            <button v-else type="button" @click="naming = { kind: 'project', brand: brand?.path ?? null }"><AppIcon name="plus" />New project<span v-if="brand" class="unseen"> of {{ brand.name }}</span></button>
          </li>
        </ul>
      </section>
    </main>
  </div>
</template>
