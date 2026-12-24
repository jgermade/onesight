import type { NodePath } from '@onesight/core'
import type { Items } from '@onesight/render'
import { contains, idOf } from './tree'

/** What the canvas shows now, for the panels that need the real elements. */
export interface Rendered {
  element(path: NodePath): Element | undefined
  /** The items of the lists around the first element or text of a node. */
  items(path: NodePath): Items | undefined
  /** Nodes of the document with an element that matches a selector. */
  matching(selector: string): string[]
}

export function renderedFrom(origins: ReadonlyMap<Node, NodePath>, items: ReadonlyMap<Node, Items>): Rendered {
  const isElement = (node: Node): node is Element => node.nodeType === 1
  return {
    element: (path) => {
      const found = [...origins].find(([node, at]) => isElement(node) && at.length === path.length && contains(path, at))
      return found?.[0] as Element | undefined
    },
    items: (path) => {
      const found = [...origins].find(([, at]) => idOf(at) === idOf(path))
      return found && items.get(found[0])
    },
    matching: (selector) => {
      const ids = new Set<string>()
      for (const [node, at] of origins) {
        try {
          if (isElement(node) && node.matches(selector)) ids.add(idOf(at))
        } catch {
          return []
        }
      }
      return [...ids]
    },
  }
}
