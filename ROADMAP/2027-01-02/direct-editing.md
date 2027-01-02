# Direct editing in the canvas

Phase 7. The references are Shapr3D (an arrow on the thing itself, with its value beside it
and a field to type it) and the modifier keys of `jgermade/spriteman` (a key held is a tool
borrowed, and a corner of the screen says what each one does).

## Phases

| Phase | Deliverable | Done when |
|---|---|---|
| 7a. Box (done) | Handles for radius, padding and gap; typing; Shift, Ctrl and Alt | A button is adjusted without going to the panel |
| 7a. Quick menu (done) | Background, text, border and effects next to the element, with a preview on hover | A card is styled without going to the panel |
| 7a. Whole pages (done) | Texts of nested sections in place, going into a section and back, duplicating, moving and deleting next to the element, items of lists in every language | The home page of the site is edited without leaving the canvas |
| 7b. Size and text (done) | Handles for width, height, font size and line height | The hero of the site is adjusted without going to the panel |
| 7c. Canvas (done) | Space pans and Ctrl+Space zooms; Shift+click selects the container; Ctrl+drag copies; Alt measures distances | A section is composed without going to the tree |

6f (responsive styles) can use the same handles to write in the `@media` rule of the width
on screen.

```mermaid
gantt
    title Direct editing
    dateFormat YYYY-MM-DD
    Box handles          :done, a, 2027-04-05, 3d
    Quick menu           :done, m, after a, 2d
    Size and text        :done, b, after m, 3d
    Zoom, pan and copies :done, c, after b, 4d
```

The order with phase 6 is in [`overview.md`](./overview.md).

## Risks

- A value belongs to a rule, and a rule may be for many elements. Each handle says which
  rule it changes and how many nodes have it.
- Too many handles hide the design. Only one radius is shown, and the rest with Shift.
- Browsers and systems keep some keys: on a Mac, Ctrl and a click is the right button (Cmd
  is used instead), and some Linux desktops move the window with Alt.
