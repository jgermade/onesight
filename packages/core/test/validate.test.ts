import { describe, expect, it } from 'vitest'
import { validateProject } from './rust.js'
import { loadExamples } from './examples.js'

const TYPES = `
export interface User { id: string; name: string; nick?: string; tags: string[]; admin: boolean; boss?: User }
`
const PROPS = 'user: User; users: User[]; on: boolean; n: number; opt?: string'
const FIXTURE = {
  default: { props: { user: { id: '1', name: 'A', tags: [], admin: true }, users: [], on: true, n: 1 } },
}
const CHILD = `<template component="x-child" props="label: string; size: 's' | 'm' = 's'; count?: number; open: boolean = false">
  <button type="button" on-click="pick(label)" on-blur="leave()">
    <slot></slot><slot name="icon"></slot>
  </button>
</template>`

const wrap = (body: string, props = PROPS): string =>
  `<template component="x-test" props="${props}"><div>${body}</div></template>`

function codes(html: string, fixtures: unknown = FIXTURE): string[] {
  const { diagnostics } = validateProject({
    types: TYPES,
    tokens: '',
    components: {
      'x-test': { html, css: '', fixtures: JSON.stringify(fixtures) },
      'x-child': { html: CHILD, css: '', fixtures: '{"default":{"props":{"label":"a"}}}' },
    },
  })
  return diagnostics.map((diagnostic) => diagnostic.code)
}

describe('examples', () => {
  const analysis = validateProject(loadExamples())

  it('are valid', () => expect(analysis.diagnostics).toEqual([]))

  it('expose their signatures', () => {
    const table = analysis.signatures.get('invoice-table')!
    expect([...table.slots]).toEqual(['caption', 'empty', 'footer'])
    expect(table.events.get('remove')).toEqual({ type: { kind: 'string' }, optional: false })
  })
})

describe('valid components', () => {
  it.each([
    '{user.name} {n} {user.tags.length} {opt} {user.boss.name}',
    '<a href="{opt}" title="{user.name}" data-on="{on}" aria-expanded="{!on}" hidden="{on}">x</a>',
    '<input disabled><input disabled="disabled">',
    '<template each="u of users" key="u.id"><template each="t of u.tags" key="t">{t}</template></template>',
    '<input type="checkbox" on-change="toggle($checked)"><select on-change="choose($value)"></select>',
    '<x-child label="a"></x-child>',
    '<x-child label="{user.name}" size="m" count="{n}" open on-pick="picked($value)" on-leave="left()">Text</x-child>',
    '<x-child label="a" count="3" open="true"><template slot="icon">{user.name}</template></x-child>',
    '<x-child label="a"><slot name="inner"></slot></x-child>',
    '<template if="opt"><x-child label="{opt}"></x-child><p><x-child label="{opt}"></x-child></p></template>',
    '<template if="user.boss"><x-child label="{user.boss.name}"></x-child></template>',
    '<template if="user.boss.nick"><x-child label="{user.boss.name}"><i>x</i></x-child></template>',
    '<!-- note --><slot>{user.name}</slot>',
  ])('%s', (body) => expect(codes(wrap(body))).toEqual([]))
})

describe('invalid components', () => {
  it.each([
    ['unknown-path', '{user.nmae}'],
    ['unknown-path', '{missing}'],
    ['unknown-path', '<template if="n.length">x</template>'],
    ['unknown-path', '<b on-click="go(nope)">x</b>'],
    ['invalid-text', '{on}'],
    ['invalid-text', '{!on}'],
    ['invalid-text', '{user}'],
    ['invalid-attribute', '<b title="{on}">x</b>'],
    ['invalid-attribute', '<input disabled="{n}">'],
    ['invalid-attribute', '<input disabled="false">'],
    ['invalid-attribute', '<b data-user="{user}">x</b>'],
    ['invalid-attribute', '<template if="n === 1">x</template>'],
    ['invalid-attribute', '<template each="users" key="id">x</template>'],
    ['invalid-attribute', '<template each="u of users" key="user.id">x</template>'],
    ['unexpected-expression', '<template if="{on}">x</template>'],
    ['unexpected-attribute', '<li if="on">x</li>'],
    ['unexpected-attribute', '<template each="u of users" key="u.id" if="on">x</template>'.replace(' if="on"', ' class="a"')],
    ['invalid-template', '<template>x</template>'],
    ['invalid-template', '<template each="u of users" key="u.id" if="on">x</template>'],
    ['invalid-template', '<template component="x-inner"><b></b></template>'],
    ['missing-key', '<template each="u of users">x</template>'],
    ['invalid-key', '<template each="u of users" key="u.nick">x</template>'],
    ['invalid-key', '<template each="u of users" key="u">x</template>'],
    ['invalid-list', '<template each="u of user" key="u.id">{u.id}</template>'],
    ['shadowed-name', '<template each="user of users" key="user.id">x</template>'],
    ['reserved-name', '<template each="new of users" key="new.id">x</template>'],
    ['reserved-name', '<slot name="default"></slot>'],
    ['slot-in-list', '<template each="u of users" key="u.id"><slot></slot></template>'],
    ['duplicate-slot', '<slot></slot><slot></slot>'],
    ['name-collision', '<slot name="user"></slot>'],
    ['name-collision', '<slot name="onSave"></slot><b on-click="save()">x</b>'],
    ['misplaced-fill', '<template slot="icon">x</template>'],
    ['native-handler', '<b onclick="go()">x</b>'],
    ['inline-style', '<b style="color: red">x</b>'],
    ['textarea-content', '<textarea>x</textarea>'],
    ['reserved-name', '<b ref="x">x</b>'],
    ['reserved-name', '<b v-html="x">x</b>'],
    ['invalid-handler', '<b on-click="go">x</b>'],
    ['invalid-handler', '<b on-click="go(user.id, n)">x</b>'],
    ['invalid-event-value', '<b on-click="go($value)">x</b>'],
    ['invalid-event-value', '<select on-change="go($checked)"></select>'],
    ['event-mismatch', '<b on-click="go(user.id)">x</b><b on-click="go(n)">x</b>'],
    ['event-mismatch', '<b on-click="go(user.id)">x</b><b on-click="go()">x</b>'],
    ['unknown-component', '<x-nope></x-nope>'],
    ['component-cycle', '<x-test></x-test>'],
    ['missing-prop', '<x-child></x-child>'],
    ['unknown-prop', '<x-child label="a" class="b"></x-child>'],
    ['invalid-prop', '<x-child label="{n}"></x-child>'],
    ['invalid-prop', '<x-child label="{opt}"></x-child>'],
    ['invalid-prop', '<template if="!opt"><x-child label="{opt}"></x-child></template>'],
    ['invalid-prop', '<template if="user.boss"><x-child label="{user.boss.nick}"></x-child></template>'],
    ['invalid-prop', '<template if="opt"><x-child label="a"><x-child label="{opt}"></x-child></x-child></template>'],
    ['invalid-prop', '<template if="n"><x-child label="{opt}"></x-child></template>'],
    ['invalid-prop', '<template if="opt"><template each="u of users" key="u.id"><x-child label="{opt}"></x-child></template></template>'],
    ['invalid-prop', '<x-child label="a" size="xl"></x-child>'],
    ['invalid-prop', '<x-child label="a" size="{user.name}"></x-child>'],
    ['invalid-prop', '<x-child label="a" count="many"></x-child>'],
    ['invalid-prop', '<x-child label></x-child>'],
    ['unknown-event', '<x-child label="a" on-click="go()"></x-child>'],
    ['invalid-event-value', '<x-child label="a" on-leave="go($value)"></x-child>'],
    ['unknown-slot', '<x-child label="a"><template slot="nope">x</template></x-child>'],
    ['duplicate-fill', '<x-child label="a"><template slot="icon">x</template><template slot="icon">y</template></x-child>'],
    ['mismatched-close', '<b></i>'],
  ])('%s: %s', (code, body) => expect(codes(wrap(body))).toEqual([code]))

  it.each([
    ['invalid-document', ''],
    ['invalid-document', '<div></div>'],
    ['invalid-document', '<template component="x-test"><b></b></template><p></p>'],
    ['invalid-root', '<template component="x-test"></template>'],
    ['invalid-root', '<template component="x-test"><b></b><b></b></template>'],
    ['invalid-root', '<template component="x-test"><slot></slot></template>'],
    ['invalid-root', '<template component="x-test"><x-child label="a"></x-child></template>'],
    ['component-name-mismatch', '<template component="x-other"><b></b></template>'],
    ['invalid-component-name', '<template component="test"><b></b></template>'],
    ['invalid-props', '<template component="x-test" props="a"><b></b></template>'],
  ])('%s: %s', (code, html) => expect(codes(html, { default: { props: {} } })).toEqual([code]))

  it('reports an undeclared type once', () => {
    const html = wrap('{who.name}', 'who: Nobody')
    expect(codes(html, { default: { props: { who: { name: 'a' } } } })).toEqual(['unknown-type'])
  })

  it('reports a reserved prop name', () => {
    expect(codes(wrap('', 'key: string'), { default: { props: { key: 'a' } } })).toEqual(['reserved-name'])
  })

  it('finds a cycle through another component', () => {
    const component = (name: string, uses: string) => ({
      html: `<template component="${name}"><div><${uses}></${uses}></div></template>`,
      css: '',
      fixtures: '{"default":{"props":{}}}',
    })
    const { diagnostics } = validateProject({
      types: '',
      tokens: '',
      components: { 'x-a': component('x-a', 'x-b'), 'x-b': component('x-b', 'x-a') },
    })
    expect(diagnostics.map(({ code, file }) => [code, file])).toEqual([['component-cycle', 'x-b/x-b.html']])
  })
})

describe('fixtures', () => {
  const html = wrap('<slot></slot>', 'user: User; n: number = 1')
  const user = { id: '1', name: 'A', tags: ['x'], admin: true }

  it('accepts optional members, defaults and static slots', () => {
    const slots = { default: '<b title="x">y</b>' }
    expect(codes(html, { default: { props: { user } }, boss: { props: { user: { ...user, boss: user } }, slots } })).toEqual([])
  })

  it.each([
    [{}],
    [[]],
    [{ default: {} }],
    [{ default: { props: {} } }],
    [{ default: { props: { user, n: '1' } } }],
    [{ default: { props: { user: { ...user, nmae: 'x' } } } }],
    [{ default: { props: { user: { ...user, tags: [1] } } } }],
    [{ default: { props: { user, other: 1 } } }],
    [{ default: { props: { user }, slot: {} } }],
    [{ default: { props: { user }, slots: { nope: 'x' } } }],
    [{ default: { props: { user }, slots: { default: '{user.name}' } } }],
    [{ default: { props: { user }, slots: { default: '<b onclick="x">y</b>' } } }],
    [{ default: { props: { user }, slots: { default: '<b>' } } }],
  ])('rejects %j', (fixtures) => expect(codes(html, fixtures)).toEqual(['invalid-fixture']))
})

describe('what a component remembers', () => {
  const MEMORY = "isOpen: boolean = false; text: string = ''; size: 's' | 'm' = 's'; n2: number = 0"
  const check = (body: string, remembers = MEMORY, fixtures: unknown = FIXTURE): string[] =>
    codes(`<template component="x-test" props="${PROPS}" remembers="${remembers}"><div>${body}</div></template>`, fixtures)

  it.each([
    '<b on-click="isOpen = !isOpen" aria-expanded="{isOpen}" hidden="{!isOpen}">{text}{size}{n2}</b>',
    `<b on-click="isOpen = true; text = 'a; (b)'; size = 'm'; n2 = -1; select(user.id)">x</b>`,
    '<input value="{text}" on-input="text = $value; search($value)"><input type="checkbox" on-change="isOpen = $checked">',
    '<x-child label="a" open="{isOpen}" on-pick="text = $value" on-leave="isOpen = false"></x-child>',
    '<template if="isOpen">x</template>',
  ])('%s', (body) => expect(check(body)).toEqual([]))

  it.each([
    ['invalid-change', '<b on-click="on = !on">x</b>'],
    ['invalid-change', '<b on-click="other = true">x</b>'],
    ['invalid-change', '<b on-click="text = !text">x</b>'],
    ['invalid-change', '<b on-click="isOpen = 1">x</b>'],
    ['invalid-change', `<b on-click="size = 'xl'">x</b>`],
    ['invalid-change', '<b on-click="isOpen = true; isOpen = false">x</b>'],
    ['invalid-change', '<b on-click="text = $value">x</b>'],
    ['invalid-change', '<input on-input="n2 = $value">'],
    ['invalid-handler', '<b on-click="select(); isOpen = true">x</b>'],
    ['invalid-handler', '<b on-click="isOpen = on">x</b>'],
    ['invalid-handler', '<b on-click="isOpen = true;">x</b>'],
  ])('%s: %s', (code, body) => expect(check(body)).toEqual([code]))

  it.each([
    ['invalid-memory', 'isOpen: boolean'],
    ['invalid-memory', 'isOpen?: boolean'],
    ['invalid-memory', 'user2: User'],
    ['invalid-memory', 'isOpen: boolean = 1'],
    ['name-collision', 'on: boolean = false'],
    ['reserved-name', 'class: boolean = false'],
    ['reserved-name', 'state: boolean = false'],
  ])('%s: %s', (code, remembers) => expect(check('x', remembers)).toEqual([code]))

  it.each([
    [[], `<input mask="0000 0000" value="{text}" on-input="text = $value"><input type="tel" mask="+00 (000) 0/0.0:0,0-0" value="1">`],
    [['invalid-mask'], '<input mask="">'],
    [['invalid-mask'], '<input mask="--">'],
    [['invalid-mask'], '<input mask="+34 000">'],
    [['invalid-mask'], '<input mask="AA-00">'],
    [['invalid-mask'], '<input mask="{text}">'],
    [['invalid-mask'], '<input type="number" mask="00">'],
    [['invalid-mask'], '<input mask="00" value="{n}">'],
  ])('a mask: %j %s', (found, body) => expect(check(body)).toEqual(found))

  it('is not for a view, and a case can start in another way', () => {
    expect(codes('<template component="x-test" props="state?: string; user: User; users: User[]; on: boolean; n: number"><b>{state}</b></template>')).toEqual([])
    const withMemory = (remembers: unknown) => ({ default: { ...FIXTURE.default, remembers } })
    expect(check('x', MEMORY, withMemory({ isOpen: true }))).toEqual([])
    for (const wrong of [{ isOpen: 'yes' }, { other: 1 }, []]) expect(check('x', MEMORY, withMemory(wrong)), JSON.stringify(wrong)).toEqual(['invalid-fixture'])
  })
})
