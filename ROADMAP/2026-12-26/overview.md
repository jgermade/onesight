# Component editor with MCP: plan

Name pending.

## Vision

A component-oriented design tool with a WYSIWYG editor and an MCP server that
exports to several frameworks: components, and whole webs and applications.

## Decisions

- Component-oriented, with MCP and a good WYSIWYG editor.
- Own generic format: HTML with markup for slots, conditionals, lists and events.
- Exportable to React, Vue, Svelte, jq79 and Astro. How it is served is another choice, not tied to one framework.
- Views have a name, and an address only if the app wants it. There is no JavaScript in the format.
- Version 1 includes composition: a component can use other components.
- Data types live in one shared `types.ts`; slots have no per-item or "is filled" support.
- The format is the single source of truth; export is one-way.
- Vue and React are the first exporters.
- Files inside the repository are the source of truth, also with a server.
- Core, exporters and server in Rust; editor in jq79. The first stack, in TypeScript and Vue, was replaced.

## Architecture

Packages, boundaries and invariants are in [`STACK.md`](../../STACK.md).
The format is specified in [`docs/format.md`](../../docs/format.md).

- Operations, all reversible: `insert`, `move`, `remove`, `setAttr`, `setText`,
  `setStyle`, `addProp`, `addVariant`, plus `create`, `setFixture` and `setType`.
- MCP tools: `list_components`, `read_component`, `get_selection`, `apply_ops`,
  `screenshot`, `export`.

## Phases

| Phase | Deliverable | Done when |
|---|---|---|
| 0. Format | Specification and 5 example components, one of them a table | They cover slots, lists, conditionals, variants and events |
| 1. Core | Parser, validation, serializer | The examples pass the round-trip test |
| 2. Render and export | Preview, Vue, React | Both outputs match the preview visually |
| 3a. Operations and MCP | Operations; `list_components`, `read_component`, `apply_ops` | Claude Code creates and modifies a component without editing the file by hand |
| 3b. MCP output | `screenshot`, `export` | Both tools work on every example |
| 4. Editor | Selection, tree, flex/grid styles, undo; `get_selection` | A component with two variants is created with the mouse only |
| 5. Extras | Svelte and jq79 exporters | The examples export and render |
| 6. Pages | Sections of an Astro site, with its content: see [`pages.md`](./pages.md) | The home page of `igermade-web` is edited in onesight |
| 7. Direct editing | Handles, keys and zoom in the canvas: see [`direct-editing.md`](./direct-editing.md) | A box is adjusted without going to the panel |
| 8. Design system | Values, brands and a first page from nothing: see [`design-system.md`](./design-system.md) | Two sites share the elements of one brand |
| 9. Rust and jq79 (done) | A second stack that took the place of the first one: see [`rust-and-jq79.md`](./rust-and-jq79.md) | The tests of the first stack pass on it, and Node and Vue are deleted |
| 10. Entities (done) | Projects with brands and apps, and users: see [`entities.md`](./entities.md) | Two people work in different projects of one server |
| 11. Views | Whole webs and applications, with a map of their views: see [`views.md`](./views.md) | The same project gives a web and an application |

The MCP comes before the editor because it is cheaper and exercises the operations.

Phase 3 is split because `screenshot` and `export` need phase 2, and
`get_selection` needs an editor to have a selection.

## Schedule

```mermaid
gantt
    title MVP
    dateFormat YYYY-MM-DD
    section MVP
    Format               :done, f0, 2026-12-28, 7d
    Core                 :done, f1, after f0, 14d
    Render and export    :done, f2, after f1, 14d
    Operations and MCP   :done, f3a, after f1, 5d
    MCP output           :done, f3b, after f2, 2d
    Editor               :done, f4, after f2, 30d
    Svelte and jq79      :done, f5, after f4, 10d
    section Pages
    Site settings        :done, f6a, after f5, 4d
    Content in YAML      :done, f6b, after f6a, 6d
    Rich text            :done, f6c, after f7a, 4d
    Astro exporter       :done, f6d, after f6c, 4d
    Site as test bench   :done, f6e, after f6d f6b, 5d
    Responsive styles    :done, f6f, after f6e, 3d
    section Direct editing
    Box handles          :done, f7a, after f6b, 3d
    Size and text        :done, f7b, after f6f, 3d
    Zoom, pan and copies :done, f7c, after f7b, 4d
    section Design system
    Values in the menus  :done, f8a, after f7c, 2d
    Brands               :done, f8b, after f8a, 3d
    Check in the editor  :done, f8c, after f8b, 1d
    Start from nothing   :done, f8d, after f8c, 1d
    section Rust and jq79
    Core, exporters and server in Rust :done, f9a, after f8d, 22d
    Editor in jq79, and the change     :done, f9b, after f9a, 36d
    section Entities
    Projects and apps    :done, f10a, after f9b, 2d
    One address          :done, f10c, after f10a, 1d
    Users                :done, f10b, after f10c, 1d
    section Views
    Views                      :f11a, after f10b, 5d
    Map                        :f11b, after f11a, 6d
    Application without router :f11c, after f11b, 5d
    Static web                 :f11d, after f11b, 5d
    Routers and frameworks     :done, f11e, after f11c, 5d
    SSR                        :done, f11f, after f11d f11e, 5d
```

Durations are indicative and were not re-estimated after composition was added, which
affects phases 1, 2 and 4.

## Out of the MVP

Vectors, animated prototypes, importing existing code, and two people in the same component at once.

## Risks

- The format grows into a programming language.
- The visual editor takes most of the effort.
- Frameworks differ in slots, events, whitespace and scoped styles. The known
  differences are listed in `docs/format.md`, "Exporter obligations".
- Views bring logic. The limit is in [`views.md`](./views.md): what is not navigation or simple state is the user's code.
