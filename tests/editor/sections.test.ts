import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { directory, field, file, open, page, preview, row } from './harness.js'

/* Which texts of the site a component shows in each page. */

const inspector = () => page.getByLabel('Inspector', { exact: true })
const pick = async (what: string, search: string): Promise<void> => {
  await inspector().getByRole('button', { name: what, exact: true }).click()
  await page.keyboard.type(search)
  await page.keyboard.press('Enter')
}
const insert = (name: string): Promise<void> => page.locator('.insert').getByRole('button', { name, exact: true }).click()
const write = async (component: string, html: string, props: Record<string, unknown>, kind = 'component'): Promise<void> => {
  // A state is in the directory of its app.
  const inside = kind === 'state' ? 'web' : component
  await mkdir(join(directory, inside), { recursive: true })
  if (kind === 'state') await writeFile(join(directory, 'web/web.app.json'), '{ "start": "crew" }\n')
  await writeFile(join(directory, inside, `${component}.html`), `<template ${kind}="${component}"${html}\n</template>\n`)
  await writeFile(join(directory, inside, `${component}.css`), '')
  await writeFile(join(directory, inside, `${component}.fixtures.json`), JSON.stringify({ default: { props } }))
}
const examples = async (name: string): Promise<Record<string, unknown>> => JSON.parse(await file(`${name.includes('/') ? name : `${name}/${name}`}.fixtures.json`)).default.props

const page1 = (name: string, more = ''): string => `hero:\n  title: ${name}\n  lead: About <em>${name}</em>\n  crumb: ${name}\n${more}address:\n  city: Vigo\n  country: Spain\n`
beforeEach(async () => {
  await writeFile(join(directory, 'onesight.json'), '{ "content": { "path": "texts/{language}", "languages": ["es", "en"] } }')
  for (const language of ['es', 'en']) {
    await mkdir(join(directory, 'texts', language, 'pages'), { recursive: true })
    await writeFile(join(directory, 'texts', language, 'pages/index.yml'), page1(`Home ${language}`))
    await writeFile(join(directory, 'texts', language, 'pages/crew.yml'), `${page1(`Crew ${language}`, '  extra: More\n')}questions:\n  - id: a\n    ask: Why?\n`)
    await writeFile(join(directory, 'texts', language, 'pages/jobs.yml'), `hero:\n  title: Jobs ${language}\n  lead: Plain\nquestions:\n  - id: b\n    ask: Who?\n  - id: c\n    ask: When?\n`)
  }
  await writeFile(join(directory, 'types.ts'), `${await file('types.ts')}\nexport interface Question {\n  id: string\n  ask: string\n}\n`)
  await write('page-top', ' props="title: string; lead: RichText; crumb?: string">\n  <header>\n    <template if="crumb"><small>{crumb}</small></template>\n    <h1>{title}</h1>\n    <p>{lead}</p>\n  </header>',
    { title: { $content: 'pages/index.yml#hero.title' }, lead: { $content: 'pages/index.yml#hero.lead' }, crumb: { $content: 'pages/index.yml#hero.crumb' } })
  await write('question-list', ' props="questions: Question[]">\n  <ul>\n    <template each="question of questions" key="question.id"><li>{question.ask}</li></template>\n  </ul>', { questions: { $content: 'pages/crew.yml#questions' } })
  await write('crew', '>\n  <main><h2>Page</h2></main>', {}, 'state')
})

it('takes the texts of its page when it is inserted, and all of them change at once', async () => {
  await open('web/crew')
  await row('0').click()
  await insert('page-top')
  await expect.poll(() => preview('h1').innerText()).toBe('Crew es')
  expect(await file('web/crew.html')).toContain('<page-top title="{hero.title}" lead="{hero.lead}" crumb="{hero.crumb}"></page-top>')
  expect(await examples('web/crew')).toEqual({ hero: { $content: 'pages/crew.yml#hero' } })

  // The one of another page has no crumb, which is optional.
  await pick('Texts from pages/crew.yml#hero', 'jobs')
  await expect.poll(() => preview('h1').innerText()).toBe('Jobs es')
  await expect.poll(() => preview('small').count()).toBe(0)
  expect(await file('web/crew.html')).toContain('<page-top title="{hero.title}" lead="{hero.lead}"></page-top>')
  expect(await examples('web/crew')).toEqual({ hero: { $content: 'pages/jobs.yml#hero' } })
  await page.getByLabel('Language').selectOption('en')
  await expect.poll(() => preview('h1').innerText()).toBe('Jobs en')

  // Two of them are not tied.
  await row('0').click()
  await insert('page-top')
  await expect.poll(() => preview('h1').allInnerTexts()).toEqual(['Jobs en', 'Crew en'])
  expect(await examples('web/crew')).toEqual({ hero: { $content: 'pages/jobs.yml#hero' }, hero2: { $content: 'pages/crew.yml#hero' } })
}, 30_000)

it('takes the texts of the component where it is inserted', async () => {
  await write('jobs-top', ' props="hero: Hero">\n  <section><h2>{hero.title}</h2></section>', { hero: { $content: 'pages/jobs.yml#hero' } })
  await writeFile(join(directory, 'types.ts'), `${await file('types.ts')}\nexport interface Hero {\n  title: string\n  lead: RichText\n}\n`)
  await open('jobs-top')
  await row('0').click()
  await insert('page-top')
  await expect.poll(() => preview('h1').allInnerTexts()).toEqual(['Jobs es'])
  expect(await file('jobs-top/jobs-top.html')).toContain('<page-top title="{hero.title}" lead="{hero.lead}"></page-top>')
  expect(await examples('jobs-top')).toEqual({ hero: { $content: 'pages/jobs.yml#hero' } })

  // Here it is inside what the component has.
  await write('jobs-page', ' props="jobs: Jobs">\n  <section><h2>{jobs.hero.title}</h2></section>', { jobs: { $content: 'pages/jobs.yml' } })
  await writeFile(join(directory, 'types.ts'), `${await file('types.ts')}\nexport interface Jobs {\n  hero: Hero\n  questions: Question[]\n}\n`)
  await open('jobs-page')
  await row('0').click()
  await insert('page-top')
  await expect.poll(() => preview('h1').allInnerTexts()).toEqual(['Jobs es'])
  expect(await file('jobs-page/jobs-page.html')).toContain('<page-top title="{jobs.hero.title}" lead="{jobs.hero.lead}"></page-top>')
  expect(await examples('jobs-page')).toEqual({ jobs: { $content: 'pages/jobs.yml' } })

  // A list goes with the ones of what has it, and not with the ones of its own example.
  await insert('question-list')
  await expect.poll(() => preview('li').allInnerTexts()).toEqual(['Who?', 'When?'])
  expect(await file('jobs-page/jobs-page.html')).toContain('<question-list questions="{jobs.questions}"></question-list>')
}, 30_000)

it('chooses another list for a component', async () => {
  await open('web/crew')
  await row('0').click()
  await insert('question-list')
  await expect.poll(() => preview('li').allInnerTexts()).toEqual(['Why?'])
  await pick('Connect questions', 'jobs')
  await expect.poll(() => preview('li').allInnerTexts()).toEqual(['Who?', 'When?'])
  expect(await examples('web/crew')).toEqual({ questions: { $content: 'pages/jobs.yml#questions' } })
}, 30_000)

it('makes a component from a part of the texts, with several in a line', async () => {
  await open('question-list')
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await page.keyboard.type('Where we are')
  await page.keyboard.press('Enter')
  await page.getByRole('treeitem', { selected: true }).waitFor()
  await pick('Take a part of the texts…', 'index address')
  await expect.poll(() => file('where-we-are/where-we-are.html')).toContain('props="address: Address"')
  await insert('Text')
  await page.getByRole('treeitem', { name: 'p', exact: true, selected: true }).waitFor()
  await pick('Connect Text', 'address.city')
  const saved = () => file('where-we-are/where-we-are.html')
  await expect.poll(saved).toContain('<p>{address.city}</p>')
  await field('Content').fill('{address.city},')
  await field('Content').press('Enter')
  await expect.poll(saved).toContain('<p>{address.city},</p>')
  await pick('Connect And more', 'address.country')
  await expect.poll(() => preview('p').innerText()).toBe('Vigo, Spain')
}, 30_000)

it('takes what other pages do not have as a text of its own', async () => {
  await writeFile(join(directory, 'types.ts'), `${await file('types.ts')}\nexport interface Hero {\n  title: string\n  lead: RichText\n  crumb?: string\n  extra?: string\n}\n`)
  await write('one-line', ' props="text: string">\n  <p class="line">{text}</p>', { text: 'x' })
  await write('crew-page', ' props="hero: Hero">\n  <main><h1>{hero.title}</h1><one-line text="Here"></one-line></main>', { hero: { $content: 'pages/crew.yml#hero' } }, 'state')
  await open('web/crew-page')
  await row('0.1').click()
  await pick('Connect text', 'hero.crumb')
  await expect.poll(() => preview('.line').innerText()).toBe('Crew es')
  expect(await file('web/crew-page.html')).toContain('<one-line text="{crumb}"></one-line>')
  expect(await examples('web/crew-page')).toEqual({ hero: { $content: 'pages/crew.yml#hero' }, crumb: { $content: 'pages/crew.yml#hero.crumb' } })
})
