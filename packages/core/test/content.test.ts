import { describe, expect, it } from 'vitest'
import type { ProjectSource } from '../src/index.js'
import { readFixtures, resolveFixture, sourceOf, validateProject } from '../src/index.js'

const facts = [{ label: 'Años', value: '20' }]
function project(props: unknown, en: unknown = { title: 'Hello', facts }): ProjectSource {
  return {
    types: 'export interface Fact { label: string; value: string }', tokens: '',
    components: { 'a-hero': {
      html: '<template component="a-hero" props="title: string; facts: Fact[]"><p>{title}</p></template>', css: '',
      fixtures: JSON.stringify({ default: { props } }),
    } },
    content: { languages: ['es', 'en'], files: { es: { 'Hero.yml': { title: 'Hola', facts } }, en: { 'Hero.yml': en } } },
  }
}
const problems = (source: ProjectSource): string[] => validateProject(source).diagnostics.map(({ message }) => message)
const reference = (address: string): unknown => ({ $content: address })
const props = { title: reference('Hero.yml#title'), facts: reference('Hero.yml#facts') }

describe('content of a site in the fixtures', () => {
  it('is replaced in each language, however deep', () => {
    const source = project({ title: reference('Hero.yml#facts.0.label'), facts: [{ label: 'x', value: reference('Hero.yml#title') }] })
    expect(problems(source)).toEqual([])
    const fixture = readFixtures(source, 'a-hero').default!
    expect(resolveFixture(source, fixture).props).toEqual({ title: 'Años', facts: [{ label: 'x', value: 'Hola' }] })
    expect(resolveFixture(source, fixture, 'en').props.facts).toEqual([{ label: 'x', value: 'Hello' }])
  })

  it('must have the right type in every language', () => {
    expect(problems(project(props))).toEqual([])
    expect(problems(project(props, { title: 3 }))).toEqual([
      '"default": the prop "title" is not a valid string. (en)',
      '"default": the prop "facts" has no value. There is no "facts" in "Hero.yml". (en)',
    ])
    expect(problems(project({ title: reference('No.yml#title'), facts: [] }))).toEqual([
      '"default": the prop "title" has no value. There is no content file "No.yml", or it cannot be read.',
    ])
    expect(problems(project({ title: { $content: 'Hero.yml#title', other: 1 }, facts: [] }))[0]).toContain('is the only member')
    for (const key of ['constructor', 'facts.length', 'title.length']) {
      expect(problems(project({ title: reference(`Hero.yml#${key}`), facts: [] }))[0], key).toContain('There is no')
    }
    expect(problems({ ...project(props), content: undefined })[0]).toContain('no "content" in onesight.json')
  })

  it('tells where to change a value', () => {
    expect(sourceOf(props, ['facts', '0', 'label'])).toEqual({ kind: 'content', file: 'Hero.yml', key: ['facts', '0', 'label'] })
    expect(sourceOf({ facts }, ['facts', '0', 'label'])).toEqual({ kind: 'fixture', path: ['facts', '0', 'label'] })
    expect(sourceOf(props, ['nope'])).toBeUndefined()
  })
})
