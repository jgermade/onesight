import { expect, it } from 'vitest'
import { styleRules } from '../src/index.js'

it('lists the rules that setStyle can change', () => {
  const css = `.a,\n.b { color: red; }
.c { gap: 1px }
@media  (width < 600px) { .c { gap: 2px !important } }
@keyframes spin { from { top: 0 } }
@supports (gap: 1px) { .d { gap: 1px } }
.c { margin: 0; margin: 1px }`
  expect(styleRules(css).map(({ declarations, ...rule }) => ({ ...rule, declarations: Object.fromEntries(declarations) }))).toEqual([
    { selector: '.a, .b', declarations: { color: 'red' } },
    { selector: '.c', media: '(width < 600px)', declarations: { gap: '2px !important' } },
    { selector: '.c', declarations: { margin: '1px' } },
  ])
})
