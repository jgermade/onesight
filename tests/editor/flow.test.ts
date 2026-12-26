import { compileProject } from '@onesight/core'
import type { CompiledProject } from '@onesight/core'
import { describe, expect, it } from 'vitest'
import { afterEvent, afterLink, arrowsOf, connect, goTo, mapOf, missingIn, propsOf, startVisit, valueOf } from '../../packages/editor/src/flow.js'
import { componentItems } from '../../packages/editor/src/palette.js'

const view = (name: string, props: string, inside: string, example: object) =>
  ({ html: `<template view="${name}" props="${props}"><main>${inside}</main></template>`, css: '', fixtures: JSON.stringify({ default: { props: example } }) })
const source = {
  types: 'export interface User { id: string }', tokens: '',
  views: JSON.stringify({
    start: 'users',
    views: {
      users: { state: { isOpen: false, text: '' }, on: { menu: { toggle: 'isOpen' }, type: { set: 'text', to: '$value' }, open: { go: 'detail', with: { id: '$value' } } } },
      detail: { params: ['id', 'tab'], on: { back: { go: 'users' } } },
    },
  }),
  components: {
    users: view('users', 'isOpen: boolean; text: string', '<input on-input="type($value)"><button on-click="menu()">m</button><button on-click="open(text)">o</button><button on-click="save(text)">s</button>', { isOpen: true, text: 'x' }),
    detail: view('detail', 'id: string; tab?: number', '<button on-click="back()">{id}</button>', { id: '1' }),
    lost: view('lost', 'users: boolean', '<a view="users">u</a>', { users: true }),
    'user-list': {
      html: '<template component="user-list" props="users: User[]; title: string"><ul><template each="user of users" key="user.id"><li on-click="select(user.id)">{title}</li></template></ul></template>',
      css: '', fixtures: '{ "default": { "props": { "users": [{ "id": "7" }], "title": "T" } } }',
    },
  },
}
const compiled = compileProject(source)
if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics))
const project: CompiledProject = compiled.project

it('puts each view after the ones that take to it, and draws an arrow for each way', () => {
  const { cards } = mapOf(project)
  expect(cards.map(({ view, isStart, isReached }) => [view, isStart, isReached])).toEqual([['users', true, true], ['detail', false, true], ['lost', false, false]])
  expect(new Set(cards.map(({ x }) => x)).size).toBe(3)
  expect(cards[0]!.rows.map(({ label, does }) => `${label}: ${does}`).sort()).toEqual(['menu: changes isOpen', 'open: → detail', 'save: your code', 'type: sets text'])
  expect(arrowsOf(cards).map(({ from, to }) => `${from} ${to}`)).toEqual(['users detail', 'detail users', 'lost users'])
})

describe('trying the app', () => {
  it('changes the state, goes and comes back, and tells what is for the code', () => {
    let visits = startVisit(project, 'users') as readonly ReturnType<typeof startVisit>[number][]
    const act = (event: string, value?: unknown): string => {
      const next = afterEvent(project, visits, event, value)
      visits = next.visits
      return next.note
    }
    const shown = () => propsOf(visits.at(-1)!, { props: { isOpen: true, text: 'x', id: 'example', other: 1 } })
    expect(shown()).toMatchObject({ isOpen: false, text: '', other: 1 })
    act('menu')
    act('type', 'hi')
    expect(shown()).toMatchObject({ isOpen: true, text: 'hi' })
    expect(act('save', 'hi')).toBe('save("hi") is for your code.')
    act('open', '9')
    expect(visits.at(-1)).toEqual({ view: 'detail', params: { id: '9' }, state: {} })
    expect(shown().id).toBe('9')
    // Going back finds the view as it was.
    expect(propsOf(visits.at(-2)!, { props: {} })).toEqual({ isOpen: true, text: 'hi' })
    expect(afterLink(project, visits, 'users', {}).visits).toHaveLength(3)
  })
})

it('connects an event, with its argument for the param that it can be', () => {
  const string = { type: { kind: 'string' }, optional: false } as const
  expect(goTo(project, 'detail', string)).toEqual({ go: 'detail', with: { id: '$value' } })
  expect(missingIn(project, goTo(project, 'detail', string))).toEqual([])
  expect(missingIn(project, goTo(project, 'detail', undefined)).map(({ name }) => name)).toEqual(['id'])
  expect(connect(project, 'detail', 'back', undefined)).toEqual({ op: 'setView', settings: { on: {} } })
  expect(connect(project, 'detail', 'back', { toggle: 'isOpen' })).toEqual({ op: 'setView', settings: { on: { back: { toggle: 'isOpen' } }, state: { isOpen: false } } })
  expect(valueOf({ kind: 'number' }, 'x')).toBeUndefined()
  expect(valueOf({ kind: 'number' }, '2')).toBe(2)
})

it('brings the data of a component to the view where it goes, with names that are free', () => {
  const list = componentItems(source, project, 'lost').find(({ tag }) => tag === 'user-list')!
  expect(list.html).toBe('<user-list users="{userListUsers}" title="Title" on-select="select($value)"></user-list>')
  expect(list.before).toEqual([{ op: 'addProp', name: 'userListUsers', type: 'User[]', fixture: [{ id: '7' }] }])
  // A component asks for its data, as before.
  expect(componentItems(source, project, 'x-none').find(({ tag }) => tag === 'user-list')!.problem).toContain('It needs data')
  expect(componentItems(source, project, 'user-list').map(({ tag }) => tag)).toEqual([])
})
