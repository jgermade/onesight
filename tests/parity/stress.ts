import type { ComponentSource } from '@onesight/core'

/** Components that exercise the points where Vue, React and plain DOM disagree. */
export const STRESS_TYPES = `
export interface Person { id: string; name: string; boss?: Person; tags?: string[] }
export interface Writer { id: string; bio: RichText }
export interface XBox { id: string }
export interface XPart { id: string; label: string; on: boolean }
export interface XGroup { name: string; items: XPart[] }
`

const person = { id: 'p1', name: 'Ana', boss: { id: 'p2', name: 'Bo', tags: ['x', 'y'] } }

export const STRESS: Readonly<Record<string, ComponentSource>> = {
  // Only the first one is seen, so the other two hear nothing.
  'x-away': {
    html: `<template component="x-away" props="id: string; isOff: boolean">
      <div><p on-escape="leave(id)" on-outside="blurred()"><button type="button" on-click="inside()">in</button></p>
        <p hidden="{isOff}" on-escape="wrong()">a</p><p class="faint" on-outside="wrong()">b</p>
        <input value="x" on-escape="cancel($value)"><button type="button" on-click="out()">out</button></div>
    </template>`,
    css: `.faint { visibility: hidden }`,
    fixtures: JSON.stringify({ default: { props: { id: 'one', isOff: true } } }),
  },
  'x-box': {
    html: `<template component="x-box" props="tone: 'a' | 'b' = 'a'; open?: boolean; count: number = 0">
      <span class="box" data-tone="{tone}" data-open="{open}" data-count="{count}">
        <slot name="icon"><i>fallback icon</i></slot>
        <slot>fallback text</slot>
        <button type="button" on-click="toggle(open)">toggle</button>
        <button type="button" on-click="step(count)">step</button>
      </span>
    </template>`,
    css: `.box { padding: 2px; border: 1px solid green } .box i { color: red } .box[data-open='true'] { background: yellow }`,
    fixtures: JSON.stringify({
      default: { props: {} },
      open: { props: { open: true, tone: 'b', count: 3 }, slots: { default: 'one <b>two</b>\n three', icon: '&lt;&amp;&#123;' } },
      closed: { props: { open: false } },
    }),
  },
  'x-rich': {
    html: `<template component="x-rich" props="title: RichText; note?: RichText; people: Writer[]; label: RichText = 'a <em>b</em>'">
      <div class="rich">
        <h3 class="title"> {title} </h3>
        <p>{note}</p>
        <template if="note"><p>{note}</p></template>
        <template each="person of people" key="person.id"><li>{person.bio}</li></template>
        <p><b>{label}</b> plain <em>own</em></p>
        <section><slot>none</slot></section>
      </div>
    </template>`,
    css: `.rich em { color: red } .title > strong, h3 a:hover, .rich a { color: green; letter-spacing: 2px } em::after { content: '!' }`,
    fixtures: JSON.stringify({
      default: {
        props: { title: 'One <em>two</em><br>R&amp;D <strong>a <em>b</em></strong> <a href="/x?a=1&amp;b=2" target="_blank" rel="noopener">c &lt; d</a>', people: [] },
        // The styles do not reach what somebody else writes.
        slots: { default: '<em>slot</em> <a href="#">link</a>' },
      },
      more: { props: { title: 'plain {{ x }} { y }', note: '', label: '&copy; <br />', people: [{ id: 'a', bio: '<em>A</em>' }, { id: 'b', bio: 'B' }] } },
    }),
  },
  // What a condition says that is there can go where nothing may be missing.
  'x-sure': {
    html: `<template component="x-sure" props="person: Person; note?: string">
      <div>
        <template if="note"><x-plain text="{note}"></x-plain></template>
        <template if="person.boss"><p><x-plain text="{person.boss.name}"></x-plain></p></template>
        <template if="person.boss.tags"><template each="tag of person.boss.tags" key="tag"><x-plain text="{tag}"></x-plain></template></template>
      </div>
    </template>`,
    css: '',
    fixtures: JSON.stringify({ default: { props: { person, note: 'n' } }, less: { props: { person: { id: 'p3', name: 'Cy' } } } }),
  },
  'x-plain': {
    html: `<template component="x-plain" props="text: string"><b>{text}</b></template>`,
    css: '',
    fixtures: JSON.stringify({ default: { props: { text: 'x' } } }),
  },
  'x-blocks': {
    html: `<template component="x-blocks" props="body: RichBlocks; title: RichText; more?: RichBlocks">
      <article><h2>{title}</h2><div class="body">{body}</div><section>{more}</section><p>own <em>em</em></p><ul><li>own</li></ul></article>
    </template>`,
    css: `h2 { color: red } p { color: green; margin: 3px } .body li { color: blue } .body h3, code { letter-spacing: 2px } ul { padding: 9px } blockquote { border: 1px solid }`,
    fixtures: JSON.stringify({
      default: { props: { title: 'a <em>b</em>', body: '<p>One <strong>two</strong> <code>x &lt; y</code></p>\n<h3>R&amp;D</h3>\n<ul>\n<li>a</li>\n<li>b\n<ol><li>c</li></ol></li></ul>', more: '<blockquote><p>q<br>r</p></blockquote>' } },
      less: { props: { title: 'x', body: '' } },
    }),
  },
  'x-terms': {
    html: `<template component="x-terms" props="body: RichBlocks"><section>{body}</section></template>`,
    css: `dt { color: red } dd > a { color: teal }`,
    fixtures: JSON.stringify({ default: { props: { body: '<dl>\n<dt>T</dt><dd><a href="mailto:a@b.c">a@b.c</a></dd>\n</dl>' } } }),
  },
  'x-text': {
    html: `<template component="x-text" props="person: Person; zero: number; empty: string; missing?: string">
      <div>
        <p>
          {person.name}
          <b>bold</b>
          <i>italic</i> <u>under</u>
          tail
        </p>
        <p>a <!-- note --> b&nbsp;&nbsp;c &#123;x&#125; &#123;&#123; y &lt;z&gt; &amp;amp; "q" 'r' \\n</p>
        <p title="&quot;a&quot; &amp;lt; &#123;b&#125; \\ 'c'">[{zero}][{empty}][{missing}][{missing.length}]</p>
        <p>{person.boss.name} {person.boss.boss.name} {person.boss.tags.length}</p>
        <pre>
  kept   as
    written {person.name}
  <b> in  bold </b>
</pre>
        <template if="zero"><b>never</b></template>
        <template if="!zero">text only {zero}</template>
        <template if="missing.length"><b>never</b></template>
        <template each="tag of person.tags" key="tag"><b>{tag}</b></template>
        <template each="tag of person.boss.tags" key="tag">{tag}, </template>
      </div>
    </template>`,
    css: `pre { background: #eee } p b { color: blue }`,
    fixtures: JSON.stringify({ default: { props: { person, zero: 0, empty: '' } }, other: { props: { person: { id: '1', name: 'B' }, zero: 1, empty: 'e', missing: 'mm' } } }),
  },
  'x-attributes': {
    html: `<template component="x-attributes" props="on: boolean; off: boolean; maybe?: boolean; text?: string; n: number">
      <div hidden="{off}" data-on="{on}" data-off="{off}" data-maybe="{maybe}" data-empty="" data-bare aria-hidden="{off}" title="{text}" tabindex="{n}">
        <button type="button" disabled="{on}" on-click="a()">a</button>
        <button type="button" disabled="{maybe}" on-click="b(maybe)">b</button>
        <button type="button" disabled on-click="c()">c</button>
        <details open="{on}"><summary>s</summary>details</details>
        <video playsinline="{off}" controls="{on}" width="60" height="40"></video>
        <table><tbody><tr><td colspan="2" rowspan="1">cell</td></tr></tbody></table>
        <svg viewBox="0 0 20 20" width="40" height="40" xmlns:xlink="http://www.w3.org/1999/xlink">
          <defs><linearGradient id="g"><stop offset="0" stop-color="red"></stop></linearGradient></defs>
          <circle cx="10" cy="10" r="8" fill="url(#g)" stroke="black" stroke-width="{n}"></circle>
          <foreignObject width="10" height="10"><p>f</p></foreignObject>
        </svg>
      </div>
    </template>`,
    css: `circle { opacity: 0.5 } p { margin: 0 }`,
    fixtures: JSON.stringify({ default: { props: { on: true, off: false, n: 2 } }, more: { props: { on: false, off: false, maybe: true, text: 't', n: 1 } } }),
  },
  'x-form': {
    html: `<template component="x-form" props="value: string; checked: boolean; choice: string; note?: string">
      <form on-submit="save(value)">
        <input type="text" value="{value}" on-input="typed($value)" on-focus="enter()" on-blur="exit()">
        <input type="text" value="initial &amp; static">
        <input type="number" value="{value.length}">
        <input type="checkbox" value="v" checked="{checked}" on-change="check($checked)">
        <input type="checkbox" checked>
        <input type="checkbox" checked="{checked}">
        <select value="{choice}" on-change="choose($value)">
          <option value="a">A</option>
          <option value="b">B</option>
        </select>
        <textarea value="{note}" rows="2" on-input="note2($value)"></textarea>
        <textarea value="static"></textarea>
        <button type="submit">go</button>
      </form>
    </template>`,
    css: `input { border: 1px solid blue }`,
    fixtures: JSON.stringify({
      default: { props: { value: 'abc', checked: true, choice: 'b' } },
      note: { props: { value: '', checked: false, choice: 'a', note: 'long\nnote' } },
    }),
  },
  'x-compose': {
    html: `<template component="x-compose" props="people: Person[]; show: boolean; label?: string">
      <div class="compose">
        <x-box></x-box>
        <x-box><template if="show">shown</template></x-box>
        <x-box>{label}</x-box>
        <x-box><template slot="icon"></template></x-box>
        <x-box><template slot="icon"><template if="show"><i>mine</i></template></template></x-box>
        <x-box><slot name="inner"></slot></x-box>
        <x-box><slot>own fallback</slot></x-box>
        <x-box open count="7" tone="b" on-toggle="toggled($value)" on-step="stepped($value)">
          <template slot="icon"><i>mine</i> and text</template>
          <!-- note -->
          Some <i>content</i>
        </x-box>
        <template each="person of people" key="person.id">
          <x-box open="{show}" on-step="picked(person.id)">{person.name}</x-box>
          <template each="tag of person.tags" key="tag"><x-box>{tag}</x-box></template>
        </template>
      </div>
    </template>`,
    css: `.compose { font-size: 14px } i { color: purple; font-weight: bold } @media (min-width: 1px) { .compose > i { color: red } }`,
    fixtures: JSON.stringify({
      default: { props: { people: [person, { id: 'p3', name: 'C', tags: ['t'] }], show: true, label: 'L' } },
      hidden: { props: { people: [], show: false }, slots: { inner: 'inner', default: '<b>given</b>' } },
    }),
  },
  // Its slots have the names of those that it fills.
  'x-forward': {
    html: `<template component="x-forward" props="event: string; value: string">
      <div>
        <x-box on-toggle="open(value)"><template slot="icon"><slot name="icon">{event}</slot></template><slot></slot></x-box>
        <x-field value="{value}" text="plain" on-pageChange="open($value)"></x-field>
        <input type="text" value="{value}" on-input="typed($value)">
      </div>
    </template>`,
    css: '',
    fixtures: JSON.stringify({
      default: { props: { event: 'e', value: 'v {{ x }} "q"' } },
      filled: { props: { event: 'e', value: '' }, slots: { icon: '<b>i</b>', default: 'content' } },
    }),
  },
  'x-field': {
    html: `<template component="x-field" props="value: string; text: string">
      <p title="&#125;&#125; &#123;&#123; value">{value} {text} <button type="button" on-click="pageChange(value)">&#123;&#123; go &#125;&#125;</button></p>
    </template>`,
    css: '',
    fixtures: JSON.stringify({ default: { props: { value: 'a', text: 'b' } } }),
  },
  // The documented way to hide the wrapper of a slot that nobody filled.
  'x-footer': {
    html: `<template component="x-footer" props="label: string">
      <div>{label}
        <footer class="footer">
          <slot name="footer"></slot>
        </footer>
      </div>
    </template>`,
    css: `.footer { padding: 10px; background: orange } .footer:empty { display: none }`,
    fixtures: JSON.stringify({
      default: { props: { label: 'unfilled' } },
      filled: { props: { label: 'filled' }, slots: { footer: 'content' } },
    }),
  },
  // The name of the component is also the name of a shared type.
  'x-names': {
    html: `<template component="x-names" props="box: XBox; quote: 'it' | 'a b' = 'a b'">
      <p data-quote="{quote}"><x-box>{box.id}</x-box></p>
    </template>`,
    css: `@keyframes blink { from { opacity: 1 } to { opacity: 1 } } p { animation: blink 1s; color: teal } p:first-child::before { content: '>' }`,
    fixtures: JSON.stringify({ default: { props: { box: { id: '9' } } } }),
  },
  // In a <pre>, every space is seen: also the ones between the lines and the words of a list.
  'x-code': {
    html: `<template component="x-code" props="groups: XGroup[]"><pre><template each="group of groups" key="group.name"><code>{group.name}<template each="item of group.items" key="item.id"><i>{item.label}</i><template if="item.on"><b>on</b></template></template></code></template></pre></template>`,
    css: `code { display: block; min-height: 20px } i { color: teal } b { color: red }`,
    fixtures: JSON.stringify({ default: { props: { groups: [{ name: '  a', items: [{ id: '1', label: ' = ', on: true }, { id: '2', label: '{ }', on: false }] }, { name: 'b', items: [] }] } } }),
  },
  // A list with several elements each time, in a drawing.
  'x-axis': {
    html: `<template component="x-axis" props="items: XPart[]; width: number"><svg viewBox="0 0 100 60" width="200"><template each="item of items" key="item.id"><line x1="0" x2="{width}" y1="{item.id}" y2="{item.id}"></line><text x="4" y="{item.id}">{item.label}</text></template></svg></template>`,
    css: `line { stroke: teal; stroke-width: 2 } text { fill: navy; font: 10px monospace }`,
    fixtures: JSON.stringify({ default: { props: { width: 80, items: [{ id: '20', label: 'a', on: true }, { id: '40', label: 'b', on: false }] } } }),
  },
  // Its styles match the root of what it contains, and must not reach it.
  'x-around': {
    html: `<template component="x-around" props="html: RichText"><section class="box"><p>{html}</p><x-box open tone="b">in</x-box><b>own</b></section></template>`,
    css: `.box { padding: 9px; border: 1px solid navy } section > * { margin-left: 30px; opacity: 0.5 } em { color: red }`,
    fixtures: JSON.stringify({ default: { props: { html: 'a <em>b</em>' } } }),
  },
  // A view, with a component as its root and the name of a shared type.
  person: {
    html: `<template view="person" props="person: Person; isOpen: boolean">
      <x-box open="{isOpen}" tone="b" on-toggle="close($value)" on-step="step($value)">
        <template slot="icon"><i>{person.name}</i></template>
        <h2 class="name">{person.boss.name}</h2>
        <template if="isOpen"><x-footer label="{person.id}"><template slot="footer"><b class="name">own</b></template></x-footer></template>
        <input type="text" value="{person.name}" on-input="rename($value)">
      </x-box>
    </template>`,
    css: `.name { color: green; letter-spacing: 2px }`,
    fixtures: JSON.stringify({ default: { props: { person, isOpen: true } } }),
  },
  screen: {
    html: `<template view="screen" props="label: string; n: number"><main class="page"><x-footer label="{label}"></x-footer><a view="person">p</a><a class="to" view="detail" with-id="{label}" with-n="{n}">d</a><button type="button" on-click="go(label)">go</button></main></template>`,
    css: `.page { padding: 8px; background: #eef }`,
    fixtures: JSON.stringify({ default: { props: { label: 'l /é"`${1}', n: 2 } } }),
  },
  detail: {
    html: `<template view="detail" props="id: string; n?: number"><p>{id} {n}</p></template>`,
    css: '',
    fixtures: JSON.stringify({ default: { props: { id: 'a', n: 1 } } }),
  },
}
