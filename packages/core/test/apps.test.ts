import { describe, expect, it } from 'vitest'
import type { App, Operation, ProjectSource } from './rust.js'
import { applyOperations, compileProject, exportTo, published, removeInApp, renameInApp, turnToApps, usersInApps, validateProject } from './rust.js'

const source = (html: string, props: object = {}): ProjectSource['components'][string] => ({ html, css: '', fixtures: JSON.stringify({ default: { props } }) })
const state = (name: string, props: string, inside: string, values: object = {}): ProjectSource['components'][string] =>
  source(`<template state="${name}"${props && ` props="${props}"`}><main>${inside}</main></template>\n`, values)

const TYPES = 'export interface Card {\n  number: string\n}\n\nexport interface Receipt {\n  id: string\n}\n'
const CARD = { number: '1' }
const CHECKOUT = {
  needs: { total: 'number' },
  keeps: { card: 'Card', receipt: 'Receipt' },
  asks: { pay: { with: { card: 'Card', total: 'number' }, gives: 'Receipt' } },
  tells: { finished: 'Receipt', cancelled: null },
  start: 'cart',
  states: {
    cart: { on: { next: { go: 'card' }, leave: { tell: 'cancelled' } } },
    card: { on: { next: { go: 'paying', keep: { card: '$value' } } } },
    paying: { ask: 'pay', done: { go: 'thanks', keep: { receipt: '$value' } }, failed: { go: 'failed' } },
    failed: { on: { again: { go: 'card' } } },
    thanks: { on: { close: { tell: 'finished', value: '{receipt}' } } },
  },
} satisfies App
const STATES = {
  'check-out/cart': state('cart', 'total: number', '<button on-click="next()">{total}</button><button on-click="leave()">No</button>', { total: 1 }),
  'check-out/card': state('card', 'typed: Card', '<button on-click="next(typed)">Pay</button>', { typed: CARD }),
  'check-out/paying': state('paying', '', '<p>…</p>'),
  'check-out/failed': state('failed', '', '<button on-click="again()">Again</button>'),
  'check-out/thanks': state('thanks', 'receipt: Receipt', '<p>{receipt.id}</p><button on-click="close()">Close</button>', { receipt: { id: 'a' } }),
}
const project = (app: object = CHECKOUT, components: ProjectSource['components'] = STATES, apps: Record<string, object> = {}): ProjectSource => ({
  types: TYPES, tokens: '', components, apps: Object.fromEntries(Object.entries({ 'check-out': app, ...apps }).map(([name, app]) => [name, JSON.stringify(app)])),
})
const having = (name: keyof typeof CHECKOUT.states, settings: object): object => ({ ...CHECKOUT, states: { ...CHECKOUT.states, [name]: settings } })
const messages = (source: ProjectSource): string[] => validateProject(source).diagnostics.map(({ file, message }) => `${file}: ${message}`)
const apply = (source: ProjectSource, name: string, ...operations: Operation[]): ProjectSource => {
  const { project, introduced } = applyOperations(source, name, operations)
  expect(introduced).toEqual([])
  return project
}
const read = (project: ProjectSource, app = 'check-out'): App => JSON.parse(project.apps![app]!) as App

describe('an app', () => {
  it('has states, and says what it does', () => {
    expect(messages(project())).toEqual([])
    const compiled = compileProject(project())
    if (!compiled.ok) throw new Error('it does not compile')
    const { does, flow } = compiled.project.apps!['check-out']!
    expect(does).toEqual(CHECKOUT)
    expect(flow.map(({ view, to, isReached }) => [view, to.map(({ view, event }) => `${event} ${view}`), isReached])).toEqual([
      ['cart', ['next card'], true], ['card', ['next paying'], true], ['paying', ['done thanks', 'failed failed'], true], ['failed', ['again card'], true], ['thanks', [], true],
    ])
    expect(compiled.project.components.get('check-out/cart')).toMatchObject({ isView: true })
  })

  it.each<[string, object, string]>([
    ['an unknown start', { ...CHECKOUT, start: 'none' }, 'there is no state with that name'],
    ['no start', { ...CHECKOUT, start: undefined }, 'needs to say which one is the first'],
    ['a type that is not there', { ...CHECKOUT, needs: { total: 'Money' } }, 'which types.ts does not declare'],
    ['a name that is two things', { ...CHECKOUT, needs: { total: 'number', card: 'Card' } }, 'needs and also something that it keeps'],
    ['something else in the file', { ...CHECKOUT, views: {} }, 'unknown field'],
    ['a state that is not there', having('failed', { on: { again: { go: 'none' } } }), 'there is no state "none" to go to'],
    ['an event that is not there', having('failed', { on: { none: { go: 'card' } } }), 'does not emit "none"'],
    ['two things at once', having('failed', { on: { again: { go: 'card', tell: 'cancelled' } } }), 'and not both'],
    ['nothing at all', having('failed', { on: { again: {} } }), 'nothing happens'],
    ['something that nobody keeps', having('failed', { on: { again: { keep: { other: 1 } } } }), 'neither the state nor the app keeps "other"'],
    ['a value of another type', having('failed', { on: { again: { go: 'card', keep: { card: 'text' } } } }), 'takes a value of type Card'],
    ['$value without a value', having('failed', { on: { again: { go: 'card', keep: { card: '$value' } } } }), 'there is no $value'],
    ['something that is not told', having('failed', { on: { again: { tell: 'none' } } }), 'the app does not tell "none"'],
    ['what it tells, without its value', having('thanks', { on: { close: { tell: 'finished' } } }), 'needs its "value"'],
    ['what it tells, with another value', having('thanks', { on: { close: { tell: 'finished', value: '{total}' } } }), 'is Receipt, and {total} is number'],
    ['asking without its two ways out', having('paying', { ask: 'pay', done: { go: 'thanks', keep: { receipt: '$value' } } }), 'what happens with "failed"'],
    ['ways out without asking', having('paying', { done: { go: 'cart' } }), 'it has no "ask"'],
    ['asking for something that is not there', having('paying', { ask: 'none', done: { go: 'cart' }, failed: { go: 'cart' } }), 'does not ask for "none"'],
  ])('cannot have %s', (_, app, message) => {
    expect(messages(project(app)).join('\n')).toContain(message)
  })

  it('has in each state what it needs, however somebody gets there', () => {
    expect(messages(project(having('cart', { on: { next: { go: 'paying' } } })))).toEqual([
      'check-out/check-out.app.json: "paying": "pay" needs "card", which may be missing here.',
    ])
    expect(messages(project(having('failed', { on: { again: { go: 'thanks' } } }))).join('\n')).toContain('its prop "receipt" is required, and the app may not have it yet')
    // With an address, somebody can start there.
    expect(messages(project(having('thanks', { ...CHECKOUT.states.thanks, path: '/thanks' }))).join('\n')).toContain('its prop "receipt" is required')
    // With a value to start with, it is always there.
    const app = { start: 'a', keeps: { count: 'number = 1' } }
    expect(messages(project(app, { 'check-out/a': state('a', 'count: number', '{count}', { count: 1 }) }))).toEqual([])
  })

  it('is used as a component, by another app', () => {
    const shop = { start: 'home', states: { home: { on: { done: { go: 'bye' } } } } }
    const home = state('home', '', '<check-out total="2" on-finished="done()"></check-out>')
    const components = { ...STATES, 'shop/home': home, 'shop/bye': state('bye', '', '<p>Bye</p>') }
    const both = project(CHECKOUT, components, { shop })
    expect(messages(both)).toEqual([])
    const compiled = compileProject(both)
    if (!compiled.ok) throw new Error('it does not compile')
    expect(compiled.project.places).toEqual([{ app: 'check-out', in: 'shop', state: 'home' }])
    expect(compiled.project.components.get('check-out')).toMatchObject({ isApp: true, root: { kind: 'instance', component: 'check-out/cart', props: [{ name: 'total' }] } })
    expect(usersInApps(both, 'check-out')).toEqual(['shop/home'])
    const wrong = (html: string, name = 'shop/home'): string => messages(project(CHECKOUT, { ...components, [name]: source(html) }, { shop })).join('\n')
    expect(wrong('<template state="home"><check-out on-none="done()"></check-out></template>')).toMatch(/none[^]*total/)
    expect(wrong('<template component="x-dialog"><div><check-out total="1"></check-out></div></template>', 'x-dialog')).toContain('a component has none inside')
    expect(wrong('<template state="failed"><check-out total="1"></check-out></template>', 'check-out/failed')).toContain('containing itself')
    // A component with a slot takes it.
    const slot = { ...components, 'x-dialog': source('<template component="x-dialog"><div><slot></slot></div></template>'),
      'shop/home': state('home', '', '<x-dialog><check-out total="2" on-finished="done()"></check-out></x-dialog>') }
    expect(messages(project(CHECKOUT, slot, { shop }))).toEqual([])
  })

  it('has links to its own states, also in its components', () => {
    const link = source('<template component="x-menu"><nav><a state="user" with-id="1">One</a></nav></template>')
    const user = state('user', 'id: string', '{id}', { id: '1' })
    const web = { start: 'home', states: { user: { path: '/user/{id}', params: ['id'] } } }
    const components = { 'x-menu': link, 'check-out/home': state('home', '', '<x-menu></x-menu>'), 'check-out/user': user }
    expect(messages(project(web, components))).toEqual([])
    const compiled = compileProject(project(web, components))
    if (!compiled.ok) throw new Error('it does not compile')
    expect(JSON.stringify(compiled.project.components.get('x-menu')!.root)).toContain('/user/1')
    expect(compiled.project.apps!['check-out']!.flow[0]).toMatchObject({ view: 'home', to: [{ view: 'user', linkIn: 'x-menu' }] })
    const other = project(web, { ...components, 'other/start': state('start', '', '<x-menu></x-menu>') }, { other: {} })
    expect(messages(other).join('\n')).toContain('x-menu/x-menu.html: There is no state "user"')
    const old = { ...components, 'x-menu': source('<template component="x-menu"><nav><a view="home">One</a></nav></template>') }
    expect(messages(project(web, old)).join('\n')).toContain('A link here has "state", and not "view"')
  })

  it('is not together with views', () => {
    expect(messages({ ...project(), views: '{}' }).join('\n')).toContain('has views or apps, and not both')
    const view = source('<template view="home"><p></p></template>')
    expect(messages(project(CHECKOUT, { ...STATES, home: view })).join('\n')).toContain('it is a state of an app')
  })
})

describe('the operations of an app', () => {
  it('make one from nothing', () => {
    const empty: ProjectSource = { types: TYPES, tokens: '', components: {} }
    let made = apply(empty, 'check-out', { op: 'createApp' }, { op: 'setApp', settings: { needs: { total: 'number = 1' } } })
    made = apply(made, 'check-out/cart', { op: 'create', html: '<main><button on-click="next()">Next</button></main>' })
    made = apply(made, 'check-out/thanks', { op: 'create', html: '<p>Thanks</p>' })
    made = apply(made, 'check-out/cart', { op: 'setState', settings: { on: { next: { go: 'thanks' } } } })
    expect(read(made)).toEqual({ needs: { total: 'number = 1' }, start: 'cart', states: { cart: { on: { next: { go: 'thanks' } } } } })
    expect(made.components['check-out/cart']!.html).toContain('<template state="cart">')
    made = apply(made, 'check-out/thanks', { op: 'setStart' })
    expect(read(made).start).toBe('thanks')
    made = apply(made, 'check-out', { op: 'setApp', settings: { needs: null } })
    expect(read(made).needs).toBeUndefined()
  })

  it('take away what a state no longer has', () => {
    const made = apply(project(), 'check-out/failed', { op: 'setAttr', node: [0, 0], name: 'on-click', value: null })
    expect(read(made).states!.failed).toBeUndefined()
  })

  it.each<[string, ProjectSource, string, Operation, string]>([
    ['the states, all at once', project(), 'check-out', { op: 'setApp', settings: { states: {} } } as unknown as Operation, 'one by one'],
    ['a state of no app', project(), 'none/cart', { op: 'create', html: '<p></p>' }, 'There is no app "none"'],
    ['what was for views', project(), 'check-out/cart', { op: 'setView', settings: {} }, 'setState'],
    ['a view', project(), 'home', { op: 'create', view: true, html: '<p></p>' }, 'checkout/cart'],
    ['an app that is there', project(), 'check-out', { op: 'createApp' }, 'already exists'],
    ['an app, with views', { types: '', tokens: '', views: '{}', components: {} }, 'check-out', { op: 'createApp' }, '--to-apps'],
  ])('do not change %s', (_, project, name, operation, message) => {
    expect(() => applyOperations(project, name, [operation])).toThrow(message)
  })

  it('give another name to a state or to an app, and take them away', () => {
    const linked = project(CHECKOUT, { ...STATES, 'check-out/failed': state('failed', '', '<a state="card">Card</a><button on-click="again()">Again</button>') })
    const renamed = renameInApp(linked, 'check-out/card', 'the-card')
    expect(messages(renamed)).toEqual([])
    expect(renamed.components['check-out/the-card']!.html).toContain('<template state="the-card"')
    expect(renamed.components['check-out/failed']!.html).toContain('<a state="the-card">Card</a>')
    expect(read(renamed).states!.cart!.on!.next).toEqual({ go: 'the-card' })
    expect(usersInApps(linked, 'check-out/card')).toEqual(['check-out/cart', 'check-out/failed'])

    const other = renameInApp(project(CHECKOUT, { ...STATES, 'shop/home': state('home', '', '<check-out total="1"></check-out>') }, { shop: {} }), 'check-out', 'pay-now')
    expect(messages(other)).toEqual([])
    expect(other.components['shop/home']!.html).toContain('<pay-now total="1"></pay-now>')
    expect(Object.keys(other.apps!)).toEqual(['pay-now', 'shop'])

    expect(Object.keys(removeInApp(project(), 'check-out').components)).toEqual([])
    expect(read(removeInApp(project(), 'check-out/cart')).start).toBeUndefined()
  })
})

describe('a design with views', () => {
  const menu = source('<template component="x-menu" props="isOpen: boolean"><nav data-open="{isOpen}"><button on-click="press()">Menu</button><a view="user" with-id="1">One</a></nav></template>', { isOpen: true })
  const web: ProjectSource = {
    types: 'export interface User {\n  name: string\n}\n', tokens: ':root { --ink: #000; }\n',
    views: JSON.stringify({ start: 'home', views: {
      home: { title: 'Home', state: { isOpen: false, text: '' }, on: { press: { toggle: 'isOpen' }, open: { go: 'user', with: { id: '$value' } }, type: { set: 'text', to: '$value' } } },
      user: { path: '/user/{id}', params: ['id'] },
    } }),
    components: {
      'x-menu': menu,
      home: source(`<template
  view="home" props="isOpen: boolean; text: string">
  <main><x-menu isOpen="{isOpen}" on-press="press()"></x-menu><input value="{text}" on-input="type($value)"><button on-click="open(text)">Open</button></main>
</template>\n`, { isOpen: false, text: '' }),
      user: source('<template view="user" props="id: string; user: User"><p>{id}{user.name}</p></template>', { id: '1', user: { name: 'A' } }),
    },
  }

  it('becomes an app, which is published as it was', () => {
    const { project: turned, renamed } = turnToApps([['web', web]])
    expect(renamed).toEqual([])
    expect(messages(turned)).toEqual([])
    expect(Object.keys(turned.components).sort()).toEqual(['web/home', 'web/user', 'x-menu'])
    expect(turned.components['web/home']!.html).toBe(web.components.home!.html.replace('view=', 'state='))
    expect(read(turned, 'web').states!.home).toEqual({
      title: 'Home', keeps: { isOpen: false, text: '' },
      on: { press: { toggle: 'isOpen' }, open: { go: 'user', with: { id: '$value' } }, type: { keep: { text: '$value' } } },
    })
    const back = published(turned, 'web')
    expect(back.components).toEqual(web.components)
    for (const target of ['vue', 'react', 'svelte', 'astro', 'jq79'] as const) expect(exportTo(target, back)).toEqual(exportTo(target, web))
  })

  it('can be together with another one, and what is not the same has two names', () => {
    const other: ProjectSource = {
      ...web, types: 'export interface User {\n  id: number\n}\n',
      components: {
        ...web.components,
        'x-same': source('<template component="x-same"><p></p></template>'),
        user: source('<template view="user" props="id: string; user: User"><p>{id}{user.id}</p></template>', { id: '1', user: { id: 1 } }),
      },
    }
    const { project: joined, renamed } = turnToApps([['web', web], ['shop', other]])
    expect(messages(joined)).toEqual([])
    expect(renamed).toEqual([['shop', 'User', 'UserOfShop']])
    expect(Object.keys(joined.components)).toEqual(['shop/home', 'shop/user', 'web/home', 'web/user', 'x-menu', 'x-same'])
    expect(joined.types).toBe(`${web.types}\nexport interface UserOfShop {\n  id: number\n}\n`)
    expect(joined.components['shop/user']!.html).toContain('user: UserOfShop')

    const changed = { ...web, components: { ...web.components, 'x-menu': { ...menu, css: 'nav { color: red; }\n' } } }
    const two = turnToApps([['web', web], ['shop', changed]])
    expect(two.renamed).toEqual([['shop', 'x-menu', 'x-menu-shop']])
    expect(two.project.components['shop/home']!.html).toContain('<x-menu-shop isOpen="{isOpen}"')
    expect(published(two.project, 'web').components).toEqual(web.components)
    expect(() => turnToApps([['web', web], ['shop', { ...web, tokens: '' }]])).toThrow('other design values')
  })

  it('does not change if it would not be the same', () => {
    expect(() => turnToApps([['x-menu', web]])).toThrow('already the name')
    expect(() => turnToApps([['web', { ...web, types: '' }]])).toThrow('has errors')
    expect(() => turnToApps([['web', turnToApps([['web', web]]).project]])).toThrow('apps already')
    const literal = { ...web, views: JSON.stringify({ start: 'home', views: { home: { state: { text: '' }, on: { type: { set: 'text', to: '{a}' } } }, user: { params: ['id'] } } }) }
    expect(() => turnToApps([['web', literal]])).toThrow('between braces')
  })
})

describe('what is published', () => {
  it('cannot have yet what only an app does', () => {
    expect(() => published(project(), 'check-out')).toThrow('cannot be exported yet')
    const shop = project({ start: 'cart', needs: {}, states: {} }, { 'check-out/cart': state('cart', '', ''), 'shop/home': state('home', '', '<check-out></check-out>') }, { shop: {} })
    expect(() => published(shop, 'shop')).toThrow('has the app "check-out" inside')
    expect(Object.keys(published(shop, 'check-out').components)).toEqual(['cart'])
  })
})
