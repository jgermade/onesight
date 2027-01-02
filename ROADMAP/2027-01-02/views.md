# Views: whole webs and applications

**[`apps.md`](./apps.md) takes the place of this model in phase 16**: a view becomes a state of an app, and the map is of each app. Until then, this is how it works.

Phase 11. A project can give a web that is built before, an application of one page, or one that a server renders, from the same design.

## What is on the canvas

| Kind | What it is | Today |
|---|---|---|
| Component | A piece, with props and events | Done |
| Component with a slot | The same, and others go inside. It is not another type: having a `<slot>` is enough | Done; the palette and the canvas do not show the difference |
| View | A screen, made of components. Nothing contains it | New |

What several views share, such as a header and a menu, is a component with a slot.

## Decisions

- A view has a **name**. An address is optional: an application may have no router.
- Views do not depend on how the app is exported.
- Exporting has two separate choices, the framework and how it is served, and none of them is only for Astro.
- There is no JavaScript in the format. Navigation and simple state are declared; everything else is code. It is in the design, or in the site in files that onesight does not change:
  see [`code-and-api.md`](./code-and-api.md).

## How it is written

Confirmed by the user. `docs/format.md` has the rules.

A view is a file as those of the components, with `view` instead of `component`. Its name needs no hyphen, and it cannot be the name of a component:

```html
<template view="users" props="users: User[]; isMenuOpen: boolean">
  <app-layout isOpen="{isMenuOpen}" on-menu="toggleMenu()">
    <user-list title="Team" users="{users}" on-select="open($value)"></user-list>
  </app-layout>
</template>
```

- It has props, events and examples as a component, so the canvas, the checks and the exporters work with it. Its examples are its states: empty, with an error, full.
- Its root can be an instance. In a component it cannot, so each exporter has to be checked.
- What happens with its events is **not** in the template. It is in `views.json`, one for each app, which is what the map draws:

```json
{
  "start": "users",
  "views": {
    "users": {
      "title": "Team",
      "state": { "isMenuOpen": false },
      "on": {
        "open": { "go": "user-detail", "with": { "id": "$value" } },
        "toggleMenu": { "toggle": "isMenuOpen" }
      }
    },
    "user-detail": { "path": "/team/{id}", "params": ["id"] }
  }
}
```

Each prop of a view comes from one of three places: `params` (who goes there gives it), `state` (it starts with a value and events change it), or, if it is in neither, the
data of the user's code. An event in `on` does what it says; the others go to the user's code. The core checks everything: views, events, params and
their types. So the format does not grow, and a view is the same with a router, without one, or alone.

A link is in the template, because a web without JavaScript needs a real one, also deep inside a component:

```html
<a view="user-detail" with-id="{user.id}">{user.name}</a>
```

It is exported with the address of that view, or with its name in an app without addresses. A component of a brand cannot have one: its apps do not have the same views. It
emits an event or has a slot.

## The modes of the editor

| Mode | What is there | What it leaves for the next one |
|---|---|---|
| Components | The canvas and the panels of today, with the values of the design and the brand | Components, and which ones have slots |
| Structure | The map. Going into a view opens it in the same canvas, with the same tools | Views, connected, and what each one needs |
| Export | The framework, how it is served, addresses and where it is published, and what is left to code in each view | The exported code |

- It is an order, not a wizard: any mode opens at any time, and the address of the page says which one. Who only wants components never leaves the first one, and exports from the third.
- What is missing is said where it is solved, with a number in its mode: a view that nothing takes to in Structure, an event without code in Export.
- Going into a component from a view stays in the canvas, as today, without changing mode.
- The code of a view is written in 1sight, or by an assistant. The code of the site is written in the editor of the user, and Export shows its files and what is missing in them.

## The map

The views of the app with their miniatures, and an arrow for each link and each `go`. It is made from the files, so it cannot be out of date.

- Pulling from a view to another one asks which event takes there. A new view can be made at the end of an arrow.
- It marks the views that nothing takes to, and the events that go to the user's code.
- "Try" goes through the app in the canvas, with the examples as its data. The editor hears the events: the canvas still runs no scripts.
- The MCP server reads and changes the same, with operations of the core that can be undone.

## The user's code

It is **optional**, and is turned on in an export, so the framework and how it is served are chosen before. Without it, everything until the map and "Try" works with the
examples, and an app can be designed whole before choosing. This is the one that is in the project of the site: with two exports, each one has its own. The code that is in the design is in
[`code-and-api.md`](./code-and-api.md).

Next to each exported view that needs it, a file that is created once and never written again. The types next to it are written each time:

```ts
import type { Handlers, Load } from './user-detail.types'

export const load: Load = async ({ params }) => ({ user: await getUser(params.id) })
export const on: Handlers = { save: async (user, { go }) => { await saveUser(user); go('users') } }
```

`load` runs in the browser in an application, when building in a static web, and in the server with SSR. `on` always runs in the browser. Sessions, validation, payments and
anything else are here or behind it.

These two are plain TypeScript, the same in every framework, so they can be taken to another one. What only works inside a component of a framework (a composable of Vue, a
hook of React, a store) goes in a third function, `use`, which is of that framework and is written again if it changes. Who wants another way exports only the components, as today.

## Exporting

| | Only components | Application | Static web | SSR |
|---|---|---|---|---|
| Vue | done | done, with addresses or not, and with Vue Router | Nuxt | Nuxt |
| React | done | done, with addresses or not | Next or React Router | Next or React Router |
| Svelte | done | done, with addresses or not | SvelteKit | SvelteKit |
| Astro | done | – | done | done |
| jq79 | done | without router | – | – |

- `export` in `onesight.json` takes `{ "vue": { "to": "../src/design", "as": "application" } }`. A text alone is still only the components.
- Always the same: the views, and a neutral list with the name, props, component and address of each one. On top, a thin layer for each case. Only the cases that somebody uses are made.
- In a web, each language has its addresses: `/equipo/` and `/en/team/`. The first one can have its code too.
- An address with params needs `pages`, in the user's code, to say which pages there are.
- Without an address, the one of a view in a web is its name: `checkout` → `/checkout`, and `start` is `/`.
- It writes in a project that exists. It does not create one, or its settings.
- In a web of Astro, `state` and `on` work with a small script of the export, only in the pages that need it. As components, the export says which events are lost.
- SSR needs a check that does not exist: that the code renders in a server and starts in the browser without changing anything. **Done** for Astro, in `tests/server/ssr.test.ts`. The others still have no check of it.

## Phases

| Phase | Deliverable | Done when |
|---|---|---|
| 11a. Views | `view` in the format, `views.json` in the core, and views in the editor, apart from the components; which components have slots. The modes Components and Structure, this one with a list | A view with a layout looks the same in the canvas and in every exporter |
| 11b. Map | The drawing, connecting views, links, "Try", and the MCP tools | An app of four views is connected and gone through without writing a file |
| 11c. Application without router (**done**) | State, params and the user's code, in Vue. What is left to code, which also chooses the exports of today | That app works in a browser, with its data |
| 11d. Static web (**done**) | Addresses, titles and links, in Astro | The web of the test bench is built with its views made in onesight |
| 11e. Routers and frameworks (**done**) | Addresses, Vue Router, and then React and Svelte | The app of 11c works in the three, with and without addresses |
| 11f. SSR (**done**, in Astro) | The check of rendering in a server, and one framework | A view with data comes complete from the server and starts without changing |

```mermaid
gantt
    title Views
    dateFormat YYYY-MM-DD
    Views                      :a, 2027-06-19, 5d
    Map                        :b, after a, 6d
    Application without router :c, after b, 5d
    Static web                 :d, after b, 5d
    Routers and frameworks     :e, after c, 5d
    SSR                        :f, after d e, 5d
```

All of them are done. The days are indicative. 11c and 11d do not depend on each other.

## Open questions

| Question | Before | Proposal |
|---|---|---|
| Nothing can be compared, so "the chosen tab" cannot be state: the data has to say `tab.active` | When a design needs it | 11c began with booleans and the text of fields, and 11e did not need more. It is new syntax, so it is asked before: whether a condition can be `{tab.id == chosen}` |
| What is shown while `load` works, and if it fails | 11c | **Done**: an example of the view with that name, `loading` or `error`, if it has one. Without it, the view before stays |
| Which framework is the first one with SSR | 11f | **Done**: Astro. Nuxt, Next and SvelteKit are not made, and each one is asked when somebody needs it |
| Vue Router and the others are dependencies of the tests | 11e | **Done**: only `vue-router`. React and Svelte follow the addresses alone, with the code of the export. The router of another library is asked when somebody uses it |

## Risks

- `views.json` grows into a programming language. What is not `go`, `toggle` or `set` is the user's code.
- Each case of the table has to be tested for years. That is why the layer is thin, and there is one case at a time.
