# STACK.md

Project-specific rules. Generic rules live in [`AGENTS.md`](./AGENTS.md).

## What this is

A component-oriented design tool: a WYSIWYG editor and an MCP server over one
generic HTML-based component format, exportable to several frameworks.
The product name is pending; `onesight` is the repository name.

- Current plan: the latest directory in [`ROADMAP/`](./ROADMAP/).
- Format specification: [`docs/format.md`](./docs/format.md).

## Status

Phase 0 (format) is complete. There is no code, no package manifest and no toolchain yet.

## Stack (proposed, not confirmed)

TypeScript monorepo; editor in Vue + Vite; components stored as files in the
repository, no backend. Do not scaffold any of it until it is confirmed in `RECORD/`.

## Commands

None yet, so there are no verification commands to run. Phase 1 must add the
install, type-check, test and build commands here in the change that introduces them.

## Boundaries

| Package | Responsibility | May depend on |
|---|---|---|
| `core` | Parser, AST, validation, serializer, operations | nothing in the repo |
| `render` | AST + fixtures → DOM | `core` |
| `export-vue`, `export-react` | AST → code | `core` |
| `editor` | Iframe canvas, selection layer, panels | `core`, `render`, exporters |
| `mcp` | Tools over `core` | `core`, `render`, exporters |

Ask before: adding a dependency, adding syntax to the format, or adding a package.

## Invariants

1. The editor and the MCP server modify documents **only** through `core` operations.
2. `parse → serialize` is byte-identical for an unmodified document.
3. The parser never applies HTML nesting rules (`<slot>` inside `<table>` stays there).
4. Exported code is never edited by hand; export is one-way.
5. The format has no free JavaScript: property paths and negation only.

## Git

- Never commit directly to `main`; work on a branch.
- Open a pull request only when asked.
- Small commits, imperative subject line.
