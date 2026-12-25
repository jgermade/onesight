import postcss from 'postcss'
import { FormatError } from './diagnostics.js'
import type { ComponentSource } from './validate.js'

/** A name between others: `--color` is not in `--color-text`, nor in `btn--color`. */
const whole = (name: string): string => `(?<![\\w-])${name}(?![\\w-])`

/** Gives another name to a custom property in a stylesheet, where it gets its value and where it is used. */
export function renameValue(css: string, from: string, to: string): string {
  return css.replace(new RegExp(whole(from), 'g'), to)
}

/** The same in a component. In its markup, `var()` can be in an attribute of an image. */
export function renameValueIn({ html, css, fixtures }: ComponentSource, from: string, to: string): ComponentSource {
  const uses = (text: string): string => text.replace(new RegExp(`(var\\(\\s*)${from}(?![\\w-])`, 'g'), (_, start: string) => start + to)
  return { html: uses(html), css: renameValue(css, from, to), fixtures: uses(fixtures) }
}

/** Takes away every value that a stylesheet gives to a custom property, also for a theme or a width. */
export function dropValue(css: string, name: string): string {
  let root
  try {
    root = postcss.parse(css)
  } catch (error) {
    throw new FormatError('invalid-css', (error as Error).message)
  }
  root.walkAtRules('property', (rule) => { if (rule.params.trim() === name) rule.remove() })
  root.walkDecls(name, (declaration) => {
    let parent = declaration.parent
    declaration.remove()
    while (parent && parent.type !== 'root' && parent.nodes?.length === 0) {
      const empty = parent
      parent = parent.parent as typeof parent
      empty.remove()
    }
  })
  return root.toString()
}

/** Whether a component uses another one, also in the slots of its examples. */
export const usesComponent = ({ html, fixtures }: ComponentSource, name: string): boolean => new RegExp(`<${name}(?=[\\s/>])`).test(`${html}\n${fixtures}`)

/** Gives another name to a component in the files of one: its own, or one that uses it. */
export function renameComponentIn({ html, css, fixtures }: ComponentSource, from: string, to: string): ComponentSource {
  const tags = (text: string): string => text.replace(new RegExp(`(</?)${from}(?=[\\s/>])`, 'g'), (_, start: string) => start + to)
  const declared = new RegExp(`(<template\\b[^>]*?\\bcomponent=)(["']?)${from}\\2(?=[\\s>])`, 'g')
  return { html: tags(html).replace(declared, (_, start: string, quote: string) => `${start}${quote}${to}${quote}`), css, fixtures: tags(fixtures) }
}
