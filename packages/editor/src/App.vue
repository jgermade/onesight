<script setup lang="ts">
import type { DataPath, ListChange, NodePath, Operation } from '@onesight/core'
import { readFixtures, resolveFixture, serialize, widthLimit } from '@onesight/core'
import type { Items } from '@onesight/render'
import { placeIn, renderStyles } from '@onesight/render'
import { computed, nextTick, onMounted, onUnmounted, provide, ref, shallowRef, useTemplateRef, watch } from 'vue'
import CanvasView from './CanvasView.vue'
import ContentPanel from './ContentPanel.vue'
import HandlesLayer from './HandlesLayer.vue'
import InsertPanel from './InsertPanel.vue'
import NameChanger from './NameChanger.vue'
import NameForm from './NameForm.vue'
import { startOf } from './names'
import ImagePicker from './ImagePicker.vue'
import type { Choice } from './images'
import { changesFor, choiceOf, filesFor, markupOf, sizeOf } from './images'
import AppIcon from './AppIcon.vue'
import ComponentThumb from './ComponentThumb.vue'
import type { Thumbs } from './thumbs'
import { THUMBS } from './thumbs'
import { iconOfRow } from './icons'
import BrandPanel from './BrandPanel.vue'
import CheckPanel from './CheckPanel.vue'
import DesignPanel from './DesignPanel.vue'
import NodeTools from './NodeTools.vue'
import NodeTree from './NodeTree.vue'
import QuickMenu from './QuickMenu.vue'
import StylePanel from './StylePanel.vue'
import ValuesPanel from './ValuesPanel.vue'
import VariantPanel from './VariantPanel.vue'
import type { PaletteItem } from './palette'
import { componentItems } from './palette'
import type { Dragged, Place, Target } from './place'
import { canHold, countChildren, dragged, endDrag, isTextElement, movedPath, place, targetOf } from './place'
import type { NameChange, TextChange, ValueChange } from './project'
import { useProject } from './project'
import type { Rendered } from './rendered'
import type { Row } from './tree'
import { freeClass, keyOf, queryFor } from './rules'
import { classesOf, contains, follow, idOf, nodeOf, rowsOf, textSource } from './tree'
import type { ShownValue } from './values'
import { listAt, valueAt, valuesOf, withFixtureList, withFixtureValue } from './values'

const { source, siteStyles, siteMargin, siteProblems, revisions, setView, compiled, diagnostics, connected, problem, undoable, redoable, apply, setText, setTexts, setItem, setValues, setName, designValues, brand, self, setBrand, load, addImage, hasImages, connect, undo, redo } = useProject()

const WIDTHS = [
  { label: 'Phone', icon: 'phone', value: 375 },
  { label: 'Tablet', icon: 'tablet', value: 768 },
  { label: 'Desktop', icon: 'desktop', value: 1280 },
  { label: 'Fill', icon: 'fill', value: undefined },
] as const

const nameInUrl = (): string => decodeURIComponent(location.hash.slice(1))
const wanted = ref(nameInUrl())
const fixtureName = ref('default')
const width = ref<number>()
const selected = ref<string>()
/** Which of the copies of the selected node, if it is in a list. */
const selectedItems = shallowRef<Items>()
const wantedLanguage = ref<string>()
const hovered = ref<string>()
const rendered = shallowRef<Rendered>()
const inspector = ref<HTMLElement>()

const names = computed(() => Object.keys(source.value?.components ?? {}).sort())
const search = ref('')
/** The components that no other uses are where one starts: pages. */
const groups = computed(() => {
  const isUsed = (name: string): boolean => Object.values(source.value!.components).some(({ html }) => new RegExp(`<${name}[\\s/>]`).test(html))
  const found = names.value.filter((name) => name.includes(search.value.trim().toLowerCase()))
  const tops = found.filter((name) => !isUsed(name))
  const parts = found.filter((name) => !tops.includes(name))
  return [{ title: 'Components', names: tops }, { title: 'Used in others', names: parts }].filter((group) => group.names.length > 0)
})
function setSearch(event: Event): void {
  search.value = (event.currentTarget as HTMLInputElement).value
}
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

const languages = computed(() => compiled.value?.source.content?.languages ?? [])
const language = computed(() => languages.value.find((name) => name === wantedLanguage.value) ?? languages.value[0])
function setLanguage(event: Event): void {
  wantedLanguage.value = (event.currentTarget as HTMLSelectElement).value
}

/** What the canvas shows: the last version without errors, if it had this component. */
const view = computed(() => {
  const name = component.value
  if (!name || !compiled.value?.project.components.has(name)) return undefined
  const { source } = compiled.value
  const fixtures = readFixtures(source, name)
  const current = Object.hasOwn(fixtures, fixtureName.value) ? fixtureName.value : 'default'
  return { project: compiled.value.project, component: name, source, fixtures, current, fixture: resolveFixture(source, fixtures[current]!, language.value) }
})
/* The miniatures show what is saved, in the language of the canvas. */
const thumbs = computed((): Thumbs | undefined => {
  if (!compiled.value) return undefined
  const { source, project } = compiled.value
  const lang = language.value
  return {
    project, siteStyles: siteStyles.value, styles: renderStyles(project),
    fixtureOf: (name) => {
      if (!project.components.has(name)) return undefined
      const fixture = readFixtures(source, name).default
      return fixture && resolveFixture(source, fixture, lang)
    },
  }
})
provide(THUMBS, thumbs)
watch(() => self.value?.name, (name) => { document.title = name === undefined ? 'onesight' : `${name} · onesight` })
const failing = computed(() => new Set(diagnostics.value.map(({ file }) => file.split('/')[0])))

/** The components that the user went through to reach this one, and what was selected there. */
const trail = ref<{ component: string; selected: string | undefined; top: number }[]>([])
const canvasElement = (): Element | null => document.querySelector('.canvas')

function open(name: string): void {
  trail.value = []
  show(name)
}
/** Goes into a component from another one that uses it. */
function enter(name: string): void {
  if (!component.value || !names.value.includes(name)) return
  trail.value = [...trail.value, { component: component.value, selected: selected.value, top: canvasElement()?.scrollTop ?? 0 }]
  show(name)
  canvasElement()?.scrollTo({ top: 0 })
}
/** Back to one of the components of the trail, as it was. */
async function leaveTo(index: number): Promise<void> {
  const step = trail.value[index]
  if (!step) return
  trail.value = trail.value.slice(0, index)
  show(step.component)
  selected.value = step.selected
  await nextTick()
  canvasElement()?.scrollTo({ top: step.top })
}
function onEscape(): void {
  if (selected.value) select(undefined)
  else void leaveTo(trail.value.length - 1)
}

function show(name: string): void {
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
  return row?.kind === 'element' || row?.kind === 'instance' ? rendered.value?.element(row.path, selectedItems.value) : undefined
})
/** The rule that the user chose for the selected element. */
const chosenRule = ref<string>()
/** Styles with a change from the canvas that is not saved yet. */
const previewCss = ref<string>()
/** A value of the design system that is being tried. */
const previewValue = shallowRef<{ name: string; value: string }>()
async function saveValues(changes: ValueChange[]): Promise<void> {
  await setValues(changes)
  previewValue.value = undefined
}
/** The same while it is being saved: the next change starts from it. */
const savingCss = ref<string>()
const hint = ref('')
/** While the canvas is narrow, whether style changes are still for every width. */
const isEveryWidth = ref(false)
const narrowQuery = computed(() => (width.value === undefined || width.value > 1023 || !files.value ? undefined : queryFor(files.value.css, width.value)))
const media = computed(() => (isEveryWidth.value ? undefined : narrowQuery.value))
function setEveryWidth(value: boolean): void {
  isEveryWidth.value = value
  chosenRule.value = undefined
}
function setRule(key: string): void {
  chosenRule.value = key
}
/** Gives the selected element a class that no other has, and changes go there. */
function styleAlone(): void {
  const [node, row] = [selectedNode.value, selectedRow.value]
  if (node?.type !== 'element' || !row || !files.value) return
  const name = freeClass(node.name, files.value.html, files.value.css)
  chosenRule.value = keyOf({ selector: `.${name}`, ...(media.value !== undefined && { media: media.value }) })
  change([{ op: 'setAttr', node: row.path, name: 'class', value: [...classesOf(node), name].join(' ') }])
}
function setPreview(css: string | undefined): void {
  previewCss.value = css
}
function setHint(text: string): void {
  hint.value = text
}
async function saveStyle(change: Operation | readonly Operation[]): Promise<void> {
  const shown = previewCss.value
  savingCss.value = shown
  if (component.value) await apply(component.value, 'op' in change ? [change] : change)
  if (savingCss.value === shown) savingCss.value = undefined
  // If it was not saved, the canvas goes back. Another change may have started meanwhile.
  if (previewCss.value === shown) previewCss.value = undefined
}
const isInstance = computed(() => selectedRow.value?.kind === 'instance')

function select(id: string | undefined, items?: Items): void {
  selected.value = id
  selectedItems.value = items
}

/** Values of the current example that a node shows. */
function valuesAt(path: NodePath, items: Items): ShownValue[] {
  const node = nodeOf(html.value, path)
  if (!view.value || !node) return []
  const { fixtures, current, source: { content } } = view.value
  return valuesOf(node, items, fixtures[current]!, content, language.value)
}
const selectedValues = computed(() => {
  const row = selectedRow.value
  const items = row && (selectedItems.value ?? rendered.value?.items(row.path))
  return items ? valuesAt(row.path, items) : []
})
async function setValue({ label, value: before, source: place }: ShownValue, typed: string): Promise<void> {
  const name = component.value
  if (!name || !view.value) return
  const value = typeof before === 'number' && typed.trim() !== '' ? Number(typed) : typed
  if (typeof value !== typeof before || Number.isNaN(value)) {
    problem.value = `${label} is a number.`
  } else if (place.kind === 'content') {
    await setText(name, { language: language.value!, file: place.file, key: place.key, before, value })
  } else {
    const { current } = view.value
    await apply(name, (project) =>
      [{ op: 'setFixture', name: current, fixture: withFixtureValue(readFixtures(project, name)[current]!, place.path, value) }])
  }
}

function siteTextAt(place: DataPath): ShownValue | undefined {
  if (!view.value) return undefined
  const { fixtures, current, source: { content } } = view.value
  const shown = valueAt(place, fixtures[current]!, content, language.value)
  return shown?.source.kind === 'content' && typeof shown.value === 'string' ? shown : undefined
}
const textAt = (place: DataPath): string | undefined => siteTextAt(place)?.value as string | undefined
async function saveText(place: DataPath, text: string): Promise<void> {
  const shown = siteTextAt(place)
  if (shown) await setValue(shown, text)
}
function literalAt(path: NodePath): string | undefined {
  const node = nodeOf(html.value, path)
  return node?.type === 'text' && node.value.trim() !== '' ? node.value : undefined
}
async function saveLiteral(path: NodePath, text: string): Promise<void> {
  if (component.value) await apply(component.value, [{ op: 'setText', node: path, text: textSource(text) }])
}
function hover(id: string | undefined): void {
  hovered.value = id
}
function setRendered(value: Rendered): void {
  rendered.value = value
}
const zoom = ref(1)
function setZoom(value: number): void {
  const next = Math.min(4, Math.max(0.1, value))
  // Easy to come back to the real size.
  zoom.value = Math.abs(next - 1) < 0.02 ? 1 : next
}
/** The largest zoom that shows the whole width, without making it larger. */
function fitting(): number {
  const canvas = canvasElement()
  if (!canvas || !width.value) return 1
  const { paddingLeft, paddingRight } = getComputedStyle(canvas)
  return Math.min(1, (canvas.clientWidth - Number.parseFloat(paddingLeft) - Number.parseFloat(paddingRight)) / width.value)
}
/** Between the real size and the one that fits. */
function toggleZoom(): void {
  zoom.value = zoom.value === 1 ? fitting() : 1
}
function setWidth(value: number | undefined): void {
  width.value = value
  setEveryWidth(false)
  zoom.value = fitting()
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

/** The component that is getting another name, or going away. */
const naming = ref<{ name: string; what: 'rename' | 'remove' }>()
function startNaming(name: string, what: 'rename' | 'remove'): void {
  const isSame = naming.value?.name === name && naming.value.what === what
  naming.value = isSame ? undefined : { name, what }
}
async function changeName(change: NameChange): Promise<void> {
  const wasOpen = change.name === component.value
  if ((await setName(change)) === undefined) return
  naming.value = undefined
  if (change.action !== 'rename') {
    trail.value = trail.value.filter((step) => step.component !== change.name)
  } else {
    trail.value = trail.value.map((step) => (step.component === change.name ? { ...step, component: change.to } : step))
    if (wasOpen) show(change.to)
  }
}
const isNaming = ref(false)
function toggleNaming(): void {
  isNaming.value = !isNaming.value
}
async function create(name: string): Promise<void> {
  // With the font and the color of the design, if it has them, and not the ones of the browser.
  const known = designValues.value.map((value) => value.name)
  const pick = (property: string, pattern: RegExp): [string, string][] => known.filter((value) => pattern.test(value)).slice(0, 1).map((value) => [property, `var(${value})`])
  const declarations = Object.fromEntries([...pick('font-family', /^--font(?:-(?:body|sans|text|base))?$/), ...pick('color', /^--color-text$/)])
  const isStyled = siteStyles.value === '' && Object.keys(declarations).length > 0
  const styled: Operation[] = isStyled ? [{ op: 'setStyle', selector: `.${name.split('-').at(-1)}`, declarations }] : []
  if (!(await apply(name, [{ op: 'create', html: startOf(name) }, ...styled]))) return
  isNaming.value = false
  open(name)
  select('0')
}

const paletteComponents = computed(() => (source.value && compiled.value && component.value
  ? componentItems(source.value, compiled.value.project, component.value) : []))

const holds = (path: NodePath): boolean => canHold(html.value, path, compiled.value?.project)
const holdsRow = (row: Row): boolean => holds(row.path)
const count = (path: NodePath): number => countChildren(html.value, path)
/** An element with its classes, to tell it apart from the others. */
function checkedName(path: NodePath): string {
  const row = rows.value.find(({ id }) => id === idOf(path))
  return row ? `${row.name} ${row.detail ?? ''}`.trim() : ''
}
const labelOf = (path: NodePath): string => rows.value.find(({ id }) => id === idOf(path))?.name ?? ''

function setPlace(wantedPlace: Place | undefined): void {
  const item = dragged.value
  place.value = wantedPlace && item && targetOf(html.value, wantedPlace, item) ? wantedPlace : undefined
}

/** Inserts or moves something, and selects it where it ends up. */
async function put(item: Dragged, target: Target): Promise<void> {
  const name = component.value
  const path = item.path ? movedPath(item.path, target) : [...target.parent, target.index]
  if (!name || !path) return
  const done = await apply(name, [item.path
    ? { op: 'move', node: item.path, ...target }
    : { op: 'insert', ...target, html: item.html ?? '' }])
  if (done && component.value === name) select(idOf(path))
}

function drop(): void {
  const [item, at] = [dragged.value, place.value]
  endDrag()
  const target = item && at && targetOf(html.value, at, item)
  if (!target) return
  const node = item.isCopy && item.path && nodeOf(html.value, item.path)
  void put(node ? { label: item.label, tag: item.tag, html: serialize([node]) } : item, target)
}

/** Without a mouse: inside the selection, or after it if it is text or cannot hold anything. */
async function insert(item: PaletteItem): Promise<void> {
  const path = selectedRow.value?.path ?? [0]
  const isInside = path.length < 2 || (holds(path) && !isTextElement(html.value, path))
  const target = targetOf(html.value, { kind: isInside ? 'inside' : 'after', path }, item)
  if (!target) {
    problem.value = `${item.label} cannot go there. Select another element.`
    return
  }
  await put(item, target)
  // Which one is the next thing to say.
  if (item.tag === 'img') await nextTick(pickImage)
}

const canRemove = computed(() => (selectedRow.value?.path.length ?? 0) > 1)
/** Where the selection goes when it moves one place among its siblings. */
function neighbor(direction: -1 | 1): Target | undefined {
  const path = selectedRow.value?.path
  if (!path || path.length < 2) return undefined
  const parent = path.slice(0, -1)
  const index = path.at(-1)! + (direction === 1 ? 2 : -1)
  return index < 0 || index > count(parent) ? undefined : { parent, index }
}
function moveBy(direction: -1 | 1): void {
  const target = neighbor(direction)
  const row = selectedRow.value
  if (row && target) void put({ label: row.name, tag: row.name, path: row.path }, target)
}
async function remove(): Promise<void> {
  const row = selectedRow.value
  const name = component.value
  if (!row || !name || row.path.length < 2) return
  const done = await apply(name, [{ op: 'remove', node: row.path }])
  if (done && component.value === name) select(idOf(row.path.slice(0, -1)))
}

const isTemplate = (path: NodePath): boolean => {
  const node = nodeOf(html.value, path)
  return node?.type === 'element' && node.name === 'template'
}
/** The item of the data that the selected node draws, if it was picked in the canvas. */
const selectedItem = computed(() => {
  const [row, items] = [selectedRow.value, selectedItems.value]
  // The link that fills a card is the card.
  let depth = row ? row.path.length - 1 : 0
  while (depth > 1 && nodeOf(html.value, row!.path.slice(0, depth))?.type === 'element' && count(row!.path.slice(0, depth)) === 1 && !isTemplate(row!.path.slice(0, depth))) depth--
  const parent = depth > 0 ? nodeOf(html.value, row!.path.slice(0, depth)) : undefined
  if (!view.value || !items || parent?.type !== 'element' || parent.name !== 'template') return undefined
  const loop = parent.attributes.find(({ name }) => name === 'each')?.value
  const variable = loop?.kind === 'static' ? /^\s*([\w$]+)\s/.exec(loop.value)?.[1] : undefined
  const place = variable === undefined ? undefined : items.get(variable)
  if (variable === undefined || !place) return undefined
  const { fixtures, current, source: { content } } = view.value
  const list = listAt(place.slice(0, -1), fixtures[current]!, content, language.value)
  return list && { ...list, variable, index: Number(place.at(-1)), place: place.slice(0, -1) }
})
async function changeItem(kind: ListChange['kind'], direction = 0): Promise<void> {
  const [name, item, row, items] = [component.value, selectedItem.value, selectedRow.value, selectedItems.value]
  if (!name || !item || !row || !items || !view.value) return
  const { index, count, source: at, variable, place: list } = item
  const to = index + direction
  if (kind === 'move' && (to < 0 || to >= count)) return
  const change: ListChange = kind === 'move' ? { kind, index, to } : { kind, index }
  const { current } = view.value
  const done = await (at.kind === 'content'
    ? setItem(name, { file: at.file, key: at.key, count, change })
    : apply(name, (project) =>
      [{ op: 'setFixture', name: current, fixture: withFixtureList(readFixtures(project, name)[current]!, at.path, change) }]))
  if (!done || component.value !== name) return
  // The selection goes with the item, or to its copy.
  const next = kind === 'move' ? to : kind === 'duplicate' ? index + 1 : Math.min(index, count - 2)
  if (next < 0) select(undefined)
  else select(row.id, new Map(items).set(variable, [...list, String(next)]))
}
async function duplicate(): Promise<void> {
  if (selectedItem.value) return changeItem('duplicate')
  const [name, row, node] = [component.value, selectedRow.value, selectedNode.value]
  if (!name || !row || !node || row.path.length < 2) return
  const target = { parent: row.path.slice(0, -1), index: row.path.at(-1)! + 1 }
  if ((await apply(name, [{ op: 'insert', ...target, html: serialize([node]) }])) && component.value === name) select(idOf([...target.parent, target.index]))
}
function moveSelected(direction: -1 | 1): void {
  if (selectedItem.value) void changeItem('move', direction)
  else moveBy(direction)
}
function removeSelected(): void {
  if (selectedItem.value) void changeItem('remove')
  else void remove()
}
const canMove = (direction: -1 | 1): boolean => {
  const item = selectedItem.value
  return item ? item.index + direction >= 0 && item.index + direction < item.count : neighbor(direction) !== undefined
}

async function addVariant(ops: Operation[], fixture: string | undefined): Promise<void> {
  if (component.value && (await apply(component.value, ops)) && fixture) fixtureName.value = fixture
}

async function step(direction: 'undo' | 'redo'): Promise<void> {
  const changed = await (direction === 'undo' ? undo() : redo())
  // Show what changed, which may be in another component.
  if (changed && changed !== component.value && names.value.includes(changed)) open(changed)
}

/** Who asked for an image, while one is being chosen. */
const picking = shallowRef<{ current: string | undefined; use: (choice: Choice) => void | Promise<void> }>()
const isAdding = ref(false)
const canvasView = useTemplateRef<{ editSelected: () => void }>('canvasView')
/** Whether the accessibility is checked after each change. */
const isChecking = ref(false)
const isImage = computed(() => {
  const node = selectedNode.value
  return hasImages.value && node?.type === 'element' && node.name === 'img'
})
/** The address of the selected image, as the canvas has it. */
const currentImage = computed(() => (isImage.value ? selectedElement.value?.getAttribute('src') ?? undefined : undefined))
function pickImage(): void {
  if (isImage.value) picking.value = { current: currentImage.value, use: setImage }
}
function pickBackground(current: string | undefined, use: (src: string) => void): void {
  picking.value = { current, use: ({ src }) => use(src) }
}
function closeImages(): void {
  picking.value = undefined
}
function useImage(choice: Choice): void {
  const use = picking.value?.use
  closeImages()
  void use?.(choice)
}

/** Shows another image in the selected `<img>`: in the component, or in the data that it takes. */
async function setImage(choice: Choice): Promise<void> {
  const [name, row, node] = [component.value, selectedRow.value, selectedNode.value]
  if (!name || !row || node?.type !== 'element' || !view.value) return
  const items: Items = selectedItems.value ?? rendered.value?.items(row.path) ?? new Map()
  const { fixtures, current, source: { content } } = view.value
  const { ops, bound } = changesFor(node, row.path, choice)
  const fixture = fixtures[current]!
  let written: ReturnType<typeof withFixtureValue> | undefined
  const texts: { place: DataPath; shown: ShownValue; value: string | number }[] = []
  for (const { path, value } of bound) {
    const place = placeIn(path, items)
    const shown = valueAt(place, fixture, content, language.value)
    if (!shown || typeof shown.value !== typeof value) continue
    if (shown.source.kind === 'fixture') {
      written = withFixtureValue({ ...fixture, ...written }, place, value)
      continue
    }
    texts.push({ place, shown, value })
  }
  // The languages that show the same image follow it.
  const languages = (content?.languages ?? []).filter((other) =>
    texts.every(({ place, shown }) => valueAt(place, fixture, content, other)?.value === shown.value))
  const changes = languages.flatMap((other) => texts.flatMap(({ shown: { source, value: before }, value }): TextChange[] =>
    (source.kind === 'content' ? [{ language: other, file: source.file, key: source.key, before, value }] : [])))
  if (written) ops.push({ op: 'setFixture', name: current, fixture: written })
  if (ops.length > 0 && !(await apply(name, ops))) return
  if (changes.length > 0) await setTexts(name, changes)
}

/** Saves a file as an image of the site, and tells what an `<img>` needs to show it. */
async function saveImage(file: File, near: string | undefined): Promise<Choice | undefined> {
  isAdding.value = true
  try {
    const urls: string[] = []
    for (const { blob, name } of await filesFor(file)) {
      const url = await addImage(blob, name, near)
      if (url === undefined) return undefined
      urls.push(url)
    }
    return choiceOf(await Promise.all(urls.map(sizeOf)))
  } catch {
    problem.value = `"${file.name}" cannot be shown as an image.`
    return undefined
  } finally {
    isAdding.value = false
  }
}
async function addLogo(file: File): Promise<void> {
  isAdding.value = true
  // The state has the list of its images.
  if (await addImage(file, file.name, undefined, true) !== undefined) await load()
  isAdding.value = false
}
async function replaceImage(file: File): Promise<void> {
  const [id, name] = [selected.value, component.value]
  const { current, use } = picking.value ?? { current: currentImage.value, use: setImage }
  const choice = await saveImage(file, current)
  // A problem is told in the page, under the dialog.
  closeImages()
  if (choice && selected.value === id && component.value === name) await use(choice)
}
/** A file from outside, on an image or between other elements. */
async function dropFile(file: File, over: { id: string; items: Items | undefined } | undefined): Promise<void> {
  const [at, name, before] = [place.value, component.value, html.value]
  endDrag()
  if (over) {
    select(over.id, over.items)
    await nextTick()
    return replaceImage(file)
  }
  const item = { label: 'Image', tag: 'img' }
  const target = at && targetOf(before, at, item)
  const choice = target && (await saveImage(file, undefined))
  if (choice && component.value === name && html.value === before) await put({ ...item, html: markupOf(choice) }, target)
}

/** A double click where there is no text to change in place. */
async function editText(): Promise<void> {
  if (selectedRow.value?.kind === 'instance') return enter(selectedRow.value.name)
  if (isImage.value) return pickImage()
  await nextTick()
  const field = inspector.value?.querySelector<HTMLTextAreaElement>('.content textarea')
  field?.focus()
  field?.select()
}

function onShortcut(event: KeyboardEvent): void {
  const isTyping = (event.target as Element).closest?.('input, textarea, select') !== null
  if (!isTyping && !event.ctrlKey && !event.metaKey) {
    const direction = event.altKey && event.key === 'ArrowUp' ? -1 : event.altKey && event.key === 'ArrowDown' ? 1 : undefined
    if (event.key === 'Enter' && selectedElement.value && (event.target as Element).closest?.('button, a, [role="treeitem"], summary') == null) {
      event.preventDefault()
      canvasView.value?.editSelected()
    } else if (direction) {
      event.preventDefault()
      moveSelected(direction)
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      removeSelected()
    } else if (event.key === 'Escape' && !(event.target as Element).closest?.('.app')) {
      onEscape()
    }
    return
  }
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return
  const key = event.key.toLowerCase()
  if (key === 'd' && !isTyping && canRemove.value) {
    event.preventDefault()
    void duplicate()
    return
  }
  const direction = key === 'y' || (key === 'z' && event.shiftKey) ? 'redo' : key === 'z' ? 'undo' : undefined
  if (!direction) return
  event.preventDefault()
  void step(direction)
}
/** The browser would open a file that is dropped anywhere else. */
function keepPage(event: DragEvent): void {
  if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
}
const onHashchange = (): void => open(nameInUrl())
let disconnect: (() => void) | undefined
onMounted(() => {
  disconnect = connect()
  window.addEventListener('keydown', onShortcut)
  window.addEventListener('hashchange', onHashchange)
  window.addEventListener('dragover', keepPage)
  window.addEventListener('drop', keepPage)
})
onUnmounted(() => {
  disconnect?.()
  window.removeEventListener('keydown', onShortcut)
  window.removeEventListener('hashchange', onHashchange)
  window.removeEventListener('dragover', keepPage)
  window.removeEventListener('drop', keepPage)
})

watch(() => {
  const revision = component.value && revisions.value[component.value]
  return component.value && revision ? {
    component: component.value, revision,
    node: selectedRow.value?.path ?? null, fixture: view.value?.current ?? 'default', language: language.value ?? null, width: width.value ?? null,
  } : undefined
}, (next) => {
  if (next) setView(next)
}, { immediate: true })

/** The open one is in view in the list. */
watch([component, () => source.value === undefined], async () => {
  await nextTick()
  document.querySelector('.component[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
})
watch([component, () => selectedRow.value?.id], () => { chosenRule.value = undefined })

// Paths move when the document changes: follow the node.
watch([component, html], ([name, after], [previous, before]) => {
  // What is being dragged is a path too.
  endDrag()
  const row = rowsOf(before).find(({ id }) => id === selected.value)
  if (!row || name !== previous) return
  const path = follow(before, after, row.path)
  selected.value = path && idOf(path)
}, { flush: 'sync' })
</script>

<template>
  <div class="app" @keydown.esc="onEscape">
    <aside class="side">
      <section class="components">
        <div class="fixed">
          <div class="heading">
            <h2 id="components">Components</h2>
            <button type="button" :aria-expanded="isNaming" @click="toggleNaming">New</button>
          </div>
          <NameForm v-if="isNaming" @create="create" />
          <input v-if="names.length > 12" type="search" class="search" aria-label="Find a component" placeholder="Find" :value="search" @input="setSearch">
        </div>
        <template v-for="group in groups" :key="group.title">
          <h3 v-if="group.title !== 'Components'" class="subheading">{{ group.title }}</h3>
          <ul class="cards" :aria-label="group.title">
            <li v-for="name in group.names" :key="name" class="card" :class="{ changing: naming?.name === name }">
              <ComponentThumb :name="name" />
              <button type="button" class="component" :aria-current="name === component" @click="open(name)">
                <span class="name"><AppIcon v-if="brand?.components.includes(name)" name="brand" />{{ name }}</span><span v-if="failing.has(name)" class="failing">has errors</span>
              </button>
              <span class="tools">
                <button type="button" :aria-label="`Rename ${name}`" title="Rename" :aria-expanded="naming?.name === name && naming.what === 'rename'" @click="startNaming(name, 'rename')"><AppIcon name="pencil" /></button>
                <button type="button" :aria-label="`Delete ${name}`" title="Delete" :aria-expanded="naming?.name === name && naming.what === 'remove'" @click="startNaming(name, 'remove')"><AppIcon name="trash" /></button>
              </span>
              <NameChanger v-if="naming?.name === name" :key="naming.what" kind="component" :name="name" :what="naming.what" @change="changeName" @cancel="naming = undefined" />
            </li>
          </ul>
        </template>
        <p v-if="source && names.length === 0" class="note">This directory has no components yet.</p>
      </section>
      <section v-if="view" class="insert">
        <h2>Insert</h2>
        <InsertPanel :components="paletteComponents" @insert="insert" />
      </section>
      <section class="nodes">
        <h2>Nodes</h2>
        <NodeTree
          :rows="rows" :selected="selected" :hovered="hovered" :place="place" :holds="holdsRow"
          @select="select" @hover="hover" @place="setPlace" @drop="drop"
        />
        <p v-if="component && rows.length === 0" class="note">The HTML of this component cannot be read.</p>
      </section>
    </aside>

    <main class="main">
      <header class="bar">
        <component :is="self?.home ? 'a' : 'span'" class="home-link" :href="self?.home" :title="self?.home ? 'All the brands and projects' : undefined">
          <svg class="logo" viewBox="0 0 28 28" role="img" :aria-label="self?.home ? 'All the brands and projects' : 'onesight'"><rect width="28" height="28" rx="8" /><circle cx="14" cy="14" r="7.5" /><circle class="pupil" cx="16.5" cy="11.5" r="3" /></svg>
        </component>
        <nav class="trail" aria-label="Trail">
          <template v-for="(step, index) in trail" :key="index">
            <button type="button" @click="leaveTo(index)">{{ step.component }}</button><span aria-hidden="true">›</span>
          </template>
          <h1>{{ component ?? self?.name ?? 'onesight' }}</h1>
        </nav>
        <button type="button" class="opener" :aria-pressed="isChecking" title="Check the accessibility" @click="isChecking = !isChecking"><AppIcon name="check" /><span>Check</span></button>
        <button type="button" class="opener" :aria-pressed="!selectedRow" title="Colors, spaces and fonts of the design (Escape)" @click="select(undefined)"><AppIcon name="palette" /><span>Design</span></button>
        <div class="joined" role="group" aria-label="History">
          <button type="button" aria-label="Undo" :disabled="!undoable" :title="undoable && `Undo the last change, in ${undoable}`" @click="step('undo')"><AppIcon name="undo" /></button>
          <button type="button" aria-label="Redo" :disabled="!redoable" :title="redoable && `Redo the next change, in ${redoable}`" @click="step('redo')"><AppIcon name="redo" /></button>
        </div>
        <label v-if="view" class="field">
          Example
          <select :value="view.current" @change="setFixture">
            <option v-for="name in Object.keys(view.fixtures)" :key="name">{{ name }}</option>
          </select>
        </label>
        <label v-if="languages.length > 0" class="field">
          Language
          <select :value="language" @change="setLanguage">
            <option v-for="name in languages" :key="name">{{ name }}</option>
          </select>
        </label>
        <div class="joined" role="group" aria-label="Canvas width">
          <button v-for="{ label, icon, value } in WIDTHS" :key="label" type="button" :aria-label="label" :title="value ? `${label}, ${value}px` : 'The whole width'" :aria-pressed="width === value" @click="setWidth(value)"><AppIcon :name="icon" /></button>
        </div>
        <div class="joined" role="group" aria-label="Zoom">
          <button type="button" aria-label="Zoom out" title="Zoom out (Ctrl+wheel)" @click="setZoom(zoom / 1.25)"><AppIcon name="minus" /></button>
          <button type="button" class="zoom" title="Real size, or the whole width" @click="toggleZoom">{{ Math.round(zoom * 100) }}%</button>
          <button type="button" aria-label="Zoom in" title="Zoom in (Ctrl+wheel)" @click="setZoom(zoom * 1.25)"><AppIcon name="plus" /></button>
        </div>
        <div v-if="narrowQuery" class="joined" role="group" aria-label="Style changes are for">
          <button type="button" :aria-pressed="!isEveryWidth" :title="`Style changes only apply with ${narrowQuery}`" @click="setEveryWidth(false)">
            Up to {{ widthLimit(narrowQuery) }}px
          </button>
          <button type="button" :aria-pressed="isEveryWidth" title="Style changes apply at every width" @click="setEveryWidth(true)">Every width</button>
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

      <div v-if="siteProblems.length > 0" class="alert" role="alert">
        <strong>The settings of the site have problems.</strong>
        <ul>
          <li v-for="text in siteProblems" :key="text">{{ text }}</li>
        </ul>
      </div>

      <CanvasView
        ref="canvasView"
        v-if="view"
        :project="view.project"
        :component="view.component"
        :fixture="view.fixture"
        :site-styles="siteStyles"
        :preview-css="previewCss"
        :preview-value="previewValue"
        :margin="siteMargin"
        :width="width"
        :zoom="zoom"
        @zoom="setZoom"
        :selected="selectedRow?.path"
        :selected-element="selectedElement"
        :hovered="hoveredRow?.path"
        :place="place"
        :holds="holds"
        :count-children="count"
        :label-of="labelOf"
        :text-at="textAt"
        :save-text="saveText"
        :literal-at="literalAt"
        :save-literal="saveLiteral"
        @select="select"
        @hover="hover"
        @edit="editText"
        @place="setPlace"
        @drop="drop"
        @file="dropFile"
        @rendered="setRendered"
      >
        <template #default="{ layout }">
          <HandlesLayer
            v-if="selectedElement && !isInstance && selectedNode?.type === 'element' && rendered && files" :key="`${component} ${selected}`"
            :node="selectedNode" :root="rootNode" :element="selectedElement" :css="savingCss ?? files.css" :tokens="`${source!.tokens}\n${siteStyles}`"
            :rendered="rendered" :rule="chosenRule" :media="media" :layout="layout" :zoom="zoom" @preview="setPreview" @save="saveStyle" @hint="setHint"
          />
          <QuickMenu
            v-if="selectedElement && selectedNode?.type === 'element' && rendered && files" :key="`${component} ${selected} menu`" @alone="styleAlone"
            :node="selectedNode" :root="rootNode" :element="selectedElement" :css="savingCss ?? files.css" :tokens="`${source!.tokens}\n${siteStyles}`"
            :rendered="rendered" :rule="chosenRule" :media="media" :layout="layout" :zoom="zoom" :has-images="hasImages"
            @preview="setPreview" @save="saveStyle" @image="pickBackground"
          >
            <NodeTools
              v-if="canRemove" :what="selectedItem ? 'item' : 'element'" :can-move-back="canMove(-1)" :can-move-forward="canMove(1)"
              :component="isInstance ? selectedNode.name : undefined" :is-image="isImage" @image="pickImage" @enter="enter(selectedNode.name)" @duplicate="duplicate" @move="moveSelected" @remove="removeSelected"
            />
          </QuickMenu>
        </template>
      </CanvasView>
      <div v-else class="canvas">
        <div v-if="source && names.length === 0" class="welcome">
          <h2>What do you want to design first?</h2>
          <p>A component can be a small thing, such as a button, or a whole section or page made of others.</p>
          <NameForm :suggestions="['Hero', 'Header', 'Card', 'Page']" @create="create" />
        </div>
      </div>

      <CheckPanel
        v-if="isChecking && component" :component="component" :revision="revisions[component]" :width="width ?? 1280" :language="language" :selected="selectedRow?.path" :label-of="checkedName"
        @select="select(idOf($event))" @enter="enter" @close="isChecking = false"
      />
      <nav class="crumbs" aria-label="Selection">
        <template v-if="ancestors.length > 0">
          <button v-for="row in ancestors" :key="row.id" type="button" :aria-current="row.id === selected" @click="select(row.id, selectedItems)">
            {{ row.name }}
          </button>
        </template>
        <span v-else class="note">Click an element to select it.</span>
        <span v-if="hint" class="keys">{{ hint }}</span>
      </nav>
    </main>

    <aside ref="inspector" class="inspector" aria-label="Inspector">
      <template v-if="selectedRow && selectedNode && files">
        <header>
          <AppIcon :name="iconOfRow(selectedRow)" />
          <h2>{{ selectedRow.name }}</h2>
          <div v-if="canRemove" class="joined" role="group" aria-label="Node">
            <button type="button" aria-label="Move up" :disabled="!neighbor(-1)" title="Move up (Alt+Up)" @click="moveBy(-1)"><AppIcon name="up" /></button>
            <button type="button" aria-label="Move down" :disabled="!neighbor(1)" title="Move down (Alt+Down)" @click="moveBy(1)"><AppIcon name="down" /></button>
            <button type="button" aria-label="Delete" title="Delete (Delete)" @click="remove"><AppIcon name="trash" /></button>
          </div>
        </header>
        <ValuesPanel
          v-if="selectedValues.length > 0" :key="`${component} ${selectedRow.id} ${language} ${view?.current} values`"
          :values="selectedValues" :language="language" @change="setValue"
        />
        <ContentPanel
          :key="`${component} ${selectedRow.id}`" :node="selectedNode" :path="selectedRow.path"
          :project="compiled?.project" @change="change"
        />
        <VariantPanel
          v-if="!canRemove && selectedRow.kind === 'element' && view" :key="`${component} variants`"
          :project="view.project" :component="view.component" :fixtures="view.fixtures" @add="addVariant"
        />
        <StylePanel
          v-if="selectedNode.type === 'element' && selectedElement && !isInstance && rendered"
          :key="`${component} ${selectedRow.id} ${width} ${isEveryWidth} styles`" :node="selectedNode" :element="selectedElement" :root="rootNode"
          :path="selectedRow.path" :html="html" :css="files.css" :tokens="`${source!.tokens}\n${siteStyles}`" :rendered="rendered" :rule="chosenRule" :media="media" @change="change" @rule="setRule" @alone="styleAlone"
        />
        <section v-else-if="isInstance" class="group">
          <h3>Styles</h3>
          <p class="hint">Its own component sets its styles.</p>
          <button type="button" class="action" @click="enter(selectedRow.name)">Open {{ selectedRow.name }}</button>
        </section>
        <p v-else-if="selectedRow.kind === 'element'" class="note">This example does not show it. Choose another one to edit its styles.</p>
      </template>
      <DesignPanel v-else-if="source" :values="designValues" :brand="brand" @save="saveValues" @name="setName" @preview="previewValue = $event" @share="setBrand({ action: 'share', values: [$event] })">
        <section v-if="self?.isBrand" class="group brand" aria-label="Brand">
          <div class="title"><h3><AppIcon name="brand" />{{ self.name }}</h3></div>
          <p class="hint">This is the brand: what changes here changes in all of its projects.</p>
        </section>
        <BrandPanel v-else :brand="brand" :component="component" :is-busy="isAdding" @act="setBrand" @logo="addLogo" />
      </DesignPanel>
    </aside>
    <ImagePicker v-if="picking" :current="picking.current" :is-busy="isAdding" @choose="useImage" @file="replaceImage" @close="closeImages" />
  </div>
</template>
