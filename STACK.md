# STACK.md

Project-specific rules. Generic rules live in [`AGENTS.md`](./AGENTS.md).

## What this is

A component-oriented design tool: a WYSIWYG editor and an MCP server over one
generic HTML-based component format, exportable to several frameworks.
The product name is pending; `onesight` is the repository name.

- Current plan: the latest directory in [`ROADMAP/`](./ROADMAP/).
- Format specification: [`docs/format.md`](./docs/format.md).

## Status

Phases 0 (format), 1 (core), 2 (preview, Vue and React), 3 (operations and MCP) and 4
(editor) are complete. Phase 5 (Svelte and jq79 exporters) is done except for one
thing: in jq79, slots in a table need a version later than 0.9.2, not released yet. Of phase 6 (pages), 6a (site settings)
and 6b (content) are done.

## Stack

TypeScript monorepo with npm workspaces, Vitest for tests, Node 22 or later. The editor
uses Vue + Vite. Components are files in the repository; there is no remote backend.

`core` has no file system access: callers pass it text. Its only runtime dependencies are
`postcss` and `postcss-selector-parser`; `render` and the exporters only depend on `core`.
`mcp` also depends on `@modelcontextprotocol/sdk`, `yaml`, `zod` and `playwright`. The version of
`playwright` is exact because each one needs its own build of Chromium. Its accessibility
checks come from `@a11y-checker/sdk`, a project of the same author, bundled in the build.
`editor` is a static page that `mcp` serves; its dependencies, and the font Onest, are bundled in the build.
Vue, React, Svelte, jq79, Vite and Playwright are development dependencies of the root.

`rust/` has the stack that will take the place of this one: see `rust-and-jq79.md` in the current
plan. Until then a fix goes in both. `rust/core` is `core` in Rust, `rust/export` has the exporters,
`rust/wasm` makes both available to JavaScript, and `rust/server` is `mcp`: one program, `onesight`,
with the options of the one in Node and the editor inside.

## Commands

```sh
npm install
npm run check   # type-check every package
npm test        # all tests
npm run build   # packages/*/dist
```

For the stack in Rust (tested with Rust 1.97, with the target `wasm32-unknown-unknown`, and
`wasm-bindgen-cli` of the version in `rust/Cargo.lock`), inside `rust/`:

```sh
cargo clippy --all-targets   # no warnings
cargo fmt --check
cargo test
./build.sh                   # rust/target/js, for the tests in JavaScript
```

After `build.sh`, `ONESIGHT_CORE=rust npx vitest run packages tests/parity` runs the same tests on that
core and its exporters, and `tests/cores` compares both stacks (`SEED` and `ROUNDS` change its input, and
`PROJECT` is another directory of components for the exporters).

```sh
npm run build                             # the editor and the scripts that go in the program
cd rust && cargo build --release          # rust/target/release/onesight
cd rust && cargo build --examples         # what the tests in JavaScript call
ONESIGHT_SERVER=rust npx vitest run packages/mcp tests/editor
```

The last one runs the same tests on the server in Rust. It drives Chromium itself: the one of
`ONESIGHT_BROWSER`, the one of Playwright or one that is installed. Without `npm run build` it compiles
anyway, and says what it lacks when it is needed.

The editor is also written in jq79, in `packages/editor` too (`*.html` in `src/`, next to the `*.vue`), and it is
the one that stays. `ONESIGHT_EDITOR=jq79` builds it in place of the one in Vue, and works for the tests as well. A
change goes to both until the one in Vue is deleted. `./state` is `state.ts` for Vue and `state.jq79.ts` for jq79; the other modules are shared.

```bash
ONESIGHT_EDITOR=jq79 npx vitest run tests/editor
```

Packages declare an `onesight-source` export condition, so checks and tests need no build.
`vue-tsgo` checks the `.vue` files, because `vue-tsc` does not work with TypeScript 7. It
does not check assignments inside template events (`@select="selected = 5"`): call a
function there instead.
`tests/` needs Chromium: run `npx playwright install chromium` once if it is missing.
`tests/parity` writes the exported code to `.tmp/parity/`.

To use the MCP server from Claude Code, build it and register it with a components
directory:

```sh
claude mcp add onesight -- node "$PWD/packages/mcp/dist/cli.js" "$PWD/examples"
```

To use the editor, start it and open the address that it prints. The same process has the
MCP server over HTTP:

```sh
node packages/mcp/dist/cli.js examples --editor
claude mcp add --transport http onesight http://127.0.0.1:4310/mcp
```

With several projects, start the screen that has them all, from the directory above them:

```sh
node packages/mcp/dist/cli.js ~/designs --home
```

It shows each brand with its projects, creates both, and opens each one in its own editor and port (the
ones after its own, with an MCP server in each). The logo of the editor goes back to it. A project is
a directory with `onesight.json` or with components; its name is the `name` in that file or the one of the
directory. A project only reads inside its repository: with brands and no repository, it
writes `onesight.workspace.json` in that directory, which says that its projects may reach all of it.
A new name for a project or a brand does not move its directory. Deleting one moves it to `.onesight/trash`,
which is not in git, and "Undo" brings it back; a brand with projects, or a directory with
files that are not of the design, is not deleted.

To see components as they will look in a site, put an `onesight.json` in the components
directory. All of it is optional, and nothing in it is exported:

```json
{ "public": "../public", "styles": ["../src/styles/global.css"], "margin": 0 }
```

- `public`: directory that the site serves at `/`. Only images, fonts, video and audio.
  The editor lists its images, and saves there the ones that the user adds. It never replaces a file.
- `styles`: global stylesheets, in order. `@import` also finds installed packages. Only
  plain CSS: nothing is compiled.
- `margin`: pixels around the component. 0 for sections as wide as the page.
- `content`: the YAML files with the texts, one directory per language, as in
  `{ "path": "../src/messages/{language}", "languages": ["es", "en"] }`. The first language
  is the default. Fixtures take texts from there: see `docs/format.md`. A double click on
  one in the canvas changes it in its file.
- `export`: where to write the code for the site, as in `{ "astro": "../src/design" }`. It is
  written when the editor starts and after every change, so the site reloads with its own
  dev server. While the project has errors, the last code stays. The code of a deleted
  component is deleted too, and other files there are left alone.

To write that code once, for example before the build of the site in CI:

```sh
node packages/mcp/dist/cli.js examples --export
```

Paths are relative to that directory and cannot leave the repository.

In the editor, the selected element has handles for its radius, its padding, the gap between
its children, its width and height (the bars on the edges), and its font size (the A) and line
height. Pull one, or click it (or focus it and type) to write any CSS value:

| Key held | Radius | Padding | Gap |
|---|---|---|---|
| none | the four corners | that side | both directions |
| Shift | only that corner | the four sides | only that direction |
| Ctrl or Cmd | with Shift, also the opposite corner | also the opposite side | |
| Alt | any size, without snapping to the custom properties | same | same |

Double click a text to change it in place, or press Enter with its element selected: one that is
written in the component, or one of the site, also when it is inside the sections of a page. In a `RichText`, Ctrl+B, Ctrl+I and
Ctrl+K (or the tools above it) set strong, emphasis and link, and Shift+Enter breaks the line.
A `RichBlocks` also has tools for paragraphs, headings, lists and quotes. There, Enter starts another
paragraph or item, Tab puts an item inside the one before, what is pasted is cleaned, and Escape
or Ctrl+Enter ends and saves.

With nothing selected (the "Design" button), the inspector has the values of the design system:
colors, spaces, corners, text sizes, fonts, shadows and widths, sorted by what they are and what
their name says. They are the custom properties of `:root` in `tokens.css` and in the site's own
styles, and change where they are written; new ones go to `tokens.css`, or to the site's file if
only the site has values. The menus and the fields offer them.

Values and components are renamed and deleted with the pencil and the bin next to them. A new name is written
everywhere: the project, the styles of its site and, if it is of the brand, all of its projects. A value in
use is deleted by choosing another one for its place; a component that others use is not deleted.
Code that is not of onesight is not changed: the form lists the files of the package that have the
name. "Undo" takes back the whole change, in every project.

Projects can share a brand: a directory with `brand.json` (`{ "name": "Acme" }`) and the same files
as a components directory, plus `images/`. A project names it in `onesight.json` (`"brand":
"../../brands/acme"`), or creates one or chooses one of the repository in the "Design" panel. The
project goes over its brand: a value or a component with the same name wins, only there. What is of
the brand is written in the brand, so it changes in all of its projects. Sharing a component takes
with it the values and components that it needs. The exported code of each project has everything,
and an image of the brand is copied to the site when it is used.

A light bar next to the selected element (`W` opens it) has one button for each thing:
background, color, type, space, border, corners, shadow, opacity and, if it has children, how they are
placed: rows, columns, a grid and their alignment.
Each icon shows what the element has now. Pointing at an option previews it and a click saves
it; the colors and shadows offered are the custom properties of the project and the site.
"Only this one" gives the element a class of its own when its rule is shared.

A double click on an image, or "Change image" in the same bar, shows the images of the site
(it needs `public` in `onesight.json`). `photo-sm.webp` and `photo-lg.webp` are one image with two
sizes: choosing it writes `src`, `srcset`, `width` and `height`, in the component or in the data
that they come from, and there in every language that shows the same image. A file can be added in
that dialog, or dropped on the canvas: over an image it replaces it, and elsewhere it is inserted. A
photo of more than 300 KB is saved as WebP, 800 and 1600 pixels wide at most.

"Decoration" adds a bar, a layer behind, a dot or a line to the element, as a `::before` or
`::after`, which then can be changed, placed, sized and removed from the same bar.
The border can be changed in one side, and the corners one by one.

"Check" runs the accessibility check of the `check_accessibility` tool with every example, again
after each change, and a click on a problem goes to its element. It needs the browser of
Playwright, like the tool.

The background can also have an image of the site, with how it fills the element and from where,
or a gradient. In the bar of the gradient, a click adds a color, pulling moves it, and Delete
removes it. A background with several layers is changed as text.
A photo can have a shade over it, even or from one side, so that its text can be read.

If the styles add a `::before` or `::after` to the element, the bar has a button for each one:
the menu then changes that box and not the element.

The same bar duplicates (Ctrl+D), moves (Alt and an arrow) and deletes (Delete) the element.
If it was picked in the canvas and is an item of a list, they change the list: in its YAML
file in every language, or in the fixture. The copy gets an `id` of its own.

A double click on a section, away from its texts, goes into its component. Escape, or the
names at the top, go back to where the user was.

With the canvas at the width of a phone or a tablet, style changes (panel, handles and quick
menu) are only for screens up to that size: they go in an `@media` rule, with the step that the
component already uses if it has one. "Every width", next to the widths, changes the plain rule.

In the canvas:

| Action | Result |
|---|---|
| Space and drag, or the middle button | Moves the canvas |
| Ctrl and the wheel, or a pinch | Zooms at the pointer |
| Ctrl+Space and a click or a drag | Zooms in (with Alt, out), or as far as the drag goes |
| Shift and click | Selects the container, one more each time |
| Ctrl and drag (Alt on a Mac) | Copies the element |
| Alt and point at another element | Shows how far it is from the selected one |

"Desktop" is 1280 pixels wide, with the zoom that fits. A click on the percentage goes between
the real size and that one.

A size written with `clamp()`, `min()` or `max()` still follows the screen after pulling it: only
the part that decides it at this width changes.

With the focus on a handle, the arrows change it by 1 and Page Up and Page Down by 10.

With `--out <directory>` the `export` tool writes there; without it, it returns the code.
`screenshot` and `check_accessibility` need Chromium (`npx playwright install chromium`) and
have no network access.

The verification commands are `check`, `test` and `build`, and the ones of `rust/` when it changes.

## Boundaries

| Package | Responsibility | May depend on |
|---|---|---|
| `core` | Parser, AST, validation, serializer, model, scoped CSS, operations | nothing in the repo |
| `render` | AST + fixtures → DOM | `core` |
| `export-vue`, `export-react`, `export-svelte`, `export-jq79`, `export-astro` | AST → code | `core` |
| `editor` | Iframe canvas, selection layer, panels | `core`, `render`, exporters |
| `mcp` | Tools over `core`, and the only file system access | `core`, `render`, exporters, the built `editor` |

In `rust/`, `core` depends on nothing in the repo, `export` on `core`, and `wasm` and `server` on both. Only `server` has file system access. Its dependencies are the ones
that [`deploymatic`](https://github.com/jgermade/deploymatic) uses where both need the same.

Ask before: adding a dependency, adding syntax to the format, or adding a package.

## Invariants

1. The editor and the MCP server modify documents **only** through `core` operations.
2. `parse → serialize` is byte-identical for an unmodified document.
3. The parser never applies HTML nesting rules (`<slot>` inside `<table>` stays there).
4. Exported code is never edited by hand; export is one-way.
5. The format has no free JavaScript: property paths and negation only.
6. The HTTP server listens on `127.0.0.1` only, and rejects any other `Host` or `Origin`.

## Git

- Never commit directly to `main`; work on a branch.
- Open a pull request only when asked.
- Small commits, imperative subject line.
