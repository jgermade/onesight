# Component editor with MCP: plan

Name pending.

## Vision

A component-oriented design tool with a WYSIWYG editor and an MCP server that
exports to several frameworks.

## Decisions

- Component-oriented, with MCP and a good WYSIWYG editor.
- Own generic format: HTML with markup for slots, conditionals, lists and events.
- Exportable to React, Vue, Svelte and jq79.
- Version 1 includes composition: a component can use other components.
- Data types live in one shared `types.ts`; slots have no per-item or "is filled" support.
- The format is the single source of truth; export is one-way.
- Vue and React are the first exporters.
- Files inside the repository, no backend.
- TypeScript monorepo with npm workspaces and Vitest; editor in Vue + Vite.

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
```

Durations are indicative and were not re-estimated after composition was added, which
affects phases 1, 2 and 4.

## Out of the MVP

Vectors, prototyping, multi-user, importing existing code.

## Risks

- The format grows into a programming language.
- The visual editor takes most of the effort.
- Frameworks differ in slots, events, whitespace and scoped styles. The known
  differences are listed in `docs/format.md`, "Exporter obligations".
