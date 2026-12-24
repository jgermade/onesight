<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import CanvasView from './CanvasView.vue'
import NodeTree from './NodeTree.vue'
import { fixturesOf, useProject } from './project'
import { contains, rowsOf } from './tree'

const { source, compiled, diagnostics, connected } = useProject()

const WIDTHS = [
  { label: 'Phone', value: 375 },
  { label: 'Tablet', value: 768 },
  { label: 'Fill', value: undefined },
]

const wanted = ref(decodeURIComponent(location.hash.slice(1)))
const fixtureName = ref('default')
const width = ref<number>()
const selected = ref<string>()
const hovered = ref<string>()

const names = computed(() => Object.keys(source.value?.components ?? {}).sort())
const component = computed(() => (names.value.includes(wanted.value) ? wanted.value : names.value[0]))
const rows = computed(() => (component.value ? rowsOf(source.value!.components[component.value]!.html) : []))
const selectedRow = computed(() => rows.value.find(({ id }) => id === selected.value))
const hoveredRow = computed(() => rows.value.find(({ id }) => id === hovered.value))
const ancestors = computed(() => {
  const row = selectedRow.value
  return row ? rows.value.filter(({ path }) => contains(path, row.path)) : []
})

/** What the canvas shows: the last version without errors, if it had this component. */
const view = computed(() => {
  const name = component.value
  if (!name || !compiled.value?.project.components.has(name)) return undefined
  const fixtures = fixturesOf(compiled.value.source, name)
  const current = Object.hasOwn(fixtures, fixtureName.value) ? fixtureName.value : 'default'
  return { project: compiled.value.project, component: name, fixtures: Object.keys(fixtures), current, fixture: fixtures[current]! }
})
const failing = computed(() => new Set(diagnostics.value.map(({ file }) => file.split('/')[0])))

function open(name: string): void {
  wanted.value = name
  fixtureName.value = 'default'
  selected.value = undefined
  hovered.value = undefined
  history.replaceState(null, '', `#${encodeURIComponent(name)}`)
}

// Paths move when the document changes: keep the selection only while it is the same kind of node.
watch(rows, (next, previous) => {
  const before = previous.find(({ id }) => id === selected.value)
  const after = next.find(({ id }) => id === selected.value)
  if (!after || after.kind !== before?.kind || (after.kind !== 'text' && after.name !== before.name)) selected.value = undefined
})
</script>

<template>
  <div class="app" @keydown.esc="selected = undefined">
    <aside class="side">
      <section class="components">
        <h2 id="components">Components</h2>
        <ul aria-labelledby="components">
          <li v-for="name in names" :key="name">
            <button type="button" class="component" :aria-current="name === component" @click="open(name)">
              {{ name }}<span v-if="failing.has(name)" class="failing">has errors</span>
            </button>
          </li>
        </ul>
        <p v-if="source && names.length === 0" class="note">This directory has no components yet.</p>
      </section>
      <section class="nodes">
        <h2>Nodes</h2>
        <NodeTree :rows="rows" :selected="selected" :hovered="hovered" @select="selected = $event" @hover="hovered = $event" />
        <p v-if="component && rows.length === 0" class="note">The HTML of this component cannot be read.</p>
      </section>
    </aside>

    <main class="main">
      <header class="bar">
        <h1>{{ component ?? 'onesight' }}</h1>
        <label v-if="view" class="field">
          Example
          <select :value="view.current" @change="fixtureName = ($event.currentTarget as HTMLSelectElement).value">
            <option v-for="name in view.fixtures" :key="name">{{ name }}</option>
          </select>
        </label>
        <div class="widths" role="group" aria-label="Canvas width">
          <button v-for="{ label, value } in WIDTHS" :key="label" type="button" :aria-pressed="width === value" @click="width = value">
            {{ label }}
          </button>
        </div>
      </header>

      <p v-if="!connected" class="alert" role="alert">Not connected. Check that the onesight process is running.</p>
      <div v-if="diagnostics.length > 0" class="alert" role="alert">
        <strong>The project has errors.</strong> The canvas shows the last version without them.
        <ul>
          <li v-for="(diagnostic, index) in diagnostics" :key="index"><code>{{ diagnostic.file }}</code> {{ diagnostic.message }}</li>
        </ul>
      </div>

      <CanvasView
        v-if="view"
        :project="view.project"
        :component="view.component"
        :fixture="view.fixture"
        :width="width"
        :selected="selectedRow?.path"
        :hovered="hoveredRow?.path"
        @select="selected = $event"
        @hover="hovered = $event"
      />
      <div v-else class="canvas"></div>

      <nav class="crumbs" aria-label="Selection">
        <template v-if="ancestors.length > 0">
          <button v-for="row in ancestors" :key="row.id" type="button" :aria-current="row.id === selected" @click="selected = row.id">
            {{ row.name }}
          </button>
        </template>
        <span v-else class="note">Click an element to select it.</span>
      </nav>
    </main>
  </div>
</template>
