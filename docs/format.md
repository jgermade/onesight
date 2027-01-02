# Component format

Version 2. Changes to the syntax need a decision in `RECORD/`.

A design has [apps](#apps) or [views](#views), and not both. Views are of version 1: they are still read and exported, and
`onesight <components directory> --to-apps` turns them into an app, as a button of the editor does, which shows no views. What is exported stays the same.

## Files

One directory per component. The file name, the directory and the `component`
attribute are the same name.

```
components/
├── tokens.css                  shared design tokens (CSS custom properties)
├── types.ts                    shared data types
├── views.json                  what the views do, if there are any (version 1)
├── check-out/
│   ├── check-out.app.json      what an app does
│   ├── cart.html               one of its states, with its CSS, its fixtures and its code
│   ├── cart.css
│   └── cart.fixtures.json
└── user-list/
    ├── user-list.html
    ├── user-list.css
    └── user-list.fixtures.json
```

## Example

```html
<template component="user-list" props="title: string; users: User[]; compact: boolean = false">
  <section class="list" data-compact="{compact}">
    <slot name="header"><h2>{title}</h2></slot>
    <ul>
      <template each="user of users" key="user.id">
        <li>
          <button type="button" on-click="select(user.id)">{user.name}</button>
          <template if="!compact"><small>{user.email}</small></template>
        </li>
      </template>
    </ul>
    <template if="!users.length">
      <slot name="empty">No users</slot>
    </template>
  </section>
</template>
```

## Component

- A file holds exactly one `<template component="…" props="…">`.
- The name is kebab-case with at least one hyphen (`app-button`). Exporters turn it
  into PascalCase where the framework wants it.
- The component has exactly one root element: not text, `<slot>` or `<template>`.
- `<script>`, `<style>`, inline `style` and native `on…` attributes are errors, and so are
  `ref`, `v-*` and `data-c-*`, which the exported code uses.
- `<textarea>` has no content; its text is the `value` attribute.

## Apps

A component is seen, and an app is done: a form of several steps, a web with a menu, what a dialog has. **With steps, sections or data of its own, it is an app. If not, it is a component.**

An app is a machine of states, in the directory with its name. Each state is written as a component, with `state` instead of `component`, in a file with its name:

```html
<template state="cart" props="total: number">
  <shop-frame>
    <p>{total}</p>
    <app-button on-press="next()">Next</app-button>
  </shop-frame>
</template>
```

What the app does is in `<app>/<app>.app.json`:

```json
{
  "needs": { "total": "number" },
  "keeps": { "card": "Card", "receipt": "Receipt" },
  "asks": { "pay": { "with": { "card": "Card", "total": "number" }, "gives": "Receipt" } },
  "tells": { "finished": "Receipt", "cancelled": null },
  "start": "cart",
  "states": {
    "cart": { "on": { "next": { "go": "card" }, "leave": { "tell": "cancelled" } } },
    "card": { "on": { "next": { "go": "paying", "keep": { "card": "$value" } } } },
    "paying": { "ask": "pay", "done": { "go": "thanks", "keep": { "receipt": "$value" } }, "failed": { "go": "failed" } },
    "failed": { "on": { "again": { "go": "card" } } },
    "thanks": { "on": { "close": { "tell": "finished", "value": "{receipt}" } } }
  }
}
```

- `needs` is what who uses the app gives, with its type as in [props](#props): `"note?": "string"` can be left out, and `"count": "number = 1"` has a value without it.
- `keeps` is the data that it has while it lasts, in any of its states. Without a value to start with, it is not there until a state keeps it.
- `asks` is what it asks for, and not from where. `tells` are its events, with the type of their value or `null`.
- The props of a state are, by their name, its `params`, what it `keeps`, or what the app keeps or needs. Any other one is data of that state.
- A state has `title`, `description`, `path` and `params`, which are the ones of a [view](#views). Its `keeps` are the props that its events change, with the value that they have each time that somebody enters.
- With an event (`on`), it goes to a state (`go`, with its params in `with`) or tells something (`tell`, with its `value`). With any of them, or alone, it can `keep` values or `toggle` a boolean, of the state or of the app.
  An event that is not in `on` is for the code of the state, or for the user's code.
- A state that asks for something (`ask`) does it when somebody enters, takes what goes with it by its name, and has two ways out, which are both needed: `done`, where `$value` is what it gives, and `failed`.
- A value is `$value`, something that the app or the state has, as `"{receipt}"` or `"{card.number}"`, or one that is written. There are no conditions and no expressions: what does not fit is code.
- All of it is checked, with its types. So is that the app has what a state needs, however somebody gets there: a state with an address can be the first one.
- An app is used as a component, in a state of another app: `<check-out total="{total}" on-finished="close()">`. For that its name needs a hyphen. It has no slots.
- A component does not have apps inside: it has a slot, and the state puts the app there. An app cannot be inside itself, not even through others.
- The root of a state can be a component or an app. What several states share, such as a header, is a component with a slot. Nothing contains a state, and it has no slots.
- A link is `<a state="user-detail" with-id="{user.id}">`, and goes to a state of the app where it is. In a component, it has to be there in each app that uses it.
- The components and the types are of the project. A brand is only how it looks: its values, its images and its fonts.
- The app that is exported is the one that no other has inside. If there are several, `"app"` in `onesight.json` says which one.
  What it needs is data of the site. What only an app can do, which is to keep, to ask, to tell and to have others inside, is not exported yet, and an error says it.

## Views

In a design without apps, a view is a whole screen: a page of a web, or a screen of an application. It is written as a component, with `view` instead of `component`:

```html
<template view="users" props="users: User[]; isMenuOpen: boolean">
  <app-layout isOpen="{isMenuOpen}" on-menu="toggleMenu()">
    <user-list title="Team" users="{users}" on-select="open($value)"></user-list>
  </app-layout>
</template>
```

- Its name is kebab-case and needs no hyphen. A view and a component cannot have the same one. `fragment`, `images` and `public` are not names of views.
- Its root can be an instance. What several views share, such as a header, is a component with a slot.
- Nothing contains a view, so it has no slots. Its fixtures are its states.
- Views are of an app. A brand has none.

What its events do is not in the template. It is in `views.json`:

```json
{
  "start": "users",
  "views": {
    "users": {
      "title": "Team",
      "state": { "isMenuOpen": false },
      "on": { "open": { "go": "user-detail", "with": { "id": "$value" } }, "toggleMenu": { "toggle": "isMenuOpen" } }
    },
    "user-detail": { "path": "/team/{id}", "params": ["id"] }
  }
}
```

- `params` are the props that who goes to the view gives, and `state` the ones that events change, with their first value. The other props are data of the user's code.
- An event goes to a view (`go`, with its params in `with`), changes a boolean of the state (`toggle`) or gives a value to it (`set` and `to`). `$value` is the argument of the
  event, and is the whole value. An event that is not in `on` is for the code of the view, or for the user's code in the site.
- `<view>/<view>.client.ts` is the code of a view, in TypeScript, for a web. It is optional, it runs in the browser of who visits the web, and the format knows nothing of
  what it says: only whether the name of an event is in it. The canvas and "Try" never run it.
- `path` is optional. Each part between its slashes is a text or a param. A param that is not in it has to be optional.
  In a site with languages it can be one for each: `{ "es": "/equipo", "en": "/team" }`. The others, such as the map, use the one of the first language.
- `title` and `description` are what a page says of itself. Each one is a text, or one of the texts of the site: `{ "$content": "pages/team.yml#page.title" }`.
- A link to a view is `<a view="user-detail" with-id="{user.id}">`, without `href`. Each `with-<param>` is a text or an expression alone. It can be in any component of an app,
  and in none of a brand. It is exported as a normal address: the `path` of the view with its params, `/` for the first one, or its name. What is not in the path goes in the query.
- Views, events, params, state and their types are checked. All of it is optional: the exported components do not have it.
- Two examples have a meaning in an exported application: `loading`, which is shown while the data is not there, and `error`.

## Props

```ebnf
props   = prop , { ";" , prop } , [ ";" ] ;
prop    = name , [ "?" ] , ":" , type , [ "=" , literal ] ;
type    = "string" | "number" | "boolean" | "RichText" | "RichBlocks" | union | TypeName | type , "[]" ;
union   = string , { "|" , string } ;
literal = string | number | "true" | "false" ;
string  = "'" , { character } , "'" | '"' , { character } , '"' ;   (* no escapes *)
```

- Names are camelCase. A prop is required unless it has `?` or a default, not both.
- Props, slots and exported event handlers share one namespace, because in React all
  three are props. A prop `header` and a slot `header`, or a prop `onSelect` and an
  event `select`, are an error.
- `children`, `class`, `key`, `ref`, `style` and JavaScript's reserved words cannot
  name a prop or a loop variable.
- An array holds a primitive or a declared type, not a union.

## What a component remembers

```html
<template component="app-menu" props="label: string" remembers="isOpen: boolean = false">
  <div class="menu" on-escape="isOpen = false" on-outside="isOpen = false">
    <button type="button" aria-expanded="{isOpen}" on-click="isOpen = !isOpen">{label}</button>
    <template if="isOpen"><nav><slot></slot></nav></template>
  </div>
</template>
```

- `remembers` is written as `props`. Each one is a string, a number, a boolean or a union, and needs the value that it
  starts with. A view has none: its state is in `views.json`. A state of an app has none either: it `keeps`.
- It is for what nobody else needs to know, such as whether a menu is open. Each instance remembers on its own, and
  forgets when it is no longer there.
- It is read as a prop, and only the component changes it, in its own [events](#events). The names share the namespace of
  the props. In a component that remembers something, nothing can be called `state`.
- A case of the fixtures may have `"remembers": { "isOpen": true }`, to see it in another way. The exported code does not have it.

## Data types

`types.ts` holds the types that props refer to, one file per project.

- Only `export interface` declarations: no imports, `extends`, generics or functions.
- Members use the prop types above and may be optional (`note?: string`).
- A type name that is not declared there, or a path through a member that does not
  exist (`user.emial`), is a validation error.

## Expressions

```ebnf
condition = [ "!" ] , path ;
path      = name , { "." , name } ;
```

- That is the whole language: no calls, operators, indexes or literals.
- The first name is a prop or an `each` variable in scope.
- A path through a missing value is `undefined`; it never throws.
- `length` is valid on arrays and strings. Truthiness is JavaScript's: `0`, `''`,
  `null` and `undefined` are false, and an empty array is **true** (use `users.length`).

**Consequence:** nothing can be compared. "The selected tab" cannot be
`tab.id === selected`; the data carries the answer (`tab.active`).
See `examples/tab-bar`.

## Text

- `{path}` in text prints a string or number; `null` and `undefined` print nothing.
- A `RichText` prop is a string with markup, limited to `<em>`, `<strong>`, `<br>` and
  `<a href target rel>` without other attributes, and with `http`, `https`, `mailto`, `tel`
  or relative addresses. `{path}` to one must be the only content of an HTML element, and it
  cannot go in an attribute. `<`, and `&` before a letter, are written `&lt;` and `&amp;`.
  Rules of the component that end in one of those tags (`h1 em`) reach it. Fixtures and the
  texts of a site are checked. **Exported code writes the string as it is: never pass it
  text written by users.**
- A `RichBlocks` prop is for a whole text, such as an article or a legal notice. It holds `<p>`,
  `<h2>` to `<h4>`, `<ul>`, `<ol>`, `<dl>` and `<blockquote>`, with the tags of a `RichText` and
  `<code>` inside them, and there is no text out of a block. Everything else is as in a `RichText`,
  and its element must be one that can hold blocks, such as a `<div>`: not a `<p>` or a heading.
  Neither type takes a value of the other.
- A boolean, object or array in text is a validation error: Vue prints `true` and
  React prints nothing.
- Literal braces are written `&#123;` and `&#125;`, and a literal `<` is `&lt;`.
- Named references are limited to `&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;` and
  `&nbsp;`. For anything else write the character or a numeric reference.

## Attributes

- A value is either static or exactly one `{condition}`. Mixing (`"card {size}"`)
  is an error; use `data-*` and CSS instead.
- Names are the HTML names (`class`, `for`). Exporters rename them if needed.

| Value | Boolean attribute (`disabled`, `checked`, …) | `data-*`, `aria-*` | Any other |
|---|---|---|---|
| `null`, `undefined` | absent | absent | absent |
| `false` | absent | `"false"` | validation error |
| `true` | present | `"true"` | validation error |
| string, number | validation error | written | written |

Boolean attributes are the HTML list plus `hidden`. Written statically, they take no
value: `disabled="false"` is an error, because HTML reads it as disabled.

An `<input>` of text or `tel` may have a mask: `mask="0000 0000 0000 0000"`. Each `0` is a digit, and the rest, which can be
spaces and `-`, `/`, `.`, `:`, `,`, `(`, `)` or `+`, is written by itself. The field only takes digits, and no more than its zeros.
What it takes in `value` and what it tells in `$value` have only the digits. A form that the browser sends has what is seen.

An expression in `value` or `checked` is the current state of a field. A static one is
only its initial state.

## Conditionals

`<template if="condition">…</template>`. There is no `else` in this version: write a
second `if` with the negated condition.

Inside, what the condition names is there: `if="user.phone"` lets `{user.phone}` be given to a
prop that is required. Not in a list, in an event or in what fills a slot, which the code of some
targets runs later: put the condition there.

## Lists

`<template each="item of path" key="item.id">…</template>`

- `key` is required and starts with the loop variable; for primitives it is the variable.
- A loop variable that shadows a name in scope is an error. There is no index.
- `each` and `if` are not combined on one `<template>`; nest them.

## Charts

```html
<chart class="sales" kind="area" values="{sales}" of="amount" aria-label="Sales by month"></chart>
```

- `kind` is `line`, `area`, `bars` or `ring`.
- `values` is a list of numbers, or a list of things with `of`, the path to the number of each one
  (`amount`, `total.value`). One number alone also works: `kind="ring" values="{share}" max="100"`.
  No number can be missing.
- `min` and `max` are a number or a path. Without them they come from the values: a line goes from the least to the
  most, and an area and bars always count 0. What is out of them is cut. In a ring the whole is the sum, or `max` if it
  is more, and then the part that is left is drawn too. It has no `min`.
- Several series go in `of`, one after another: `of="web store"`. They share the scale, and bars are side by side. With
  `stacked`, alone and only for bars and areas, each series starts where the one before ends. A ring has one series.
- The shapes of each of several series also have its name as a class (`total.value` is `total-value`), and take their color from
  `color`. So `.store { color: orange }` is for them and for a legend with `class="store"`. Until then they are lighter ones of the same color.
- `labels="month"` writes a text or number of each thing under it, and `ticks="4"` the numbers of the scale with a line for each one. It is at most
  how many steps there are: the scale goes from one round number to another, unless `min` or `max` say it. They are for all but a ring.
  These texts are out of the box of the shapes, so the chart needs a `padding`, and `box-sizing: border-box` with it. Its height is then 200 pixels
  until the CSS says another.
- It has no content. A legend is elements next to it.
- In the page it is an `<svg>`, so in the CSS it is `svg` or its class, and never `chart`. It takes its color from `color` and any width and
  height, and without them it is as wide as its place. Its shapes can be styled too: `.line`, `.area`, `.bar`, `.ring` and `.rest`, and `.grid`, `.tick` and `.label` of the axes, as in
  `.sales .line { stroke-width: 3 }` or `.ring:nth-of-type(2) { stroke: orange }`.
- With an `aria-label` it is an image with that name. Without one it is hidden from who does not see it.
- The exported code draws it with `chart.ts`, a small file next to the components. There is no library.

## Slots

- `<slot></slot>` is the default slot and `<slot name="header">…</slot>` a named one.
  Names are camelCase; children are the fallback.
- Each name appears at most once in a component.
- A slot inside `each` is an error. To customize rows, use a component inside the list.
- A component cannot ask whether a slot was filled. Hide an empty wrapper with CSS
  (`.footer:empty { display: none }`).
- A slot that was filled never shows its fallback, even if the content renders nothing.
- Slot content belongs to whoever writes it: the component's scoped CSS does not
  reach it. Fallback content belongs to the component.

## Events

`on-<dom-event>="<component-event>(<argument>)"`

- `on-click="select(user.id)"` declares that a click makes the component emit
  `select` with that value. It says nothing about what happens next.
- Zero or one argument: a path, or an event value. One is the limit because jq79's
  `$emit` carries a single payload.
- `$value` is the current value of an `input`, `textarea` or `select`, and `$checked`
  the state of an `input`. They are valid only as an event argument.
- An event can also change what the component remembers, before the one that it emits or without one:
  `on-click="isOpen = !isOpen"`, `on-click="isOpen = false; select(user.id)"`, `on-input="text = $value"`. What is at the
  right is a literal, the opposite of the same boolean, `$value` or `$checked`.
- **What is emitted is emitted first**, with the values of before the changes. To tell what was just written, use
  `on-input="text = $value; search($value)"`, not `search(text)`.
- `on-submit` always prevents the native submission. There are no modifiers.
- `on-escape` and `on-outside` are not events of the browser. They say that the Escape
  key was pressed anywhere, or that there was a click out of the element, and only
  while the element is seen. They close a menu, whose button can be out of it:
  `<nav hidden="{!isOpen}" on-escape="close()" on-outside="close()">`, with
  `"close": { "set": "isOpen", "to": false }`. The button closes it too, and does not open it
  again. They need `set` and not `toggle`, because both can happen at once. On an instance they are events of its component.
- Event names are camelCase. The payload type is inferred; two elements emitting the
  same event must agree on it.

## Composition

A tag with a hyphen is an instance of the component with that name.

```html
<user-card user="{user}" compact="true" on-select="open($value)">
  <template slot="header"><h3>{user.name}</h3></template>
  Default slot content
</user-card>
```

- Attributes are props, written with their declared name. Only declared props are
  accepted: no `class` or `data-*`. A missing required prop is an error.
- A static value is read as the prop's declared type (`compact="true"` is a boolean,
  and so is `compact` alone).
- `on-<component-event>` listens to the instance; `$value` is the event's argument.
- `<template slot="name">` fills a named slot; the other children fill the default one.
  Filling a slot the component does not declare is an error.
- An optional value cannot be passed to a required prop.
- Slot content is evaluated in the scope of the component that writes it, and is
  styled by that component's CSS.
- An unknown component, or a cycle between components, is an error. An instance
  cannot be the root element, except in a view or in a state of an app.

## Whitespace

Frameworks disagree, so the format decides (these are Vue's `condense` rules):

1. A run of whitespace becomes one space.
2. Whitespace alone is dropped at the start and end of an element, and between two
   tags when it contains a line break.
3. Anything else is kept: `{user.name}` + line break + `<small>` has a space between.
4. `<pre>` and `<textarea>` are left as written.

This affects rendering only. The source keeps its whitespace.

## Styles

- `<name>.css` is plain CSS, scoped to the elements the component writes. `@keyframes`
  are scoped too.
- Tokens are custom properties from `tokens.css`: `var(--color-accent)`.
- A **variant** is a prop reflected in a `data-*` attribute and matched in CSS:
  `size: 'sm' | 'md' = 'md'`, `data-size="{size}"`, `.button[data-size='sm']`.

## Fixtures

Named cases; `default` is required. A case gives `props` and, optionally, `slots` as
static HTML. Each case must satisfy the declared props, without unknown members.

```json
{
  "default": { "props": { "title": "Team", "users": [] } },
  "customHeader": {
    "props": { "title": "Team", "users": [] },
    "slots": { "header": "<h1>Everyone</h1>" }
  }
}
```

A value inside `props`, at any depth, may come from the texts of a site instead:

```json
{ "default": { "props": { "title": { "$content": "components/Hero.yml#title" }, "users": [] } } }
```

After `#` goes the key, with `.` between names and list indexes (`facts.0.label`). It may be
a text, a list or an object; without `#`, it is the whole file. It must satisfy the type of
the prop in every language. What a language does not have is taken from the first one, and is pending to
translate; an empty text is on purpose. Where the files are is in `onesight.json`. Exported code has no
trace of this: the site passes its own texts as props.

## Parsing and serializing

- `parse → serialize` returns the same bytes for an unmodified document: quotes,
  whitespace, attribute order, entities and comments included.
- After an operation, only the touched nodes are printed in canonical form.
- HTML nesting rules are not applied. Tags close explicitly, except HTML void
  elements; `<slot />` is an error. Names keep their case, which SVG needs.
- Comments are kept in the document and not exported.

## Exporter obligations

Exporters and the preview work from the model that `compileProject` builds, which has
whitespace, types and optional paths already resolved. `tests/parity` runs the preview,
Vue, React, Svelte, jq79 and Astro in Chromium and compares DOM, pixels and events.

| Case | Difference | What the exporter does |
|---|---|---|
| Whitespace | JSX drops line breaks, Svelte makes them a space, jq79 keeps all | Print text and its neighbors on one line; Svelte and jq79: break lines inside the tags |
| `if="users.length"` | `0 && …` prints `0` in React | Ternary |
| Path through a missing value | Throws in Vue and React | `?.` where a step is optional |
| Missing optional boolean prop | Vue makes it `false` | Default of `undefined` |
| Filled slot that renders nothing | Vue shows the fallback | Vue: an empty text in the slot |
| `value` and `checked` without a listener | React warns | Empty `onChange` |
| A slot filled with its own name | In Svelte, a snippet hides the prop of the same name | Svelte: declare the snippet before the tag |
| `<template if>`, `<template each>` | jq79 does not render a nested `<template>` | jq79: move the directive onto each child, or a `Group` component |
| Props named `value`, `text`, … | jq79 reads them as directives | jq79: `:props="{ value: … }"` |
| Events of a component | In jq79 they also go up through the DOM | jq79: `.stop` where they are heard |
| `<slot>` in `<table>` | jq79 parses as HTML, which moves it out of the table | jq79: `<template is="slot.name">`, which needs a version later than 0.9.2 |

Known differences that remain. The first three are reported as warnings on export:

- **Vue:** scoped styles also reach the root element of a child component.
- **React:** `change` on a text field fires with every keystroke. Prefer `on-input`.
- **React:** some DOM events do not exist, such as `fullscreenchange`.
- **React:** `focus` and `blur` bubble, so on a container they also fire for its children.
- **React:** a field with a `value` expression goes back to it if the parent does not
  update it. In Vue and the preview the typed text stays.
- **Svelte:** elements where HTML does not allow them, such as a `<div>` in a `<p>`, do
  not compile.
- **jq79:** event names are written `page-change`, because HTML does not keep their case.
- **jq79:** each component has a box, `<c79-user-card>`, with `display: contents`. CSS that
  depends on what is next to the root element, such as `.item + .item`, does not match.
  Reported on export.
- **jq79:** a slot, a component or a list of several elements in a table or a `<select>`
  needs a version later than 0.9.2. Reported on export.

- **jq79:** links in a `RichText` or a `RichBlocks` lose `target`, and their `rel` is `noopener noreferrer`.
- **jq79:** it leaves out the `<dl>` of a `RichBlocks`, with its content. Reported on export.
- **Astro:** exported as components, the output is HTML without JavaScript, so nothing listens to
  their events. Reported on export. A script of the page can listen to the elements. In a whole web, the
  events and the state of the views work, with a small script: see `STACK.md`.
- **Astro:** the value of a `<select>` only chooses an `<option>` with a value that is written
  in the same component. Reported on export.

## Examples

| Example | Covers |
|---|---|
| [`app-button`](../examples/app-button/app-button.html) | Variants, default slot, boolean attribute, event without argument |
| [`user-list`](../examples/user-list/user-list.html) | List, named slots with fallback, conditionals, event with argument |
| [`invoice-table`](../examples/invoice-table/invoice-table.html) | Table with slots, lists and conditionals where HTML would not allow them; composition |
| [`tab-bar`](../examples/tab-bar/tab-bar.html) | Selection without comparisons, `aria-*` |
| [`text-field`](../examples/text-field/text-field.html) | Form value in an event, optional props |
