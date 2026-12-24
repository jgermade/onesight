<script setup lang="ts">
import type { Operation } from '@onesight/core'
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import CanvasView from './CanvasView.vue'
import ContentPanel from './ContentPanel.vue'
import NodeTree from './NodeTree.vue'
import StylePanel from './StylePanel.vue'
import { fixturesOf, useProject } from './project'
import type { Rendered } from './rendered'
import { contains, follow, idOf, nodeOf, rowsOf } from './tree'

const { source, compiled, diagnostics, connected, problem, undoable, redoable, apply, undo, redo } = useProject()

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
const rendered = shallowRef<Rendered>()
const inspector = ref<HTMLElement>()

const names = computed(() => Object.keys(source.value?.components ?? {}).sort())
const component = computed(() => (names.value.includes(wanted.value) ? wanted.value : names.value[0]))
const files = computed(() => (component.value ? source.value!.components[component.value] : undefined))
const html = computed(() => files.value?.html ?? '')
const rows = computed(() => rowsOf(html.value))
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

const selectedNode = computed(() => {
  const row = selectedRow.value
  return row && nodeOf(html.value, row.path)
})
const rootNode = computed(() => {
  const row = rows.value.find(({ kind }) => kind === 'element')
  return row && nodeOf(html.value, row.path)
})
/** The selected element in the canvas, if the example shows it. */
const selectedElement = computed(() => {
  const row = selectedRow.value
  return row?.kind === 'element' ? rendered.value?.element(row.path) : undefined
})
const isInstance = computed(() => selectedRow.value?.kind === 'instance')

function select(id: string | undefined): void {
  selected.value = id
}
function hover(id: string | undefined): void {
  hovered.value = id
}
function setRendered(value: Rendered): void {
  rendered.value = value
}
function setWidth(value: number | undefined): void {
  width.value = value
}
function setFixture(event: Event): void {
  fixtureName.value = (event.currentTarget as HTMLSelectElement).value
}
function dismiss(): void {
  problem.value = undefined
}

function change(ops: Operation[]): void {
  if (component.value) void apply(component.value, ops)
}

async function step(direction: 'undo' | 'redo'): Promise<void> {
  const changed = await (direction === 'undo' ? undo() : redo())
  // Show what changed, which may be in another component.
  if (changed && changed !== component.value && names.value.includes(changed)) open(changed)
}

async function editText(): Promise<void> {
  await nextTick()
  const field = inspector.value?.querySelector<HTMLTextAreaElement>('.content textarea')
  field?.focus()
  field?.select()
}

function onShortcut(event: KeyboardEvent): void {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return
  const key = event.key.toLowerCase()
  const direction = key === 'y' || (key === 'z' && event.shiftKey) ? 'redo' : key === 'z' ? 'undo' : undefined
  if (!direction) return
  event.preventDefault()
  void step(direction)
}
onMounted(() => window.addEventListener('keydown', onShortcut))
onUnmounted(() => window.removeEventListener('keydown', onShortcut))

// Paths move when the document changes: follow the node.
watch([component, html], ([name, after], [previous, before]) => {
  const row = rowsOf(before).find(({ id }) => id === selected.value)
  if (!row || name !== previous) return
  const path = follow(before, after, row.path)
  selected.value = path && idOf(path)
}, { flush: 'sync' })
</script>

<template>
  <div class="app" @keydown.esc="select(undefined)">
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
        <NodeTree :rows="rows" :selected="selected" :hovered="hovered" @select="select" @hover="hover" />
        <p v-if="component && rows.length === 0" class="note">The HTML of this component cannot be read.</p>
      </section>
    </aside>

    <main class="main">
      <header class="bar">
        <h1>{{ component ?? 'onesight' }}</h1>
        <div class="joined" role="group" aria-label="History">
          <button type="button" :disabled="!undoable" :title="undoable && `Undo the last change, in ${undoable}`" @click="step('undo')">Undo</button>
          <button type="button" :disabled="!redoable" :title="redoable && `Redo the next change, in ${redoable}`" @click="step('redo')">Redo</button>
        </div>
        <label v-if="view" class="field">
          Example
          <select :value="view.current" @change="setFixture">
            <option v-for="name in view.fixtures" :key="name">{{ name }}</option>
          </select>
        </label>
        <div class="joined" role="group" aria-label="Canvas width">
          <button v-for="{ label, value } in WIDTHS" :key="label" type="button" :aria-pressed="width === value" @click="setWidth(value)">
            {{ label }}
          </button>
        </div>
      </header>

      <p v-if="!connected" class="alert" role="alert">Not connected. Check that the onesight process is running.</p>
      <div v-if="problem" class="alert dismissible" role="alert">
        <span>{{ problem }}</span>
        <button type="button" @click="dismiss">Dismiss</button>
      </div>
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
        @select="select"
        @hover="hover"
        @edit="editText"
        @rendered="setRendered"
      />
      <div v-else class="canvas"></div>

      <nav class="crumbs" aria-label="Selection">
        <template v-if="ancestors.length > 0">
          <button v-for="row in ancestors" :key="row.id" type="button" :aria-current="row.id === selected" @click="select(row.id)">
            {{ row.name }}
          </button>
        </template>
        <span v-else class="note">Click an element to select it.</span>
      </nav>
    </main>

    <aside ref="inspector" class="inspector" aria-label="Inspector">
      <template v-if="selectedRow && selectedNode && files">
        <h2>{{ selectedRow.name }}</h2>
        <ContentPanel
          :key="`${component} ${selectedRow.id}`" :node="selectedNode" :path="selectedRow.path"
          :project="compiled?.project" @change="change"
        />
        <StylePanel
          v-if="selectedNode.type === 'element' && selectedElement && rendered"
          :key="`${component} ${selectedRow.id} styles`" :node="selectedNode" :element="selectedElement" :root="rootNode"
          :css="files.css" :tokens="source!.tokens" :rendered="rendered" @change="change"
        />
        <section v-else-if="isInstance" class="group">
          <h3>Styles</h3>
          <p class="hint">Its own component sets its styles.</p>
          <button type="button" class="action" @click="open(selectedRow.name)">Open {{ selectedRow.name }}</button>
        </section>
        <p v-else-if="selectedRow.kind === 'element'" class="note">This example does not show it. Choose another one to edit its styles.</p>
      </template>
      <p v-else class="note">Select an element to edit it.</p>
    </aside>
  </div>
</template>
