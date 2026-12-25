import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'yaml'
import { beforeEach, describe, expect, it } from 'vitest'
import { directory, file, open, page, preview, style } from './harness.js'

const TEXT = '<p>First <strong>line</strong>.</p>\n\n<ul>\n\n<li>one</li>\n\n<li>two</li>\n\n</ul>\n\n<dl>\n\n<dt>Term</dt><dd>Meaning</dd>\n\n</dl>'
const CLEAN = '<p>First <strong>line</strong>.</p>\n<ul>\n<li>one</li>\n<li>two</li>\n</ul>\n<dl>\n<dt>Term</dt><dd>Meaning</dd>\n</dl>'

describe('a text with paragraphs and lists', () => {
  const saved = async (): Promise<string> => (parse(await file('texts/en/legal.yml')) as { html: string }).html
  const edit = async (selector: string): Promise<void> => {
    await expect.poll(() => preview('[contenteditable]').count()).toBe(0)
    const box = (await preview(selector).first().boundingBox())!
    await page.mouse.dblclick(box.x + 30, box.y + box.height / 2)
    await preview('.body[contenteditable]').waitFor()
  }
  const select = (from: string, to = from): Promise<void> => preview('.body').evaluate((element, words) => {
    const find = (word: string): [Text, number] => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) if ((walker.currentNode as Text).data.includes(word)) return [walker.currentNode as Text, (walker.currentNode as Text).data.indexOf(word)]
      throw new Error(word)
    }
    const [start, end] = [find(words[0]!), find(words[1]!)]
    getSelection()!.setBaseAndExtent(...start, end[0], end[1] + words[1]!.length)
  }, [from, to])
  const tool = (name: string) => page.locator('.rich-tools').getByRole('button', { name, exact: true })
  const done = (): Promise<void> => page.keyboard.press('Escape')

  beforeEach(async () => {
    await writeFile(join(directory, 'onesight.json'), JSON.stringify({ content: { path: 'texts/{language}', languages: ['en'] } }))
    await mkdir(join(directory, 'texts/en'), { recursive: true })
    await writeFile(join(directory, 'texts/en/legal.yml'), `# Legal\nhtml: ${JSON.stringify(TEXT)}\n`)
    await mkdir(join(directory, 'legal-text'))
    await writeFile(join(directory, 'legal-text/legal-text.html'), '<template component="legal-text" props="body: RichBlocks"><section class="legal"><div class="body">{body}</div></section></template>')
    await writeFile(join(directory, 'legal-text/legal-text.css'), '.legal li { color: rgb(1, 2, 3); }')
    await writeFile(join(directory, 'legal-text/legal-text.fixtures.json'), JSON.stringify({ default: { props: { body: { $content: 'legal.yml#html' } } } }))
    await open('legal-text')
    await preview('.body li').first().waitFor()
  })

  it('is written in its place, with new paragraphs and items', async () => {
    expect(await style('.body li', 'color')).toBe('rgb(1, 2, 3)')
    await edit('.body p')
    // Nothing changed: nothing is written.
    await done()
    await expect.poll(() => preview('[contenteditable]').count()).toBe(0)
    expect(await saved()).toBe(TEXT)

    await edit('.body p')
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Second & <last>')
    await select('two')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Enter')
    await page.keyboard.type('three')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    await page.keyboard.type('inside')
    await done()
    await expect.poll(saved).toBe(CLEAN.replace('.</p>', '.</p>\n<p>Second & &lt;last></p>')
      .replace('<li>two</li>', '<li>two</li>\n<li>three\n<ul>\n<li>inside</li>\n</ul></li>'))
    expect(await file('texts/en/legal.yml')).toMatch(/^# Legal\nhtml: "/)
  })

  it('changes what its lines are, and marks several at once', async () => {
    await edit('.body p')
    await tool('Paragraph').and(page.locator('[aria-pressed=true]')).waitFor()
    await tool('Heading 2').click()
    await tool('Heading 2').and(page.locator('[aria-pressed=true]')).waitFor()
    await tool('Numbered list').click()
    await tool('Paragraph').click()
    await tool('Quote').click()
    await tool('Quote').click()
    await tool('Heading 3').click()
    await select('one', 'two')
    await tool('Emphasis').click()
    await done()
    await expect.poll(saved).toBe(CLEAN.replace('<p>', '<h3>').replace('</p>', '</h3>').replace('one', '<em>one</em>').replace('two', '<em>two</em>'))
  })

  it('cleans what is pasted', async () => {
    await edit('.body p')
    await select('First')
    await preview('.body').evaluate((element) => {
      const data = new DataTransfer()
      data.setData('text/html', '<b style="font-weight:normal"><h1 class="x">Big</h1><div onclick="x()">Text <i>in</i> <a href="javascript:x">bad</a> <img src="x"></div><script>no()</script></b>')
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    })
    await done()
    await expect.poll(saved).toMatch(/^<h2>Big<\/h2>\n<p>Text <em>in<\/em> bad/)
    expect(await saved()).not.toMatch(/script|no\(\)|img|class|style/)
  })
})
