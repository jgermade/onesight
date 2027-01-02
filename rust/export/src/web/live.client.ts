// Generated from views.json. Do not edit.
// What changes in a page without asking for another one: the state of its view, and what its components remember.
import type { Action, Read } from './live'

type Values = Record<string, unknown>
interface Shown { read: Read; show: (value: unknown) => void }
let state: Values = {}
let shown: Shown[] = []
let view = ''
let language = ''

/** What the code of each view does with its events. With the transitions of Astro there can be several. */
type Handler = (...given: unknown[]) => unknown
const heard: Record<string, Readonly<Record<string, Handler | undefined>>> = {}
/** The code of a view, which has what happens with its events in `on`. */
export function hear(view: string, code: { readonly on?: object }): void {
  heard[view] = (code.on ?? {}) as Record<string, Handler>
}

/** What the page shows now. */
export const current = (): Readonly<Values> => state
/** Changes the state of the page, for the scripts of the site. */
export function set(values: Readonly<Values>): void {
  state = { ...state, ...values }
  for (const { read, show } of shown) if ('state' in read && Object.hasOwn(values, read.state)) show(valueOf(read))
}

function valueOf(read: Read | undefined, target?: EventTarget | null, given?: unknown): unknown {
  if (!read) return undefined
  if ('value' in read) return read.value
  if ('event' in read) {
    const found = target ? (target as unknown as Values)[read.event] : given
    return found
  }
  const value = (read.steps ?? []).reduce<unknown>((at, step) => (at as Values | null | undefined)?.[step], state[read.state])
  return read.not ? !value : value
}

function run(action: Action, event: Event): void {
  const from = event.currentTarget as Element
  const value = (read: Read | undefined): unknown => valueOf(read, from)
  if ('send' in action) {
    const handler = heard[view]?.[action.send]
    if (handler) {
      if (event.type === 'submit') event.preventDefault()
      const moment = { language, state, set, element: from, form: from.closest('form'), event }
      void (action.value ? handler(value(action.value), moment) : handler(moment))
      return
    }
    const detail = { value: value(action.value), set }
    // Without anybody who takes care of it, the browser does what it does.
    if (!from.dispatchEvent(new CustomEvent(`onesight:${action.send}`, { detail, bubbles: true, cancelable: true }))) event.preventDefault()
    return
  }
  if (event.type === 'submit') event.preventDefault()
  if ('toggle' in action) set({ [action.toggle]: state[action.toggle] !== true })
  else if ('set' in action) set({ [action.set]: value(action.to) })
  else location.assign(action.go.replace(/onesight-value-(\d+)/g, (_, index: string) => encodeURIComponent(String(value(action.with[Number(index)])))))
}

/** `?hidden` is there or not. The others have their value. */
function showIn(element: Element, name: string): (value: unknown) => void {
  if (name.startsWith('?')) {
    const own = name.slice(1)
    return (value) => {
      element.toggleAttribute(own, Boolean(value))
      if (own === 'checked') (element as HTMLInputElement).checked = Boolean(value)
    }
  }
  return (given) => {
    const value = given
    if (value === undefined || value === null) element.removeAttribute(name)
    else element.setAttribute(name, String(value))
    const field = element as HTMLInputElement
    // Writing the same again would move the cursor.
    if (name === 'value' && field.value !== String(value ?? '')) field.value = String(value ?? '')
  }
}

/** What some components remember, as they start. */
const memoryOf = (elements: Iterable<Element>): Values => {
  const marks = [...elements].map((element) => element.getAttribute('data-onesight-remembers'))
  return Object.assign({}, ...marks.map((mark) => (mark ? JSON.parse(mark) as Values : {}))) as Values
}

/** What is between two comments, which is there only if something holds. */
function block(start: Comment, end: Comment): (value: unknown) => void {
  let away: DocumentFragment | undefined
  const first = start.nextSibling
  if (first instanceof HTMLTemplateElement && first.hasAttribute('data-onesight-away')) {
    away = document.createDocumentFragment()
    away.append(first.content)
    first.remove()
    scan(away)
  }
  return (value) => {
    if (value && away) {
      end.before(away)
      away = undefined
    } else if (!value && !away) {
      away = document.createDocumentFragment()
      while (start.nextSibling && start.nextSibling !== end) away.append(start.nextSibling)
      // What is no longer there forgets.
      set(memoryOf(away.querySelectorAll('[data-onesight-remembers]')))
    }
  }
}

function scan(root: Node): void {
  const comments: Comment[] = []
  const elements: Element[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_COMMENT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) (node instanceof Comment ? comments : elements).push(node as never)
  for (const element of elements) {
    const live = element.getAttribute('data-onesight-live')
    for (const [name, read] of Object.entries<Read>(live ? JSON.parse(live) : {})) shown.push({ read, show: showIn(element, name) })
    const on = element.getAttribute('data-onesight-on')
    for (const [name, actions] of Object.entries<Action | Action[]>(on ? JSON.parse(on) : {})) {
      // They read the page before it changes, and by then the event may have no element.
      element.addEventListener(name, (event) => { for (const action of [actions].flat()) run(action, event) })
    }
  }
  state = { ...memoryOf(elements), ...state }
  const open: Comment[] = []
  for (const comment of comments) {
    if (comment.data.startsWith('onesight-')) open.push(comment)
    if (comment.data !== '/onesight') continue
    const start = open.pop()
    if (!start) continue
    const [, kind, json] = /^onesight-(\w+) ([^]*)$/.exec(start.data)!
    const read = JSON.parse(json!) as Read
    if (kind === 'if') shown.push({ read, show: block(start, comment) })
    else {
      const text = document.createTextNode('')
      while (start.nextSibling !== comment) {
        text.data += start.nextSibling!.textContent
        start.nextSibling!.remove()
      }
      start.after(text)
      shown.push({ read, show: (value) => { text.data = String(value ?? '') } })
    }
  }
}

let last: Element | null = null
function start(): void {
  if (document.body === last) return
  last = document.body
  const first = document.getElementById('onesight-state')
  shown = []
  view = first?.dataset.view ?? ''
  language = first?.dataset.language ?? ''
  state = first ? JSON.parse(first.textContent!) as Values : {}
  scan(document.body)
}
start()
// With the transitions of Astro the page changes and the script stays.
document.addEventListener('astro:page-load', start)
