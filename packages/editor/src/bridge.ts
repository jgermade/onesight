import type { Component as VueComponent } from 'vue'
import { camelize, defineComponent, h, inject, onBeforeUnmount, onMounted, shallowRef, Teleport } from 'vue'
import { $batch, $raw, $toRaw, Component79 } from 'jq79'
import { THUMBS } from './thumbs'

/** In jq79 these are directives, so what has them as a property gives them another name. */
const NAMES: Readonly<Record<string, string>> = { selected: 'chosen', html: 'markup' }
/** The events whose detail is a list of arguments. */
const SPREAD = new Set(['ValuesPanel change', 'VariantPanel add'])

/**
 * A component of jq79 inside the part of the editor that is still in Vue.
 * It goes away with the last component in Vue.
 */
export function inVue(name: string, definition: Component79): VueComponent {
  const { template, scripts, styles, modules, filename, siblings } = definition
  return defineComponent({
    name,
    inheritAttrs: false,
    setup(_, { attrs, slots }) {
      const host = shallowRef<HTMLElement>()
      const content = document.createElement('div')
      content.style.display = 'contents'
      const component = new Component79({ template, scripts, styles, name: definition.name!, modules: modules!, filename: filename!, siblings: siblings! })
      if (slots['default']) component.slots = { default: () => content }
      const thumbs = inject(THUMBS, undefined)

      const values = (): Record<string, unknown> => {
        const props: Record<string, unknown> = { thumbs: thumbs?.value }
        for (const [key, value] of Object.entries(attrs)) if (!/^on[A-Z]/.test(key)) props[NAMES[key] ?? camelize(key)] = value
        // It is data of Vue, which is replaced and not changed.
        for (const key in props) props[key] = $raw(props[key])
        return props
      }
      for (const key of Object.keys(attrs)) {
        if (!/^on[A-Z]/.test(key)) continue
        const event = key.slice(2).replace(/\B[A-Z]/g, '-$&').toLowerCase()
        component.on(event, (emitted, payload) => {
          emitted.stopPropagation()
          const handler = attrs[key] as (...args: unknown[]) => void
          if (SPREAD.has(`${name} ${event}`)) handler(...(payload as unknown[]))
          else handler($toRaw(payload ?? undefined))
        })
      }
      let last = values()
      component.render(last)
      onBeforeUnmount(() => component.destroy())
      onMounted(() => component.mount(host.value!))
      return () => {
        const next = values()
        const changed = Object.keys({ ...last, ...next }).filter((key) => last[key] !== next[key])
        last = next
        const { data } = component
        if (data && changed.length > 0) $batch(() => { for (const key of changed) data[key] = next[key] })
        return [h('div', { style: 'display: contents', ref: host }),
          ...(slots['default'] ? [h(Teleport, { to: content }, slots['default']())] : [])]
      }
    },
  })
}
