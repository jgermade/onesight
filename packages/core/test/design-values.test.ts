import { describe, expect, it } from 'vitest'
import { countUses, designValues, setDesignValue } from '../src/index.js'

const css = `/* Brand */
:root {
  --color-text: #111; /* ink */
  --color-accent: blue;

  /* Spaces */
  --space-1: 4px;
  --space-2: 8px;
}
[data-theme='dark'] { --color-text: #eee; }
@media (width < 600px) { :root { --space-2: 6px; } }
`

describe('the values of a design system', () => {
  it('are the ones of the whole document, for every width', () => {
    expect(designValues(css)).toEqual([
      { name: '--color-text', value: '#111' }, { name: '--color-accent', value: 'blue' },
      { name: '--space-1', value: '4px' }, { name: '--space-2', value: '8px' },
    ])
  })

  it('change in their place, and nothing else does', () => {
    expect(setDesignValue(css, '--color-text', '#222')).toBe(css.replace('#111', '#222'))
    expect(setDesignValue(css, '--space-2', '10px')).toBe(css.replace('8px', '10px'))
    expect(setDesignValue(css, '--color-accent', null)).toBe(css.replace('\n  --color-accent: blue;', ''))
    expect(setDesignValue(css, '--nope', null)).toBe(css)
  })

  it('go next to the ones like them', () => {
    expect(setDesignValue(css, '--color-danger', 'red')).toBe(css.replace('blue;\n', 'blue;\n  --color-danger: red;\n'))
    expect(setDesignValue(css, '--space-3', '12px')).toBe(css.replace('8px;\n', '8px;\n  --space-3: 12px;\n'))
    expect(setDesignValue(css, '--radius', '6px')).toBe(css.replace('8px;\n', '8px;\n  --radius: 6px;\n'))
    expect(setDesignValue('', '--radius', '6px')).toBe(':root {\n  --radius: 6px;\n}\n')
    expect(setDesignValue('a { top: 0 }', '--radius', '6px')).toBe('a { top: 0 }\n\n:root {\n  --radius: 6px;\n}\n')
  })

  it('refuse what is not a name or would break the text', () => {
    expect(() => setDesignValue(css, 'color', 'red')).toThrow('two hyphens')
    expect(() => setDesignValue(css, '--a b', 'red')).toThrow('two hyphens')
    expect(() => setDesignValue(css, '--space-1', '')).toThrow('needs a value')
    for (const value of ['red; } a { top: 0', 'red; --other: 1', '"open', '/* open']) {
      expect(() => setDesignValue(css, '--space-1', value)).toThrow()
    }
  })

  it('are counted where they are used', () => {
    expect(countUses('a { color: var(--ink); top: var( --ink , 1px); left: var(--ink-2) }', '--ink')).toBe(2)
  })
})
