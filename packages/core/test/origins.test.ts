import { expect, it } from 'vitest'
import type { ModelNode, Node } from '../src/index.js'
import { compileProject, nodeAt, parse } from '../src/index.js'
import { loadExamples } from './examples.js'

const examples = loadExamples()
const result = compileProject(examples)
if (!result.ok) throw new Error('The examples have errors.')

/** What a node of the document becomes in the model. */
function kindOf(node: Node): string {
  if (node.type !== 'element') return node.type
  if (node.name === 'slot') return 'slot'
  if (node.name.includes('-')) return 'instance'
  if (node.name !== 'template') return 'element'
  return node.attributes.some(({ name }) => name === 'each') ? 'each' : 'if'
}

it.each([...result.project.components])('knows where each node of %s comes from', (name, model) => {
  const root = parse(examples.components[name]!.html).find((node) => node.type === 'element')!
  let count = 0
  const visit = (value: unknown): void => {
    if (typeof value !== 'object' || value === null || value instanceof Map) {
      if (value instanceof Map) [...value.values()].forEach(visit)
      return
    }
    if ('kind' in value && 'at' in value) {
      const node = value as ModelNode
      if (node.at.length === 0) {
        expect(node).toMatchObject({ kind: 'text', value: ' ' })
        return
      }
      expect(kindOf(nodeAt(root, node.at)), node.at.join('.')).toBe(node.kind)
      count++
    }
    Object.values(value).forEach(visit)
  }
  visit(model.root)
  expect(count).toBeGreaterThan(1)
})
