# Design system: values, brands and starting from nothing

Phase 8. How each part works is in [`STACK.md`](../../STACK.md).

| Phase | Deliverable | Done when |
|---|---|---|
| 8a. Values (done) | Colors, spaces, corners, sizes, fonts and shadows are defined in the editor, and its menus offer them | A card is styled only with values of the design |
| 8b. Brands (first step done) | Projects next to each other share the values, logos and components of a brand | A change in the brand is seen in two projects |
| 8c. Check (done) | What `@a11y-checker` finds is shown in the editor, on the element that has it | A contrast problem is found and fixed without leaving the canvas |
| 8d. From nothing (done) | An empty directory asks for the first component and gives usual values | A page with a styled hero is made with the interface only |
| 8e. First screen (done) | Every brand with its projects, to create and open them | From an empty directory to a project of a brand without a terminal |
| 8f. Texts with blocks (done) | `RichBlocks`, for articles and legal pages, edited in the canvas | The legal pages of the site are edited in place |
| 8g. Names (done) | Values, components, projects and brands are renamed and deleted | A value of a brand has another name in all of its projects, and one "Undo" takes it back |

```mermaid
gantt
    title Design system
    dateFormat YYYY-MM-DD
    Values in the menus :done, a, 2027-04-20, 2d
    Brands, first step  :done, b, after a, 3d
    Check in the editor :done, c, after b, 1d
    Start from nothing  :done, d, after c, 1d
    Texts with blocks   :done, f, after d, 1d
    First screen        :done, e, after f, 1d
    Rename and delete   :done, g, after e, 1d
```

## To be decided

- Whether a brand can live in its own repository or package, and not only next to its projects.
- Leaving a brand, with a copy of what the project uses of it.
- Renaming and deleting through MCP, which only the editor does.
- Whether to warn about SEO while designing (title, headings, texts of images).
