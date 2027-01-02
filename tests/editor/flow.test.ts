import { compileProject } from '@onesight/core'
import type { CompiledProject } from '@onesight/core'
import { describe, expect, it } from 'vitest'
import { connect, describeAct, goTo, hierarchyOf, linesOf, missingIn, pathsFor, tellIt, usersOf } from '../../packages/editor/src/apps.js'
import type { Run } from '../../packages/editor/src/flow.js'
import { afterEvent, afterLink, answerTo, arrowsOf, mapOf, nowIn, sharedLinks, shownIn, startRun, valueOf } from '../../packages/editor/src/flow.js'
import { componentItem, componentItems } from '../../packages/editor/src/palette.js'

const state = (name: string, props: string, inside: string, example: object) =>
  ({ html: `<template state="${name}" props="${props}"><main>${inside}</main></template>`, css: '', fixtures: JSON.stringify({ default: { props: example } }) })
const compiledOf = (source: Parameters<typeof compileProject>[0]): CompiledProject => {
  const compiled = compileProject(source)
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics))
  return compiled.project
}
const source = {
  types: 'export interface User { id: string }', tokens: '',
  apps: {
    web: JSON.stringify({
      start: 'users',
      states: {
        users: { keeps: { isOpen: false, text: '' }, on: { menu: { toggle: 'isOpen' }, type: { keep: { text: '$value' } }, open: { go: 'detail', with: { id: '$value' } } } },
        detail: { params: ['id', 'tab'], on: { back: { go: 'users' } } },
      },
    }),
    'pay-box': JSON.stringify({
      needs: { total: 'number' }, keeps: { card: "string = ''", receipt: 'string' }, tells: { paid: 'string' },
      asks: { charge: { with: { card: 'string', total: 'number' }, gives: 'string' } }, start: 'form',
      states: {
        form: { on: { change: { keep: { card: '$value' } }, send: { go: 'sending' } } },
        sending: { ask: 'charge', done: { go: 'thanks', keep: { receipt: '$value' } }, failed: { go: 'form' } },
        thanks: { on: { close: { tell: 'paid', value: '{receipt}' } } },
      },
    }),
  },
  components: {
    'web/users': state('users', 'isOpen: boolean; text: string', '<input on-input="type($value)"><button on-click="menu()">m</button><button on-click="open(text)">o</button><button on-click="save(text)">s</button>', { isOpen: true, text: 'x' }),
    'web/detail': state('detail', 'id: string; tab?: number', '<button on-click="back()">{id}</button>', { id: '1' }),
    'web/lost': state('lost', 'users: boolean', '<a state="users">u</a><pay-box total="3"></pay-box>', { users: true }),
    'pay-box/form': state('form', 'total: number; card: string', '<input value="{card}" on-input="change($value)"><button on-click="send()">{total}</button>', { total: 9, card: '' }),
    'pay-box/sending': state('sending', '', '<p>…</p>', {}),
    'pay-box/thanks': state('thanks', 'receipt: string', '<button on-click="close()">{receipt}</button>', { receipt: 'R-1' }),
    'user-list': {
      html: '<template component="user-list" props="users: User[]; title: string"><ul><template each="user of users" key="user.id"><li on-click="select(user.id)">{title}</li></template></ul></template>',
      css: '', fixtures: '{ "default": { "props": { "users": [{ "id": "7" }], "title": "T" } } }',
    },
  },
}
const project = compiledOf(source)
const examplesOf = (key: string) => JSON.parse(source.components[key as keyof typeof source.components].fixtures)

it('puts each state after the ones that take to it, and draws an arrow for each way', () => {
  const { cards } = mapOf(project, 'web')
  expect(cards.map(({ view, isStart, isReached }) => [view, isStart, isReached])).toEqual([['users', true, true], ['detail', false, true], ['lost', false, false]])
  expect(new Set(cards.map(({ x }) => x)).size).toBe(3)
  expect(cards[0]!.rows.map(({ label, does }) => `${label}: ${does}`)).toEqual(['open: → detail', 'save: your code', '2 changes in the state: '])
  const open = mapOf(project, 'web', ['users']).cards[0]!
  expect(open.rows.slice(3).map(({ label, does }) => `${label}: ${does}`).sort()).toEqual(['menu: changes isOpen', 'type: keeps text'])
  expect(open.height).toBeGreaterThan(cards[0]!.height)
  expect(cards[2]!.rows.filter(({ app }) => app).map(({ app }) => app)).toEqual(['pay-box'])
  expect(arrowsOf(cards).map(({ from, to, isBack }) => [from, to, isBack])).toEqual([['users', 'detail', false], ['detail', 'users', true], ['lost', 'users', true]])
  // The two ends of what is asked for are ways too.
  expect(arrowsOf(mapOf(project, 'pay-box').cards).map(({ key }) => key)).toEqual(['form sending', 'sending thanks', 'sending form'])
})

it('tells once what almost every state links to, and leaves in each one only its own links', () => {
  const part = (name: string, to: string[]) => ({ html: `<template component="${name}"><nav>${to.map((item) => `<a state="${item}">x</a>`).join('')}</nav></template>`, css: '', fixtures: '{ "default": { "props": {} } }' })
  const page = (name: string, inside: string) => state(name, '', `<site-header></site-header><site-footer></site-footer>${inside}`, {})
  const site = compiledOf({
    types: '', tokens: '', apps: { web: JSON.stringify({ start: 'home', states: { missing: { path: '/404' } } }) },
    components: {
      'site-header': part('site-header', ['home', 'shop']), 'site-footer': part('site-footer', ['legal', 'privacy']), 'home-hero': part('home-hero', ['shop', 'shop']),
      'web/home': page('home', '<home-hero></home-hero><a state="shop">s</a>'), 'web/shop': page('shop', '<a state="item">i</a><a state="shop">s</a>'), 'web/item': page('item', '<a state="shop">s</a>'),
      'web/legal': page('legal', ''), 'web/privacy': page('privacy', ''), 'web/missing': page('missing', ''),
    },
  })
  expect(sharedLinks(site.apps!.web!.flow, 'web')).toEqual([{ component: 'site-header', to: ['home', 'shop'], count: 6 }, { component: 'site-footer', to: ['legal', 'privacy'], count: 6 }])
  const { cards, shared } = mapOf(site, 'web')
  expect(cards.map(({ view, rows }) => [view, ...rows.map(({ label, to }) => `${label} ${to}`)])).toEqual([
    ['home', 'link, home-hero shop'], ['shop', 'link item'], ['item', 'link shop'], ['legal'], ['missing'], ['privacy'],
  ])
  // Only the footer takes to these, and nobody links to the last one.
  expect(new Set(cards.slice(3).map(({ x }) => x)).size).toBe(1)
  expect(cards.every(({ isReached }) => isReached)).toBe(true)
  expect(shared!.y).toBeGreaterThan(cards[0]!.y + cards[0]!.height)
  expect(arrowsOf(cards).filter(({ isBack }) => !isBack).map(({ key }) => key)).toEqual(['home shop', 'shop item'])
})

it('puts an app under each state that has it, and apart the ones that are nowhere', () => {
  const told = (names: string[], published?: string) => {
    const { trees, apart } = hierarchyOf(project, names, published)
    const lines = (nodes: typeof trees) => linesOf(nodes).map(({ node, depth }) => `${depth} ${node.app}${node.state === undefined ? '' : ` in ${node.state}`}`)
    return [lines(trees), lines(apart)]
  }
  expect(told(['pay-box', 'web'], 'web')).toEqual([['0 web', '1 pay-box in lost'], []])
  expect(told(['pay-box', 'web', 'other-box'], 'web')[1]).toEqual(['0 other-box'])
  expect(usersOf(project, 'user-list')).toEqual([])
})

describe('trying the app', () => {
  it('changes the state, goes and comes back, and tells what is for the code', () => {
    let run: Run = startRun(project, 'web')!
    const shown = () => shownIn(run, { isOpen: true, text: 'x', id: 'example', other: 1 })
    const act = (event: string, value?: unknown): string => {
      const next = afterEvent(project, run, event, value, shown())
      run = next.run
      return next.note
    }
    expect(shown()).toMatchObject({ isOpen: false, text: '', other: 1 })
    act('menu')
    act('type', 'hi')
    expect(shown()).toMatchObject({ isOpen: true, text: 'hi' })
    expect(act('save', 'hi')).toBe('save("hi") is for your code.')
    act('open', '9')
    expect(run.visits.at(-1)).toEqual({ view: 'detail', params: { id: '9' }, state: {} })
    expect(shown().id).toBe('9')
    // Going back finds the state as it was.
    expect(shownIn({ ...run, visits: run.visits.slice(0, -1) }, {})).toEqual({ isOpen: true, text: 'hi' })
    expect(afterLink(project, run, 'users', {}).run.visits).toHaveLength(3)
  })

  it('takes what the app keeps from a state to another, asks and tells', () => {
    let run: Run = startRun(project, 'pay-box')!
    const act = (way: string, value?: unknown) => {
      const next = afterEvent(project, run, way, value, shownIn(run, {}, { total: 5 }))
      run = next.run
      return next
    }
    act('change', '4242')
    act('send')
    expect(shownIn(run, {}, { total: 5 })).toEqual({ total: 5, card: '4242' })
    act('ask:failed')
    expect(nowIn(run)).toBe('pay-box/form')
    act('send')
    // What the state where it goes shows is an example of what it gives.
    expect(answerTo(project, nowIn(run), examplesOf)).toBe('R-1')
    act('ask:done', 'R-7')
    expect(nowIn(run)).toBe('pay-box/thanks')
    expect(act('close').told).toEqual({ event: 'paid', value: 'R-7' })
  })
})

it('connects an event, with its argument for the param that it can be', () => {
  const string = { type: { kind: 'string' }, optional: false } as const
  const go = goTo(project, 'web/users', 'detail', string)
  expect(go).toEqual({ go: 'detail', with: { id: '$value' } })
  expect(missingIn(project, 'web/users', go)).toEqual([])
  expect(missingIn(project, 'web/users', goTo(project, 'web/users', 'detail', undefined)).map(({ name }) => name)).toEqual(['id'])
  expect(connect(project, 'web/detail', 'back', undefined)).toEqual({ op: 'setState', settings: { on: {} } })
  expect(connect(project, 'web/lost', 'menu', { toggle: 'users' })).toEqual({ op: 'setState', settings: { on: { menu: { toggle: 'users' } }, keeps: { users: false } } })
  expect(connect(project, 'pay-box/sending', 'ask:failed', { go: 'thanks' })).toEqual({ op: 'setState', settings: { failed: { go: 'thanks' } } })
  expect(valueOf({ kind: 'number' }, 'x')).toBeUndefined()
  expect(valueOf({ kind: 'number' }, '2')).toBe(2)
})

it('offers what the state has for what is told, and says it', () => {
  const text = { name: 'paid', type: { kind: 'string' }, optional: false } as const
  expect(pathsFor(project, 'pay-box/thanks', text)).toContain('{receipt}')
  expect(missingIn(project, 'pay-box/thanks', tellIt(project, 'pay-box/thanks', 'paid', undefined)).length).toBe(1)
  expect(describeAct({ tell: 'paid', value: '{receipt}' })).toContain('paid')
  expect(describeAct(undefined)).toBe('your code')
})

it('brings the data of a component to the state where it goes, with names that are free', () => {
  const list = componentItem(source, project, 'web/lost', 'user-list')
  expect(list.html).toBe('<user-list users="{userListUsers}" title="T" on-select="select($value)"></user-list>')
  expect(list.before).toEqual([{ op: 'addProp', name: 'userListUsers', type: 'User[]', fixture: [{ id: '7' }] }])
  // A component asks for its data, as before, and has no apps inside.
  const inComponent = componentItems(source, project, 'x-none')
  expect(inComponent.find(({ tag }) => tag === 'user-list')!.problem).toContain('It needs data')
  expect(inComponent.map(({ tag }) => tag)).not.toContain('pay-box')
  expect(componentItems(source, project, 'web/users').map(({ tag }) => tag)).toContain('pay-box')
  expect(componentItems(source, project, 'user-list').map(({ tag }) => tag)).toEqual([])
})
