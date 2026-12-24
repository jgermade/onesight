# Pages: designing the sections of a real site

Phase 6. The reference is `germade/igermade-web`: Astro 4, 10 views, 4 languages, texts in
`src/messages/<language>/**/*.yml`, one global stylesheet, images in `public/`.

## Decisions

- onesight designs the **sections** and exports them as `.astro` components. Routes,
  languages, SEO, the menu script and the contact form stay in the site's own code. The
  site migrates one section at a time.
- Texts stay in the site's YAML files. Editing one in the canvas writes there, and keeps
  comments and order. The language is chosen in the bar.
- A new prop type for text with inline markup, limited to `em`, `strong`, `br` and `a`.
  Any other tag is an error.
- New package: `export-astro`. New dependencies: `yaml` (runtime), `astro` (tests).
- Later: a simplified builder or CI integration, so that a change in the editor reaches
  the site without running the export by hand.

## What a trial showed

The hero of the site was written as a component, with the site's stylesheet as
`tokens.css`. Layout, colors and SVG render. What is missing:

| Gap | Effect today | Phase |
|---|---|---|
| Files in `public/` are not served | Images do not load | 6a |
| The canvas adds a margin around the component | A full-width section looks inset | 6a |
| `@import` of fonts from npm packages is not resolved | Fallback fonts | 6a |
| Texts are copied by hand into fixtures | Not the content of the site | 6b |
| `<em>` in a title | The markup shows as text | 6c |
| A color or delay per list item needs inline `style` | Not allowed; `:nth-child` in CSS replaces it | none |
| An icon by name needs raw SVG | Not possible; a `data-icon` attribute and CSS masks replace it | none |
| `href="{url}#{id}"` mixes text and data | An error; the site passes the finished URL | none |

## Phases

| Phase | Deliverable | Done when |
|---|---|---|
| 6a. Site settings (done) | `onesight.json` with the public directory and global styles; the canvas and the screenshots use them | The hero looks the same in the canvas and in the site |
| 6b. Content (done) | Where the texts are, in `onesight.json`; fixtures that refer to YAML keys, a language selector, editing texts in the canvas | Changing a text changes only that line of the `.yml` |
| 6c. Rich text (done) | The new type in `core`, the preview and all exporters | The title of the hero keeps its `<em>`, and unsafe tags are refused |
| 6d. Astro exporter (done) | `export-astro`, checked against the preview like the others | The examples and the hero match |
| 6e. Test bench (done) | The whole site of `igermade-web` in a local copy, with the code exported by the editor. It is for trying onesight on a real site and is not pushed | Every built page matches the current one in the 4 languages, at 3 widths |
| 6f. Responsive styles (done) | New `@media` rules from the style panel | A section is adapted to mobile without writing CSS |

6a to 6d do not touch `igermade-web`. 6e works on a copy and never pushes there.

## Risks

- The site uses Astro 4 and the tests will use the current version. The exported syntax
  must work in both; 6e checks it in the site itself.
- Astro marks every part of a selector, and onesight only the last. So `.fact + .fact`
  beats `.fact:nth-child(3)` in the site and not in the canvas. 6d keeps the CSS of
  onesight; in 6e, a section can look different where the site relied on it.
- The YAML files are also edited by hand. The same revision check as for components
  applies.
