import { describe, expect, it } from 'vitest'
import type { Operation, ProjectSource } from './rust.js'
import {
  OperationError, applyEdits, applyOperations, compileProject, invertEdits, outline, printJson, validateProject,
} from './rust.js'
import { loadExamples } from './examples.js'

const examples = loadExamples()

function project(body: string, css = ''): ProjectSource {
  const html = `<template component="x-a" props="on: boolean = true; label: string = 'l'">\n  ${body}\n</template>\n`
  return { types: '', tokens: '', components: { 'x-a': { html, css, fixtures: '{\n  "default": { "props": {} }\n}\n' } } }
}

/** Body of the component after the operations, which must be valid and reversible. */
function run(body: string, ...operations: Operation[]): string {
  const before = project(body)
  const { project: after, edits, introduced } = applyOperations(before, 'x-a', operations)
  expect(introduced).toEqual([])
  expect(applyEdits(after, invertEdits(edits))).toEqual(before)
  expect(applyEdits(before, edits)).toEqual(after)
  return after.components['x-a']!.html.split('\n').slice(1, -2).join('\n').slice(2)
}

const failure = (operations: Operation[], source = project('<div><b>x</b><br></div>')): string => {
  try {
    applyOperations(source, 'x-a', operations)
  } catch (error) {
    if (error instanceof OperationError) return error.message
    throw error
  }
  throw new Error('It did not fail.')
}

const LIST = '<ul>\n    <li>a</li>\n    <li>b</li>\n  </ul>'

describe('insert', () => {
  it.each([
    [LIST, 0, '<ul>\n    <hr>\n    <li>a</li>\n    <li>b</li>\n  </ul>'],
    [LIST, 1, '<ul>\n    <li>a</li>\n    <hr>\n    <li>b</li>\n  </ul>'],
    [LIST, 2, '<ul>\n    <li>a</li>\n    <li>b</li>\n    <hr>\n  </ul>'],
    ['<ul></ul>', 0, '<ul>\n    <hr>\n  </ul>'],
    ['<ul>\n  </ul>', 0, '<ul>\n    <hr>\n  </ul>'],
    ['<p>a {label}</p>', 1, '<p>a <hr>{label}</p>'],
    ['<p><b>a</b><i>b</i></p>', 2, '<p><b>a</b><i>b</i><hr></p>'],
    ['<pre>\n  a <b>c</b>\n</pre>', 1, '<pre>\n  a <hr><b>c</b>\n</pre>'],
  ])('%j at %i', (body, index, expected) => {
    expect(run(body, { op: 'insert', parent: [0], index, html: '<hr>' })).toBe(expected)
  })

  it('indents a fragment and appends by default', () => {
    const html = '\n<li>\n  <b>c</b>\n  <pre>\n x</pre>\n</li>\n'
    expect(run(LIST, { op: 'insert', parent: [0], html })).toBe(
      '<ul>\n    <li>a</li>\n    <li>b</li>\n    <li>\n      <b>c</b>\n      <pre>\n x</pre>\n    </li>\n  </ul>',
    )
  })
})

describe('move and remove', () => {
  it.each<[string, Operation, string]>([
    ['up', { op: 'move', node: [0, 1], parent: [0], index: 0 }, '<ul>\n    <li>b</li>\n    <li>a</li>\n  </ul>'],
    ['to the end', { op: 'move', node: [0, 0], parent: [0] }, '<ul>\n    <li>b</li>\n    <li>a</li>\n  </ul>'],
    ['to its own place', { op: 'move', node: [0, 0], parent: [0], index: 1 }, LIST],
    ['into a sibling', { op: 'move', node: [0, 0], parent: [0, 1], index: 0 }, '<ul>\n    <li><li>a</li>b</li>\n  </ul>'],
    ['first out', { op: 'remove', node: [0, 0] }, '<ul>\n    <li>b</li>\n  </ul>'],
    ['last out', { op: 'remove', node: [0, 1] }, '<ul>\n    <li>a</li>\n  </ul>'],
  ])('%s', (_, operation, expected) => expect(run(LIST, operation)).toBe(expected))

  it('changes the indentation of what it moves', () => {
    const body = '<div>\n    <p>\n      <b>\n        <i>x</i>\n      </b>\n    </p>\n    <hr>\n  </div>'
    expect(run(body, { op: 'move', node: [0, 0, 0], parent: [0], index: 1 })).toBe(
      '<div>\n    <p></p>\n    <b>\n      <i>x</i>\n    </b>\n    <hr>\n  </div>',
    )
  })

  it('leaves no space behind the last child', () => {
    expect(run('<ul>\n    <li>a</li>\n  </ul>', { op: 'remove', node: [0, 0] })).toBe('<ul></ul>')
  })
})

describe('setAttr and setText', () => {
  it.each<[string, string, string | true | null, string]>([
    [`<p  class='a'   id=b>x</p>`, 'class', 'z', `<p  class="z"   id=b>x</p>`],
    ['<p\n    id="a"\n  >x</p>', 'title', '{label}', '<p\n    id="a"\n    title="{label}"\n  >x</p>'],
    ['<p>x</p>', 'hidden', true, '<p hidden>x</p>'],
    ['<p id="a" hidden>x</p>', 'id', null, '<p hidden>x</p>'],
    ['<p>x</p>', 'title', 'a "b" & {c', '<p title="a &quot;b&quot; &amp; &#123;c">x</p>'],
    ['<p>x</p>', 'data-off', '{!on}', '<p data-off="{!on}">x</p>'],
    ['<p>x</p>', 'on-click', 'go(label)', '<p on-click="go(label)">x</p>'],
  ])('%j %s=%j', (body, name, value, expected) => {
    expect(run(body, { op: 'setAttr', node: [0], name, value })).toBe(expected)
  })

  it.each<[string, number[], string, string]>([
    ['<p>old</p>', [0], 'Hi {label}!', '<p>Hi {label}!</p>'],
    ['<p>\n    old\n    <b>x</b>\n  </p>', [0, 0], 'new &amp; {label}', '<p>\n    new &amp; {label}\n    <b>x</b>\n  </p>'],
    ['<p>a {label}</p>', [0, 1], 'b', '<p>a b</p>'],
  ])('%j at %j', (body, node, text, expected) => {
    expect(run(body, { op: 'setText', node, text })).toBe(expected)
  })
})

describe('setTag', () => {
  const run = (html: string, tag: string): string => applyOperations(
    { types: '', tokens: '', components: { 'x-a': { html: `<template component="x-a"><div>${html}</div></template>`, css: '', fixtures: '{ "default": { "props": {} } }' } } },
    'x-a', [{ op: 'setTag', node: [0, 0], tag }]).project.components['x-a']!.html

  it('changes what an element is, and keeps all that it has', () =>
    expect(run('<p class="a">A <em>b</em></p >', 'h1')).toContain('<div><h1 class="a">A <em>b</em></h1></div>'))

  it.each([['<p></p>', 'img'], ['<p></p>', 'x-b'], ['<p></p>', 'template'], ['<p></p>', 'H1 x'], ['<img src="a" alt="">', 'p']])(
    'refuses %s as %s', (html, tag) => expect(() => run(html, tag)).toThrow())
})

describe('setProp', () => {
  const run = (name: string, optional: boolean): string => applyOperations(
    { types: '', tokens: '', components: { 'x-a': { html: '<template component="x-a" props="a: string; b: string = \'x\'"><p>{a}{b}</p></template>', css: '', fixtures: '{ "default": { "props": { "a": "1" } } }' } } },
    'x-a', [{ op: 'setProp', name, optional }]).project.components['x-a']!.html

  it('makes a prop optional', () => {
    expect(run('a', true)).toContain('props="a?: string; b')
    expect(run('a', false)).toContain('props="a: string; b')
  })
  it.each(['b', 'c'])('refuses it for %s', (name) => expect(() => run(name, true)).toThrow())
})

describe('setKeyframes', () => {
  const run = (css: string, name: string, frames: Extract<Operation, { op: 'setKeyframes' }>['frames']): string =>
    applyOperations({ types: '', tokens: '', components: { 'x-a': { html: '<template component="x-a"><p class="a"></p></template>', css, fixtures: '{ "default": { "props": {} } }' } } }, 'x-a', [{ op: 'setKeyframes', name, frames }]).project.components['x-a']!.css

  it('creates, replaces and removes an animation, and touches nothing else', () => {
    const css = '.a { animation: rise 1s; }\n'
    const made = run(css, 'rise', { from: { opacity: '0' }, '50%, 60%': { opacity: '.5', transform: 'none' } })
    expect(made).toBe(`${css}\n@keyframes rise {\n  from {\n    opacity: 0;\n  }\n  50%, 60% {\n    opacity: .5;\n    transform: none;\n  }\n}\n`)
    expect(run(made, 'rise', { to: { opacity: '1' } })).toBe(`${css}\n@keyframes rise {\n  to {\n    opacity: 1;\n  }\n}\n`)
    expect(run(made, 'rise', null).trim()).toBe(css.trim())
  })

  it.each([['a b', { to: {} }], ['a', {}], ['a', { '120%': {} }], ['a', { 'to { } } .b': {} }], ['a', { to: { color: 'red } } .b {' } }], ['a', null]])(
    'refuses %s %j', (name, frames) => expect(() => run('', name, frames as never)).toThrow())
})

describe('setStyle', () => {
  const style = (css: string, operation: Omit<Extract<Operation, { op: 'setStyle' }>, 'op'>): string => {
    const before = project('<div class="a">x</div>', css)
    const { project: after, edits, introduced } = applyOperations(before, 'x-a', [{ op: 'setStyle', ...operation }])
    expect(introduced).toEqual([])
    expect(applyEdits(after, invertEdits(edits))).toEqual(before)
    return after.components['x-a']!.css
  }

  it('creates the first rule', () => {
    expect(style('', { selector: '.a', declarations: { color: 'red', gap: 'var(--space-1)' } })).toBe(
      '.a {\n  color: red;\n  gap: var(--space-1);\n}\n',
    )
    expect(style('.b { gap: 1px }\n', { selector: '.a', media: '(width < 9px)', declarations: { color: 'red' } })).toBe(
      '.b { gap: 1px }\n@media (width < 9px) {\n  .a {\n    color: red;\n  }\n}\n',
    )
  })

  it('changes, adds and removes declarations, and keeps the rest', () => {
    const css = '/* top */\n.a   { color:red; /* why */\n  margin: 0 }\n.b { gap: 1px }\n'
    expect(style(css, { selector: '.a', declarations: { color: 'blue !important', margin: null } })).toBe(
      '/* top */\n.a   { color:blue !important /* why */ }\n.b { gap: 1px }\n',
    )
  })

  it('puts a rule for some widths where it wins', () => {
    const red = { selector: '.a', declarations: { color: 'red' } }
    const block = (media: string): string => `@media ${media} {\n  .a {\n    color: red;\n  }\n}\n`
    // The block that is there goes before the rule for every width.
    const early = '@media (max-width: 767px) {\n  .b { gap: 1px }\n}\n.a { gap: 2px }\n'
    expect(style(early, { ...red, media: '(max-width: 767px)' })).toBe(early + block('(max-width: 767px)'))
    // A phone also matches the query for a tablet.
    const phone = '.a { gap: 2px }\n@media (width < 768px) {\n  .a { gap: 1px }\n}\n'
    expect(style(phone, { ...red, media: '(max-width: 1023px)' })).toBe(phone.replace('@media', `${block('(max-width: 1023px)')}@media`))
  })

  it('removes a rule that becomes empty, and its media query', () => {
    const css = '.b { gap: 1px }\n@media (width < 9px) {\n  .a { color: red }\n}\n'
    expect(style(css, { selector: '.a', media: '(width <  9px)', declarations: { color: null } })).toBe('.b { gap: 1px }\n')
  })

  it.each([['color', 'red; } b { gap: 1px'], ['color', 'red; gap: 1px'], ['color:red;gap', '1px'], ['color', '']])(
    'rejects %s: %s',
    (property, value) => expect(failure([{ op: 'setStyle', selector: '.a', declarations: { [property]: value } }])).toBeTruthy(),
  )
  it.each(['.a {} .b', '.a { color: red } .b', '@media x'])('rejects the selector %s', (selector) => {
    expect(failure([{ op: 'setStyle', selector, declarations: { color: 'red' } }])).toBeTruthy()
  })
})

describe('props, variants and fixtures', () => {
  it('prints the fixtures of the examples as they are', () => {
    for (const { fixtures } of Object.values(examples.components)) expect(printJson(JSON.parse(fixtures))).toBe(fixtures)
  })

  it('adds a required prop to every fixture', () => {
    const { project: after, introduced } = applyOperations(examples, 'user-list', [
      { op: 'addProp', name: 'owner', type: 'User', fixture: { id: 'u9', name: 'Eve', email: 'eve@example.com' } },
    ])
    expect(introduced).toEqual([])
    const { html, fixtures } = after.components['user-list']!
    expect(html).toContain('props="title: string; users: User[]; compact: boolean = false; owner: User"')
    expect(fixtures.match(/"eve@example.com"/g)).toHaveLength(4)
  })

  it('adds a value to an existing variant', () => {
    const { project: after, introduced } = applyOperations(examples, 'app-button', [
      { op: 'addVariant', prop: 'size', value: 'lg', declarations: { padding: 'var(--space-4)' } },
    ])
    expect(introduced).toEqual([])
    const { html, css } = after.components['app-button']!
    expect(html).toContain(`size: 'sm' | 'md' | 'lg' = 'md'`)
    expect(css).toMatch(/\.button\[data-size='lg'\] \{\n {2}padding: var\(--space-4\);\n\}\n$/)
  })

  it('creates a variant with its attribute', () => {
    expect(run('<p class="card big">x</p>', { op: 'addVariant', prop: 'cardTone', value: 'dark', default: 'light', declarations: { color: 'red' } }))
      .toBe('<p class="card big" data-card-tone="{cardTone}">x</p>')
  })

  it('declares, changes and forgets what a component remembers', () => {
    const source = project('<p title="{on}">x</p>'.replace(' title="{on}"', ''))
    const set = (from: ProjectSource, ...operations: Operation[]): ProjectSource => {
      const { project: after, edits, introduced } = applyOperations(from, 'x-a', operations)
      expect(introduced).toEqual([])
      expect(applyEdits(after, invertEdits(edits))).toEqual(from)
      return after
    }
    const open = set(source, { op: 'setMemory', name: 'isOpen', type: 'boolean', default: false }, { op: 'setMemory', name: 'size', type: "'s' | 'm'", default: 's' },
      { op: 'setFixture', name: 'open', fixture: { props: {}, remembers: { isOpen: true } } })
    expect(open.components['x-a']!.html.split('\n')[0]).toBe(`<template component="x-a" props="on: boolean = true; label: string = 'l'" remembers="isOpen: boolean = false; size: 's' | 'm' = 's'">`)
    expect(JSON.parse(open.components['x-a']!.fixtures).open).toEqual({ props: {}, remembers: { isOpen: true } })
    const other = set(open, { op: 'setMemory', name: 'isOpen', type: 'boolean', default: true }, { op: 'setMemory', name: 'size', type: null })
    expect(other.components['x-a']!.html).toContain(' remembers="isOpen: boolean = true">')
    const none = set(other, { op: 'setMemory', name: 'isOpen', type: null })
    expect(none.components['x-a']!.html).toBe(source.components['x-a']!.html)
    expect(JSON.parse(none.components['x-a']!.fixtures).open).toEqual({ props: {} })
  })

  it('creates and replaces shared types without touching the others', () => {
    const { project: after } = applyOperations(examples, 'app-button', [
      { op: 'setType', name: 'Tab', members: { id: 'string', label: 'string', active: 'boolean', 'badge?': 'number', 'user?': 'User' } },
      { op: 'setType', name: 'Color', members: { hex: 'string' } },
    ])
    expect(after.types.startsWith(examples.types.slice(0, examples.types.indexOf('export interface Tab')))).toBe(true)
    expect(after.types).toMatch(/ {2}user\?: User\n\}\n\nexport interface Color \{\n {2}hex: string\n\}\n$/)
  })
})

describe('create', () => {
  it('creates a component that compiles, and undoes it', () => {
    const { project: after, edits, introduced } = applyOperations(examples, 'user-card', [
      { op: 'create', html: '<article class="card">\n  <h3>{user.name}</h3>\n</article>' },
      { op: 'addProp', name: 'user', type: 'User', fixture: { id: 'u1', name: 'Ada', email: 'a@example.com' } },
      { op: 'insert', parent: [0], html: '<app-button size="sm" on-press="open(user.id)">Open</app-button>' },
      { op: 'setStyle', selector: '.card', declarations: { padding: 'var(--space-4)' } },
    ])
    expect(introduced).toEqual([])
    expect(after.components['user-card']!.html).toBe(`<template component="user-card" props="user: User">
  <article class="card">
    <h3>{user.name}</h3>
    <app-button size="sm" on-press="open(user.id)">Open</app-button>
  </article>
</template>
`)
    expect(compileProject(after).ok).toBe(true)
    expect(applyEdits(after, invertEdits(edits))).toEqual(examples)
  })
})

describe('errors', () => {
  it.each<[string, Operation]>([
    ['There is no node 0.5.', { op: 'remove', node: [0, 5] }],
    ['cannot be removed', { op: 'remove', node: [] }],
    ['out of range', { op: 'insert', parent: [0], index: 9, html: '<b></b>' }],
    ['<br> cannot have content', { op: 'insert', parent: [0, 1], html: 'x' }],
    ['<br> cannot have content', { op: 'setText', node: [0, 1], text: 'x' }],
    ['into itself', { op: 'move', node: [0], parent: [0, 0] }],
    ['is not closed', { op: 'insert', parent: [0], html: '<b>' }],
    ['contains elements', { op: 'setText', node: [0], text: 'x' }],
    ['only takes text', { op: 'setText', node: [0, 0], text: '<i>x</i>' }],
    ['not a property path', { op: 'setAttr', node: [0], name: 'title', value: '{a + b}' }],
    ['not a valid attribute name', { op: 'setAttr', node: [0], name: 'a="b" c', value: 'x' }],
    ['has no attribute', { op: 'setAttr', node: [0], name: 'id', value: null }],
    ['give "fixture"', { op: 'addProp', name: 'n', type: 'number' }],
    ['is not one prop', { op: 'addProp', name: 'n', type: 'number; m: number', fixture: 1 }],
    ['does not remember "isOpen"', { op: 'setMemory', name: 'isOpen', type: null }],
    ['needs the value that it starts with', { op: 'setMemory', name: 'isOpen', type: 'boolean' }],
    ['give "default"', { op: 'addVariant', prop: 'size', value: 'sm' }],
    ['not a union', { op: 'addVariant', prop: 'label', value: 'sm' }],
    ['already exists', { op: 'create', html: '<b></b>' }],
    ['is not one interface', { op: 'setType', name: 'A { a: string } export interface B', members: { b: 'string' } }],
  ])('%s', (message, operation) => expect(failure([operation])).toContain(message))

  it('says which operation failed', () => {
    const operations: Operation[] = [{ op: 'remove', node: [0, 0] }, { op: 'remove', node: [0, 9] }]
    expect(() => applyOperations(project('<p><b>x</b></p>'), 'x-a', operations)).toThrow(expect.objectContaining({ index: 1 }))
  })

  it('reports the errors it introduces, but not the ones that were there', () => {
    const broken = project('<div>{nope}</div>')
    expect(applyOperations(broken, 'x-a', [{ op: 'insert', parent: [0], html: '{label}' }]).introduced).toEqual([])
    const { introduced } = applyOperations(broken, 'x-a', [{ op: 'insert', parent: [0], html: '{neither}' }])
    expect(introduced.map(({ message }) => message)).toEqual(['"neither" does not exist here.'])
  })

  it('refuses to undo on a file that has changed', () => {
    const { project: after, edits } = applyOperations(examples, 'user-list', [{ op: 'setAttr', node: [0], name: 'class', value: 'z' }])
    const { 'user-list': list, ...others } = after.components
    const changed = { ...after, components: { ...others, 'user-list': { ...list!, html: `<!-- a -->${list!.html}` } } }
    expect(() => applyEdits(changed, invertEdits(edits))).toThrow('not in the state')
  })
})

describe('random sequences', () => {
  it('do what they say to the tree and undo byte for byte', () => {
    let seed = 7
    const random = (limit: number): number => (seed = (seed * 48271) % 2147483647) % limit
    /** Tree of the outline: `path  source`, without indentation. */
    const nodes = (html: string): Map<string, string> =>
      new Map(outline(html).split('\n').map((line) => line.trim().split(/ {2}(.*)/s) as [string, string]))
    const names = Object.keys(examples.components)
    let applied = 0
    for (let round = 0; round < 400; round++) {
      const name = names[random(names.length)]!
      let current = examples
      const undo = []
      for (let step = 0; step < 5; step++) {
        const before = nodes(current.components[name]!.html)
        const paths = [...before.keys()].filter((path) => path !== '[]').map((path) => path.split('.').map(Number))
        if (paths.length === 0) break
        const node = paths[random(paths.length)]!
        const target = paths[random(paths.length)]!
        const operation: Operation = [
          { op: 'insert', parent: target.slice(0, -1), index: target.at(-1)!, html: '<hr>' } as const,
          { op: 'remove', node } as const,
          { op: 'move', node, parent: target.slice(0, -1), index: target.at(-1)! } as const,
        ][random(3)]!
        let result
        try {
          result = applyOperations(current, name, [operation])
        } catch (error) {
          if (!(error instanceof OperationError)) throw error
          continue
        }
        const after = nodes(result.project.components[name]!.html)
        const difference = operation.op === 'insert' ? 1 : operation.op === 'move' ? 0 : -[...before.keys()].filter((path) => `${path}.`.startsWith(`${node.join('.')}.`)).length
        // Two texts that become neighbors are read back as one.
        const merged = before.size + difference - after.size
        expect(merged === 0 || merged === 1, `${JSON.stringify(operation)} in ${name}`).toBe(true)
        if (operation.op === 'insert') expect(after.get(target.join('.'))).toBe('<hr>')
        undo.push(result.edits)
        current = result.project
        applied++
      }
      for (const edits of undo.reverse()) current = applyEdits(current, invertEdits(edits))
      expect(current).toEqual(examples)
    }
    expect(applied).toBeGreaterThan(1000)
    expect(validateProject(examples).diagnostics).toEqual([])
  })
})
