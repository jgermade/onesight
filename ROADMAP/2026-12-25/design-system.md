# Design system: values, brands and starting from nothing

Phase 8. How each part works is in [`STACK.md`](../../STACK.md).

| Phase | Deliverable | Done when |
|---|---|---|
| 8a. Values (done) | Colors, spaces, corners, sizes, fonts and shadows are defined in the editor, and its menus offer them | A card is styled only with values of the design |
| 8b. Brands (first step done) | Projects next to each other share the values, logos and components of a brand | A change in the brand is seen in two projects |
| 8c. Check (done) | What `@a11y-checker` finds is shown in the editor, on the element that has it | A contrast problem is found and fixed without leaving the canvas |
| 8d. From nothing (done) | An empty directory asks for the first component and gives usual values | A page with a styled hero is made with the interface only |

```mermaid
gantt
    title Design system
    dateFormat YYYY-MM-DD
    Values in the menus :done, a, 2027-04-20, 2d
    Brands, first step  :done, b, after a, 3d
    Check in the editor :done, c, after b, 1d
    Start from nothing  :done, d, after c, 1d
```

## To be decided

- Whether a brand can live in its own repository or package, and not only next to its projects.
- A first screen with every brand and project.
- Renaming a value everywhere, and leaving a brand.
- Texts with blocks (`p`, `ul`, `h2`) in the YAML of a site, such as the legal pages. They need a
  new type in the format, as `RichText` only takes marks inside a line.
- Whether to warn about SEO while designing (title, headings, texts of images).
