import { describe, expect, it } from 'vitest'
import type { Operation, ProjectSource } from './rust.js'
import { applyOperations, compileProject, validateProject } from './rust.js'

const FIXTURES = '{\n  "default": { "props": {} }\n}\n'
const source = (html: string, props: object = {}): ProjectSource['components'][string] =>
  ({ html, css: '', fixtures: JSON.stringify({ default: { props } }) })

const COMPONENTS = {
  'app-layout': source('<template component="app-layout" props="isOpen: boolean"><div><button type="button" on-click="menu()">Menu</button><slot></slot></div></template>', { isOpen: true }),
  users: source(
    `<template view="users" props="isMenuOpen: boolean; text: string">
  <app-layout isOpen="{isMenuOpen}" on-menu="toggleMenu()">
    <input value="{text}" on-input="type($value)">
    <button type="button" on-click="open(text)">Open</button>
  </app-layout>
</template>\n`, { isMenuOpen: false, text: 'a' }),
  'user-detail': source('<template view="user-detail" props="id: string; tab?: number"><main>{id}</main></template>', { id: '1' }),
}
const VIEWS = {
  start: 'users',
  views: {
    users: {
      title: 'Team',
      state: { isMenuOpen: false, text: '' },
      on: { open: { go: 'user-detail', with: { id: '$value' } }, toggleMenu: { toggle: 'isMenuOpen' }, type: { set: 'text', to: '$value' } },
    },
    'user-detail': { path: '/team/{id}', params: ['id', 'tab'] },
  },
}
const project = (views: unknown = VIEWS, components: ProjectSource['components'] = COMPONENTS): ProjectSource =>
  ({ types: '', tokens: '', views: typeof views === 'string' ? views : JSON.stringify(views), components })
const messages = (source: ProjectSource): string[] => validateProject(source).diagnostics.map(({ file, message }) => `${file}: ${message}`)

/** The views of the project, with one of them changed. */
const having = (name: 'users' | 'user-detail', settings: object): unknown => ({ ...VIEWS, views: { ...VIEWS.views, [name]: { ...VIEWS.views[name], ...settings } } })

describe('a view', () => {
  it('is written as a component, with a component as its root', () => {
    expect(messages(project())).toEqual([])
    const compiled = compileProject(project())
    if (!compiled.ok) throw new Error('it does not compile')
    const users = compiled.project.components.get('users')!
    expect(users.isView).toBe(true)
    expect(users.root).toMatchObject({ kind: 'instance', component: 'app-layout' })
    expect(compiled.project.components.get('app-layout')!.isView).toBe(false)
    expect(compiled.project.views).toEqual(VIEWS)
  })

  it.each([
    ['nothing contains it', { 'x-a': source('<template component="x-a"><div><users></users><user-detail id="1"></user-detail></div></template>') }, 'is a view'],
    ['it has no slots', { a: source('<template view="a"><div><slot></slot></div></template>') }, 'has no slots'],
    ['it has the name of its file', { a: source('<template view="b"><p></p></template>') }, 'its file is "a"'],
    ['its name is in lower case', { A: source('<template view="A"><p></p></template>') }, 'kebab-case'],
    ['it is one thing', { 'x-a': source('<template component="x-a" view="x-a"><p></p></template>') }, 'exactly one of'],
    ['a component keeps its hyphen', { a: source('<template component="a"><p></p></template>') }, 'with a hyphen'],
    ['a component cannot be the root of another one', { 'x-a': source('<template component="x-a"><app-layout isOpen></app-layout></template>') }, 'it is an HTML element'],
  ])('%s', (_, components, message) => {
    expect(messages(project('', { ...COMPONENTS, ...components })).join('\n')).toContain(message)
  })
})

describe('a link to a view', () => {
  const withLink = (link: string, props = 'id: string; n?: number; ids: string[]'): ProjectSource => project(VIEWS, {
    ...COMPONENTS,
    'app-menu': source(`<template component="app-menu" props="${props}"><nav>${link}</nav></template>`, props === '' ? {} : { id: 'a b', ids: [] }),
    about: source('<template view="about"><main><app-menu id="a" ids="{ids}"></app-menu></main></template>'.replace('view="about"', 'view="about" props="ids: string[]"'), { ids: [] }),
  })

  it.each([
    ['<a view="users">x</a>', '/'],
    ['<a view="about" class="b">x</a>', '/about'],
    ['<a view="user-detail" with-id="a/é">x</a>', '/team/a%2F%C3%A9'],
    ['<a view="user-detail" with-tab="2" with-id="1">x</a>', '/team/1?tab=2'],
  ])('%s has the address of the view', (link, address) => {
    const compiled = compileProject(withLink(link))
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics))
    const menu = compiled.project.components.get('app-menu')!.root
    const a = menu.kind === 'element' ? menu.children[0] : undefined
    expect(a?.kind === 'element' && a.attributes).toContainEqual({ name: 'href', value: { kind: 'static', value: address } })
  })

  it('is in the map, from the views that have it inside', () => {
    const compiled = compileProject(withLink('<a view="user-detail" with-id="{id}">x</a>'))
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics))
    expect(compiled.project.flow).toEqual(expect.arrayContaining([
      { view: 'users', address: '/', to: [{ view: 'user-detail', event: 'open' }], free: [], isReached: true },
      { view: 'user-detail', address: '/team/{id}', to: [], free: [], isReached: true },
      { view: 'about', address: '/about', to: [{ view: 'user-detail', linkIn: 'app-menu' }], free: [], isReached: false },
    ]))
  })

  it.each([
    ['<a view="none">x</a>', 'There is no view "none"'],
    ['<a view="app-layout">x</a>', 'There is no view "app-layout"'],
    ['<a view="users" href="/x">x</a>', 'has no "href"'],
    ['<a view="user-detail">x</a>', 'needs its param "id"'],
    ['<a view="user-detail" with-id="1" with-x="1">x</a>', '"x" is not a param'],
    ['<a view="user-detail" with-id="1" with-tab="b">x</a>', '"tab" is a value of type number'],
    ['<a view="user-detail" with-id="{ids}">x</a>', '"id" is'],
    ['<a view="user-detail" with-id="1" with-tab="{n}">x</a>', 'may be missing'],
    ['<b view="users">x</b>', 'only for a <template> or an <a>'],
  ])('%s is wrong', (link, message) => expect(messages(withLink(link)).join('\n')).toContain(message))
})

describe('views.json', () => {
  it.each<[string, unknown, string]>([
    ['is JSON', '{', 'cannot be read'],
    ['has nothing else', { ...VIEWS, more: 1 }, 'unknown field'],
    ['has only actions that exist', having('users', { on: { open: { run: 'x' } } }), 'cannot be read'],
    ['starts in a view', { ...VIEWS, start: 'app-layout' }, 'no view with that name'],
    ['is of views', { views: { 'app-layout': {} } }, 'There is no view "app-layout"'],
    ['has params that are props', having('user-detail', { params: ['id', 'other'] }), '"other" is not one of its props'],
    ['has state that is a prop', having('users', { state: { ...VIEWS.views.users.state, other: 1 } }), '"other" is not one of its props'],
    ['begins with a value of the type', having('users', { state: { isMenuOpen: 'no', text: '' } }), 'does not begin with a value of type boolean'],
    ['hears events that exist', having('users', { on: { close: { toggle: 'isMenuOpen' } } }), 'does not emit "close"'],
    ['goes to views', having('users', { on: { open: { go: 'app-layout' } } }), 'there is no view "app-layout"'],
    ['gives what the view needs', having('users', { on: { open: { go: 'user-detail' } } }), 'needs its param "id"'],
    ['gives only params', having('users', { on: { open: { go: 'user-detail', with: { id: '1', x: 1 } } } }), '"x" is not a param'],
    ['gives values of the type', having('users', { on: { open: { go: 'user-detail', with: { id: '$value', tab: '$value' } } } }), '"tab" is number, and $value is string'],
    ['gives an argument that there is', having('users', { on: { toggleMenu: { go: 'user-detail', with: { id: '$value' } } } }), 'has no argument'],
    ['only toggles booleans', having('users', { on: { open: { toggle: 'text' } } }), 'is not a boolean'],
    ['only sets state', having('users', { state: {}, on: { type: { set: 'text', to: '$value' } } }), 'is not state of the view'],
    ['has addresses', having('user-detail', { path: 'team/{id}' }), 'is not an address'],
    ['has params in the address', having('user-detail', { path: '/team' }), 'needs {id}'],
    ['has only params in the address', having('user-detail', { path: '/team/{id}/{x}' }), '"x" is in its address'],
    ['has different addresses', having('users', { path: '/team/{text}', params: ['text'], state: {}, on: {} }), 'have the same address'],
  ])('%s', (_, views, message) => {
    const found = messages(project(views))
    expect(found.join('\n')).toContain(message)
    expect(found.every((problem) => problem.startsWith('views.json: '))).toBe(true)
  })
})

describe('operations of views', () => {
  const apply = (component: string, ops: Operation[], from = project()) => applyOperations(from, component, ops)

  it('create one from nothing, connect it and choose it as the first', () => {
    const { project: result, introduced, edits } = apply('about', [
      { op: 'create', view: true, html: '<main><button type="button" on-click="back()">Back</button></main>' },
      { op: 'setView', settings: { title: 'About', on: { back: { go: 'about' } } } },
      { op: 'setStart' },
    ], project('', {}))
    expect(introduced).toEqual([])
    expect(result.components.about).toEqual({ html: '<template view="about">\n  <main><button type="button" on-click="back()">Back</button></main>\n</template>\n', css: '', fixtures: FIXTURES })
    expect(result.views).toBe('{\n  "start": "about",\n  "views": { "about": { "title": "About", "on": { "back": { "go": "about" } } } }\n}\n')
    expect(edits.map(({ file }) => file)).toContain('views.json')
  })

  it('take away what is null, and the file when nothing is left', () => {
    const { project: result } = apply('about', [
      { op: 'create', view: true, html: '<p>a</p>' }, { op: 'setView', settings: { title: 'x' } }, { op: 'setView', settings: { title: null } },
    ], project('', {}))
    expect(result.views ?? '').toBe('')
  })

  it('leave no connection of an event or a prop that is gone', () => {
    const { project: result, introduced } = apply('users', [{ op: 'remove', node: [0, 1] }])
    expect(introduced).toEqual([])
    expect(JSON.parse(result.views!).views.users.on).toEqual({ toggleMenu: { toggle: 'isMenuOpen' }, type: { set: 'text', to: '$value' } })
  })

  it('are only of views, and components keep their names', () => {
    expect(() => apply('app-layout', [{ op: 'setStart' }])).toThrow('There is no view "app-layout"')
    expect(() => apply('about', [{ op: 'create', html: '<p></p>' }])).toThrow('with a hyphen')
    expect(() => apply('images', [{ op: 'create', view: true, html: '<p></p>' }])).toThrow('not names of views')
  })
})

it('gives the argument of an event to a param that the view needs now, only if it can be it', () => {
  const go = { open: { go: 'user-detail' }, toggleMenu: { go: 'user-detail' } }
  const project = (event: keyof typeof go): ProjectSource =>
    ({ types: '', tokens: '', views: JSON.stringify({ views: { users: { on: { [event]: go[event] } } } }), components: COMPONENTS })
  const needed = [{ op: 'setView', settings: { params: ['id'] } }] as const
  const done = applyOperations(project('open'), 'user-detail', needed)
  expect(JSON.parse(done.project.views!).views.users.on).toEqual({ open: { go: 'user-detail', with: { id: '$value' } } })
  // Without an argument, nothing can be given, and that is said.
  expect(applyOperations(project('toggleMenu'), 'user-detail', needed).introduced.map(({ message }) => message).join()).toContain('id')
})

describe('a page of a web', () => {
  const site = (settings: object, languages = ['es', 'en']): ProjectSource => ({
    ...project(having('user-detail', settings)),
    ...(languages.length > 0 && { content: { languages, files: { es: { 'a.yml': { title: 'Equipo', list: [], only: 'x' } }, en: { 'a.yml': { title: 'Team', list: [] } } } } }),
  })

  it('has its texts and its address in each language', () => {
    const settings = { title: { $content: 'a.yml#title' }, description: 'Who we are', path: { es: '/equipo/{id}', en: '/team/{id}' } }
    expect(messages(site(settings))).toEqual([])
    const compiled = compileProject(site(settings))
    // Where there is no language, the first one.
    expect(compiled.ok && compiled.project.flow.find(({ view }) => view === 'user-detail')?.address).toBe('/equipo/{id}')
  })

  it.each([
    [{ title: { $content: 'a.yml#only' } }, 'its title has no text. There is no "only"'],
    [{ description: { $content: 'a.yml#list' } }, 'its description has no text. "a.yml#list" is not a text'],
    [{ path: { es: '/equipo/{id}' } }, 'it has no address in en'],
    [{ path: { es: '/equipo/{id}', en: '/team/{id}', it: '/squadra/{id}' } }, '"it" is not a language'],
    [{ path: { es: '/{id}', en: '/team/{id}/{other}' } }, 'other'],
    [{ path: { es: '/x/{id}', en: '/' } }, 'needs {id}'],
    [{ title: { $content: 'a.yml#title', other: 1 } }, 'a title or a description is a text'],
  ])('refuses %j', (settings, message) => {
    expect(messages(site(settings)).join('\n')).toContain(message)
  })

  it('has no address for each language without languages', () => {
    expect(messages(site({ path: { es: '/a/{id}' } }, [])).join('\n')).toContain('the project has no languages')
  })
})

describe('removeProp', () => {
  it('takes the values of a prop away, also where the component is used', () => {
    const result = applyOperations(project(having('users', { state: { isMenuOpen: false, text: '' } })), 'app-layout', [
      { op: 'addProp', name: 'title', type: 'string', fixture: 'x' },
      { op: 'removeProp', name: 'title' },
      { op: 'removeProp', name: 'isOpen' },
    ])
    expect(result.introduced).toEqual([])
    expect(result.project.components['app-layout']!.html).toMatch(/^<template component="app-layout"><div>/)
    expect(JSON.parse(result.project.components['app-layout']!.fixtures)).toEqual({ default: { props: {} } })
    expect(result.project.components.users!.html).toContain('<app-layout on-menu="toggleMenu()">')
  })

  it('refuses one that the markup uses, or that is not there', () => {
    expect(applyOperations(project(), 'user-detail', [{ op: 'removeProp', name: 'id' }]).introduced.map(({ message }) => message).join()).toContain('"id"')
    expect(() => applyOperations(project(), 'users', [{ op: 'removeProp', name: 'other' }])).toThrow('has no prop')
  })
})
