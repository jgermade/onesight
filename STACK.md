# STACK.md

Project-specific rules. Generic rules live in [`AGENTS.md`](./AGENTS.md).

## What this is

A component-oriented design tool: a WYSIWYG editor and an MCP server over one
generic HTML-based component format, exportable to several frameworks.
The product and the repository are `1sight`. What has a name for other programs is still `onesight`: the command (`1sight` in npm), the crates, the image, the chart,
`onesight.json`, `.onesight/`, the variables and the marks in exported code. A crate, a service of Kubernetes or a variable cannot begin with a digit, and changing them would break what is installed.

- Current plan: the latest directory in [`ROADMAP/`](./ROADMAP/).
- Format specification: [`docs/format.md`](./docs/format.md).

## Status

Phases 0 (format), 1 (core), 2 (preview, Vue and React), 3 (operations and MCP) and 4
(editor) are complete. Phase 5 (Svelte and jq79 exporters) is done except for one
thing: in jq79, slots in a table need a version later than 0.9.2, not released yet. Of phase 6 (pages), 6a (site settings)
and 6b (content) are done. Phase 9 (everything in Rust and jq79) is complete, and so are
10a (projects with brands and apps), 10b (users) and 10c (one address).

## Stack

A Cargo workspace in `rust/` (tested with Rust 1.97) and npm workspaces in `packages/` (Node 22 or later, only to
build and test). The result is one program, `onesight`, with the editor inside. Components are files in the
repository; there is no remote backend.

- `rust/core` has no file system access: callers pass it text. `rust/export` has the exporters, `rust/server` is the
  program, and `rust/wasm` makes the core available to JavaScript. The dependencies are the ones that
  [`deploymatic`](https://github.com/jgermade/deploymatic) uses where both need the same.
- `packages/core` is that core in JavaScript: its types and a thin layer over the WebAssembly. `packages/render` shows a
  component in a page, and has the scripts that the program runs in Chromium. `packages/editor` is the editor, in
  jq79 and TypeScript with Vite.
- The accessibility checks come from `@a11y-checker/sdk`, a project of the same author. It, the font Onest and jq79 are bundled in the build.
- Vue, React, Svelte and Astro are only in the tests, which run the exported code in each one. The version of
  `playwright` is exact because each one needs its own build of Chromium.

## Commands

It needs the target `wasm32-unknown-unknown` and `wasm-bindgen-cli`, of the version in `rust/Cargo.lock`. In this order:

```sh
npm install
npm run core                         # rust/build.sh: the core in WebAssembly, which the rest needs
npm run check                        # type-check every package
npm run build                        # the editor and the scripts that go in the program
cd rust && cargo build --examples    # what the tests in JavaScript call
npm test                             # all tests
cd rust && cargo build --release     # rust/target/release/onesight
```

And inside `rust/`:

```sh
cargo clippy --all-targets   # no warnings
cargo fmt --check
cargo test
```

`setup.sh` installs a release, as a program, in Docker or in Kubernetes, and `tests/setup.test.ts` runs it with false commands. The workflow
`Release` makes one: it is started by hand on `main`, raises the version of `rust/Cargo.toml`, and publishes the programs, the
image, the chart and `setup.sh`. `docker build .` makes the image from the code.
The version in the code is the one of the last release. `npm/` has the packages for `npx 1sight`: `npm/pack.mjs` makes them from the archives of a
release, and `tests/npm.test.ts` tries them. They are published if the variable `PUBLISH_NPM` of the repository is `true`. `node rust/notices.mjs` collects the licenses of
what the program has inside. The chart is in `deploy/helm/onesight`; with Helm, check it with
`helm lint --strict deploy/helm/onesight -f deploy/helm/onesight/ci/full-values.yaml`, and with `minimal-values.yaml`.

The workflow `Check` runs all of this in each pull request and in `main`, and `Release` runs it first. If the pixels of a framework differ, it keeps the images as `parity-differences`.

`site/` is the landing page, made with 1sight: its design is in `site/design`, and `onesight site/design --editor` opens it. `npm run site` exports it and builds it with Astro in
`site/dist`. The workflow `Pages` publishes it from `main`, and again after a release, because until then the page says how to build the program. What 1sight writes there is not in git;
`home.code.ts`, `[...path].astro` and `landing.ts` are of the page.

A design has apps or, from before, views (see `docs/format.md`). Apps are in `rust/core/src/apps.rs`: each state is a component of the project called `<app>/<state>`, so the operations of a component work in it.
The exporters only know views, so `published` gives them the app that is exported as the design with views that it would be, and refuses what a view cannot do. `onesight <components directory> --to-apps [--app <name>]`
turns a design with views (`rust/core/src/turn.rs` and `rust/server/src/turning.rs`), with the components of its brand, and does nothing if the exported code would change. With several apps, `"app"` in `onesight.json`
says which one is exported.

`onesight create` (`rust/server/src/create.rs`) starts a project, or adds a design to one that is there. What it writes is in `rust/server/starter`. Without a terminal it asks nothing.
The versions that it asks for are the ones of `package.json`, and a test compares them. `onesight` alone opens the only design under the directory. In npm the package to install is `1sight`, with its command:
it depends on `onesight`, which has the launcher and one package for each system. The first version of a new package has to be published by a person: until then the job `npm-publish` fails after publishing the others.

Without `npm run build` the program compiles anyway, and says what it lacks when it is needed.
`rust/export/tests/expected` has the code that the exporters must write. After a change on purpose,
`UPDATE=1 cargo test -p onesight-export` writes it again: read the difference before the commit.

The files `*.html` of the editor are components of jq79. `npm run check` does not see their types yet, because
`jq79-check` is not published.
`tests/` needs Chromium: run `npx playwright install chromium` once if it is missing.
`tests/parity` writes the exported code to `.tmp/parity/`.

To use the MCP server from Claude Code, build it and register it with a components
directory:

```sh
claude mcp add onesight -- "$PWD/rust/target/release/onesight" "$PWD/examples"
```

To use the editor, start it and open the address that it prints. The same process has the
MCP server over HTTP:

```sh
rust/target/release/onesight examples --editor
claude mcp add --transport http onesight http://127.0.0.1:4310/mcp
```

With several apps, start the screen that has them all, from the directory above them:

```sh
rust/target/release/onesight ~/designs --home
```

- A **project** has one or more brands and one or more apps. It is a directory with `onesight.project.json`
  (`{ "name": "Acme" }`), or a repository with a design in it. Nothing in a project reads or uses what is
  outside it. What is in no project is shown as one with the name of the directory of the screen.
- A **brand** is a directory with `brand.json`. New ones go to `brands/` in the project.
- An **app** is a components directory: one with `onesight.json` or with components. New ones go to `apps/`. Its name is the
  `name` in that file or the one of the directory.

The screen creates the three. Each app and brand has its own editor and MCP server under the address of the screen: for
`norte/apps/web`, `http://127.0.0.1:4310/norte/apps/web/-/` and `…/-/mcp`. They open when something is asked to them. The logo of the editor goes back to it. A new name does not move the directory. Deleting moves it to
`.onesight/trash`, which is not in git, and "Undo" brings it back; a brand with apps, a project with
anything in it, or a directory with files that are not of the design, is not deleted.

For several people, in a server, the same screen with accounts:

```sh
rust/target/release/onesight ~/designs --serve --url https://design.example.com
```

- It listens where it did, so a proxy goes before it, with TLS and with the same `Host`. `--url` is the only address that it answers to, except
  `/healthz`. It is `https`, or `http://localhost:<port>` to try it.
- Without an administrator, it prints a code when it starts, valid for an hour, to make one and to set the mail server.
- To enter: a code by mail or a passkey. A session lasts 30 days.
- An administrator confirms again (`accounts/confirm.rs`) what outlasts the session, leaves somebody out or decides where the codes go: who is an administrator, deleting an
  account, the mail, the connection with GitHub and its accounts, how to confirm, updating, and for themselves a passkey or a new token. The other administrators get a mail. Leaving and deleting a token
  never ask, because they have to be immediate. `onesight <directory> --no-confirm` is for who cannot confirm.
- In each project, an **editor** changes everything in it, and an **owner** also its people and its name, and deletes it. An **administrator** creates the
  projects and is as an owner in all of them. What is in no project is only for administrators.
- A token is for the MCP servers of one project (`Authorization: Bearer …`), and can do what its person can at that moment.
- `.onesight/accounts.db` has the accounts, and also the password of the mail server: only its user can read it. The designs are not in it.
- Two people in the same component at once: the second one to save is told that it changed. The server makes no commits of the designs.
- Updates (`rust/server/src/updates`): the server says that there is a new version, and never changes itself. With `selfUpdate.enabled` in the chart it writes the version that it wants
  in a ConfigMap; `onesight updater`, another pod, starts a Job; and `onesight install-update`, in it, checks with `cosign` who signed the chart and runs `helm upgrade`. If the new
  version does not start, Helm goes back, and `backup.rs` brings back the accounts of before if they had changed.
  - `ONESIGHT_UPDATE_CHECK=off` does not look for versions, as in the tests. `ONESIGHT_RELEASES` and `ONESIGHT_KUBERNETES` change the addresses, for the tests, which have a false cluster.
- In Export, a design goes to GitHub as a pull request (`rust/server/src/github`, `accounts/github.rs`): the exported code and the images that it uses.
  - The server has one connection: an app of GitHub that an administrator makes in Settings. Its key makes tokens of an hour, for one repository. It is in `accounts.db`,
    and the browser never gets it back. The app is public, to be in several accounts and organizations, so **anybody can install it: only the accounts that an administrator
    lets in can be used**, by their id, as a name can be of somebody else later. The one that has the app is in from the beginning.
  - Each account is for the owners of some projects, who choose the repository of a design in Export. Administrators can choose any. What an owner chose stops when the
    project loses the account, and what an administrator chose does not.
  - Projects could give a token of their own before. The designs that have one go on until somebody changes them, and no new one is taken.
  - Editors can publish. Assistants too, with `publish` of MCP, if an owner allows it for that design (off at first).
  - It writes only in a branch `1sight/…` and never over what others did. It deletes only what it exported, and does not touch `*.code.ts`.
  - "Export" reads those files from the repository when the export has no directory. The ones that it begins go with the next pull request.
  - `ONESIGHT_GITHUB_API` changes the address of the API, for the tests. GitHub Enterprise is not supported.

In the code and in the MCP tools, `project` is what the core works with: one app with what it takes from its brand.

To see components as they will look in a site, put an `onesight.json` in the components
directory. All of it is optional, and only the fonts in it are exported:

```json
{ "public": "../public", "styles": ["../src/styles/global.css"], "margin": 0 }
```

- `public`: directory that the site serves at `/`. Only images, fonts, video and audio.
  The editor lists its images, and saves there the ones that the user adds. It never replaces a file.
- `styles`: global stylesheets, in order. `@import` also finds installed packages. Only
  plain CSS: nothing is compiled.
- `margin`: pixels around the component. 0 for sections as wide as the page.
- `fonts`: the fonts of the design, by family, each one with its files:
  `{ "Inter": [{ "src": "/fonts/inter-latin.woff2", "weight": "100 900", "unicodeRange": "U+0000-00FF" }] }`. Only `src` is needed, an address in `public`, and there are
  also `style`, `stretch` and `display`. 1sight checks each field and writes the `@font-face` (`rust/server/src/fonts.rs`), after the `styles`. Files for several
  alphabets need the same weight, style and stretch, or browsers use only one of them. The exported code has them
  in `fonts.css`, next to the components, and the site has to import it once. A `fonts.css` of the user is not changed.
- `content`: the YAML files with the texts, one directory per language, as in
  `{ "path": "../src/messages/{language}", "languages": ["es", "en"] }`. The first language
  is the default. Fixtures take texts from there: see `docs/format.md`. A double click on
  one in the canvas changes it in its file. What another language lacks is pending, and not an error: it is
  shown, and exported with a warning, in the first one. A new language has no files until something is translated.
- `export`: where to write the code for the site, as in `{ "astro": "../src/design" }`. It is
  written when the editor starts and after every change, of an agent too, so the site reloads with its own
  dev server. While the project has errors, the last code stays. The code of a deleted
  component is deleted too, and other files there are left alone.

The export of Astro can be a whole web, with a page for each view and language:

```json
{ "export": { "astro": { "to": "../src/design", "as": "web", "pages": "../src/pages" } } }
```

- Next to the components go `addresses.ts`, with `address('team', 'en')`, and `web.ts`, with the list of pages for `getStaticPaths`. A link to a view
  finds its address when the page is made, because it depends on the language.
- Languages are the ones of `content`. The first one has no code in its addresses, `/equipo/` and `/en/team/`, and with `"prefixFirst": true` it does.
  With `"endSlash": false` there is no slash at the end.
- `pages` writes `[...path].astro` there if there is none: the head, with the title, the description and the same page in other languages, and the view. From then on it is of the user.
- A page shows the default example of its view, with its texts in each language. What is not of the site is data of the user's code, in
  `team/team.code.ts` in the exported directory. 1sight never changes nor deletes that file, and writes at most its beginning when it is asked. Its types are next to it, in `team.types.ts`:

```ts
import type { Load, Pages } from './person.types'

/** Which pages there are, for an address with params. None: `() => []`. */
export const pages: Pages = async () => (await allPeople()).map(({ id }) => ({ id }))
/** The data that is not in the texts, when the site is built. `address` gives the one of any view. */
export const load: Load = async ({ params, language, address }) => ({ person: await personWith(params.id) })
```

- `head`, in the same file, gives a title and a description that depend on the data.
- `shared.code.ts`, in the exported directory, is for what several views need, such as the data of a header and a footer. Its `load` also takes the `view`, each view takes only what it has
  as a prop, and the code of the view goes after it. `alternates` is the same page in every language, for the links that change it.
- A link to the page where it is has `aria-current="page"`, unless the design gives it an `aria-current` of its own.
- `await page('not-found', 'en')`, of `web.ts`, gives a view with its data to a page of the user, such as `404.astro`.
- `state` and `on` of the views work in the page: a menu that opens, what is written in a field, or going to another page with it. The HTML says what depends on the state, and a small script,
  `live.client.ts`, does it. Only the pages with events have it, and there is no framework in them. What it cannot do: a list, a link to another view or the text of a `RichText` stay as they began.
- `on-escape` and `on-outside` are told by `away.ts`, which every export writes only if a component has them. It is the same file as `packages/render/src/away.ts`, and a test compares them.
- `mask.ts` is as `away.ts`: written only if a field has a `mask`, and the same file in `packages/render/src`. It arranges what is written before anybody hears of it, with the setter of the browser, because React would not see the change.
- A view can have code of its own in the design, `contact/contact.client.ts`, for the browser. It is exported with a mark, and it is the design that has it: a change in the site is lost.
  Its types are next to it. A handler takes the value of the event, if it has one, and what the page was showing (`state`), `set`, `language`, `element`, `form` and `event`:

```ts
import type { Handlers } from './contact.types'
export const on: Handlers = {
  send: async ({ form, set }) => {
    const { ok } = await fetch(import.meta.env.PUBLIC_MAIL_URL, { method: 'POST', body: new FormData(form!) })
    set(ok ? { isSent: true } : { isFailed: true })
  },
}
```

- The browser does not send a form whose event is in that code. The texts, such as the ones of an error, stay in the design, with their languages, and the code only changes the state.
  Everybody can read it, so it has no keys. An application does not take it, and the export says so. `load` and `pages` stay in `contact.code.ts`, of the site, so that nothing of them gets to the browser.
- The other events without an action go to the document as `onesight:<event>`, with `{ value, set }` in its `detail`, for a script of the site. The export says which ones there are.
  A form is sent by the browser unless that script calls `preventDefault()`.
- The export says which pages show an example, and which ones have no addresses yet.
- With `"render": "server"` (SSR) the pages are made when somebody asks for them, and not with the site. The site needs an [adapter](https://docs.astro.build/en/guides/on-demand-rendering/), and:
  - `load` also takes `request`, and `astro`, with its `cookies` and `locals`. `pages` is not needed: any `id` can be asked.
  - To send the user to another page, throw a `Response`: `throw Response.redirect(new URL(address('sign-in', language), request.url))`.
  - `throw new Response(null, { status: 404 })`, or an address of no view, shows the view `not-found` in its language, if there is one, with that status. Any other error is a 500 of Astro.
  - What is in a `RichText` goes to the page as HTML. Clean it before if somebody else wrote it. The other texts are always text.
  - A page that is the same for everybody can still be made with the site, in a file of the user, such as `src/pages/en/about.astro`, with `export const prerender = true` and
    `await page('about', 'en', {}, Astro)`.
  - `[...path].astro` changes with this setting only while it is as 1sight wrote it. If not, the export says what it needs.

The export of Vue, React or Svelte can be a whole application, with addresses or without them:

```json
{ "export": { "react": { "to": "../src/design", "as": "application", "router": "history" } } }
```

- The `App` that goes next to the components (`App.vue`, `App.tsx`, `App.svelte`) is all that the site needs to show. It needs Vite, for `import.meta.glob`. In React it is the default export.
- `navigation.ts` is the same in the three: `go('person', { id })`, `back()`, `restart('team')`, which leaves nothing to go back to, `speak('en')`, and `current()` with `subscribe()`, for the code of
  the user. Going back finds a view as it was. Each framework draws it with a small file, `links`.
- Without `router` there are no addresses. With `"history"` each view has the ones of `views.json`, in each language, as in a web, and the application follows the browser: back, forward,
  loading the page again and opening a link in another tab. `prefixFirst` and `endSlash` work here too; without saying it, there is no slash at the end.
  - The server has to answer every address with the same page, as any application of this kind needs.
  - An address of no view shows the view `not-found`, if there is one, and if not the first one. The params are read with their types, so `/users/two` is no address for a `number`.
  - A param that is an object cannot be in an address: pass its `id`, and ask for the rest in `load`.
- `"router": "vue-router"`, only for Vue, does the same inside Vue Router: `createRouter({ history: createWebHistory(import.meta.env.BASE_URL), routes: [...routes, ...yours] })`, with the `routes` of
  `router.ts`, and `<RouterView />` where the application goes. The guards and the other routes of the site keep working.
- What `views.json` says of an event is done there. The rest is the code of the user, in `<view>/<view>.code.ts`, with its types next to it. Each part is optional:

```ts
import type { Handlers, Load, Use } from './team.types'
/** Before the view is shown. It may be a promise. */
export const load: Load = async ({ params, language }) => ({ people: await allPeople() })
/** The events that the design does not say. `actions` has go, back, restart, speak, reload and set, which changes what is shown. */
export const on: Handlers = { find: async (text, { actions }) => actions.set({ people: await peopleWith(text) }) }
/** What only works inside a component: composables of Vue, which can return refs; hooks of React; or an object with getters of runes in Svelte. */
export const use: Use = () => ({ isOnline: useOnline() })
```

- While `load` works, a view shows its example `loading`, if it has one, or else the view before stays; and if it fails, its example `error`. The code also has `head`, and `shared.code.ts` works as in a web.
- The export says which events nothing hears and which data is only an example.

To write that code once, for example before the build of the site in CI:

```sh
rust/target/release/onesight examples --export
```

Paths are relative to that directory and cannot leave the project.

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
A text of the example, such as the one of each thing of a list, is changed there too, and only in that example.
"Values" in the inspector also has the texts that can be left out, such as the `current` of one link, and an empty one takes it away.

With nothing selected (the "Design" button), the inspector has the values of the design system:
colors, spaces, corners, text sizes, fonts, shadows and widths, sorted by what they are and what
their name says. They are the custom properties of `:root` in `tokens.css` and in the site's own
styles, and change where they are written; new ones go to `tokens.css`, or to the site's file if
only the site has values. The menus and the fields offer them.

Values and components are renamed and deleted with the pencil and the bin next to them. A new name is written
everywhere: the app, the styles of its site and, if it is of the brand, all of its apps. A value in
use is deleted by choosing another one for its place; a component that others use is not deleted.
Code that is not of 1sight is not changed: the form lists the files of the package that have the
name. "Undo" takes back the whole change, in every app.

Apps can share a brand: a directory with `brand.json` (`{ "name": "Acme" }`) and the same files
as a components directory, plus `images/`. An app names it in `onesight.json` (`"brand":
"../../brands/acme"`), or creates one or chooses one of its project in the "Design" panel. The
app goes over its brand: a value or a component with the same name wins, only there. What is of
the brand is written in the brand, so it changes in all of its apps. Sharing a component takes
with it the values and components that it needs. A new one can be made for the brand from the start, if it needs nothing of the app. The exported code of each app has everything,
and an image of the brand is copied to the site when it is used.

The editor has three modes, at the top: "Components", for the pieces; "Apps", for what has steps or sections, made of them (see `docs/format.md`); and "Export". It has no views: a design with them only
shows a button that turns it into an app, as `--to-apps` does, in one step that can be undone (`/api/turn`).

"Components", again or with "All" in the trail, shows every component on the canvas with its own size (`BoardView.html`) and how many use it, and a click opens it. Its panel says who uses it, and makes it an app (`turnIntoApp`).
"Apps" opens the hierarchy (`AppsView.html`, `hierarchyOf` in `apps.ts`): each app under the state of another one where it is, in all of its places, and apart the ones that are in none. The flag is the one that is exported, and "Export" chooses it if there are several.
Opening an app shows the map of its states. Pulling from the point of an event to a state connects them, and to an empty place makes a new state. From the point of a state, it asks which event. The two ends of what a state asks for, done and failed, are points too, and an app that is inside is a row that opens its own map.
What is in most of the states, such as the header, tells its links once in a card of its own, the events that only change something are folded, and the arrows back are only shown for the state under the pointer or chosen (`mapOf` and `arrowsOf` in `flow.ts`). What nothing takes to from the first state is marked, and counted at the top.
The panel of an app has what it needs, keeps, asks for and tells. The one of a state has its title, its description and its address, which can be one for each language, what it asks for, what its events do and where its props come from.

A new state can start inside a component that others go inside, which is how states share a header and a menu; the icon of a diamond with a cross marks those components. "Inside", in the panel of a state, puts one that is already made in a component like that, around any other, and takes it out. The flag is the first state of the app. Going into a component from a state does not change the mode.
"Go to" or "It does", in the panel of an element, connects it: a link gets `state`, and a button an event of the state. A component or an app inserted in a state brings the props that it needs, with its example, and its events. "Try" goes through the app and the ones inside, with the examples as data and a button for each end of what is asked for: the user's code does not run, and nothing is saved.
An app that is inside starts again when somebody comes back to where it is.

"Export" says what the design becomes and where it goes: the frameworks of `export`, in `onesight.json`, and whether each one gets the components, a web or an application.
An export without `to` is written nowhere: it is downloaded as a `.zip`, with the images that it uses, or published in GitHub. "What is left to code", in it, has
only the states that need something of the user's code: the data that only has an example and the events that nothing hears. "Write it here" opens the code of the state, which is kept with the design (`setCode`, an operation as the others, also for an assistant). For the rest, it says in which file of the site it goes. "Start its code" writes the first
version of a file of code, once. While it keeps the comment of its first line, the export still counts the state as one without code.
In the MCP server, `read_content` also says which components of the project can show each part of the texts, with the same rules as the editor
(`rust/core/src/fitting.rs`). `read_exports` says what "Export" does and `set_export` changes it, with the same checks. A change can be undone in the editor. Starting a file of code is only in the editor.
The code is written in Monaco, the editor of VS Code (`monaco.ts`), which knows the types of the state: `/api/types` gives them, as an export would write them. It is a file apart, loaded when the code is opened,
over a plain field that has the text. On a touch screen, or if it does not arrive, that field is the editor. It has no other language.
The large files of the build are only kept with gzip, in the program too, and are sent so. The ones in `/assets/` change their name with their content, so a browser keeps them.
`add_file` brings an image, a font, a video or a sound. A message is small, so it gives an address (`rust/server/src/uploads.rs`) to send the file with `curl`: it is for one
file, for ten minutes, and it is the only thing that `--serve` takes without a session or a token. A token there is not read, because some programs send it to every address.
`read_site` gives the fonts and the margin, and `set_font` and `set_margin` change them in `onesight.json`. A change can be undone in the editor, which has no panel for them yet.

"Data" in the inspector says where what an element shows comes from: a text, an attribute, a list to repeat or a condition
is connected to a property, to a text of the site or to something new, which is created with its type and its example.
Writing `{name}` creates the property too. What is inserted brings the data that it lacks, and HTML or an SVG can be
pasted on the canvas. "Another rule…" styles what cannot be selected, such as `.card:hover`, and takes whole rules,
one or many, with their `@media` and `@keyframes`.

The + of the bar next to the selected element, or `A`, adds things one after another: the data of the component, elements, texts of the
site and components, found by name or by what they say. Data goes in drawn and connected (`adding.ts`): a title is a heading,
a list is repeated, and a part of the texts has all that it says. A name that does not exist yet is a new text.
The components of the project that take a data, or each one of a list, are offered with it (`fitting.ts`), and go first where they already do in others.
They are also offered for what is inside a part of the texts, with elements for the rest: nothing is left out without saying so.

The panels at the sides fold to a narrow strip, remembered in the browser. The left one keeps the icons to insert, without the list and the nodes.

A light bar next to the selected element (`W` opens it) has one button for each thing:
background, color, type, space, border, corners, shadow, opacity and, if it has children, how they are
placed: rows, columns, a grid and their alignment.
Each icon shows what the element has now. Pointing at an option previews it and a click saves
it; the colors and shadows offered are the custom properties of the project and the site.
"Only this one" gives the element a class of its own when its rule is shared.

"Language", at the top, changes the language of the canvas and says how many texts each one has to translate. They are shown in the first language
and underlined. While one is written, in the canvas or in the panel, the original is next to it. The arrow goes to the next one, as Tab does after writing, and the list has them all, with a field
for each. "Add a language…" is in the same dropdown. "Translate this text" moves what is written in a component to the files of texts, and
connects it through everything that uses the component, up to the views. In the MCP server: `read_pending`, `translate`, `add_language` and `make_translatable`.

A dialog is a `<dialog class="window">` with a `header`, always at the same height, and `openDialog` of `dialog.ts` opens it: a click out of it closes it, and it goes when its animation ends. `CloseButton.html` is its X.
Every list to choose from in the editor is `PickOne.html`, which draws its options with `<selectedcontent>` and is a normal `<select>` where the browser does not know it.

"Chart" in "Insert" draws the first list of numbers that the component has, or takes one as an example. Its panel has the kind, which data it
shows, its series with their colors, its axes, from where to where, and its name. The first axis also gives the chart the padding that its texts need.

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
after each change, and a click on a problem goes to its element. It needs Chromium,
like the tool. Before, it lists what is still as it was inserted, here and in the components inside: the text
of a new element ("Heading"), a link to `#`, an image that is missing, and a prop whose text is only its name
(`crumb="crumb"`). The button counts them. A text that is right can be the same as a name, so it is something to look at.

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
`screenshot`, `check_accessibility` and the pictures of `show_images` need Chromium: the one of `ONESIGHT_BROWSER`, the one of Playwright or one
that is installed. The program drives it itself, and the pages have no network access.

The verification commands are `check`, `build` and `test`, and the ones of `rust/`.

## Boundaries

| Package | Responsibility | May depend on |
|---|---|---|
| `rust/core` | Parser, AST, validation, serializer, model, scoped CSS, operations | nothing in the repo |
| `rust/export` | Model → code of each framework | `rust/core` |
| `rust/wasm` | The core for JavaScript. The exporters only for the tests | `rust/core`, `rust/export` |
| `rust/server` | Command line, HTTP and MCP, and the only file system access | `rust/core`, `rust/export`, the build of `render` and `editor` |
| `packages/core` | Types, and calls to `rust/wasm`. No rule of the format is written again here | `rust/wasm` |
| `packages/render` | Model + fixtures → DOM | `packages/core` |
| `packages/editor` | Iframe canvas, selection layer, panels | `packages/core`, `packages/render` |

Ask before: adding a dependency, adding syntax to the format, or adding a package.

## Invariants

1. The editor and the MCP server modify documents **only** through `core` operations.
2. `parse → serialize` is byte-identical for an unmodified document.
3. The parser never applies HTML nesting rules (`<slot>` inside `<table>` stays there).
4. Exported code is never edited by hand; export is one-way.
5. The format has no free JavaScript: property paths and negation only.
6. The HTTP server listens on `127.0.0.1` only, and rejects any other `Host` or `Origin`. In the image of Docker it
   listens on every address of the container, because Docker publishes the port, and rejects the same.
   With `--serve` the only `Host` and `Origin` are the ones of `--url`, and nothing is answered without a session or a token, except the page to enter,
   `/healthz` and the addresses that `add_file` gives, which nobody can guess and take one file.

## Git

- Never commit directly to `main`; work on a branch.
- Open a pull request only when asked.
- Small commits, imperative subject line.
