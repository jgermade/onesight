import { writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { browser, directory, open, page, pick, preview, server } from './harness.js'

describe('get_selection', () => {
  let client: Client
  beforeEach(async () => {
    client = new Client({ name: 'test', version: '0.0.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL('mcp', server.url)) as Transport)
  })
  afterEach(() => client.close())

  async function call(name: string, args: Record<string, unknown> = {}): Promise<string> {
    const { content } = await client.callTool({ name, arguments: args })
    return (content as { text: string }[]).map(({ text }) => text).join('')
  }
  const selection = (): Promise<string> => call('get_selection')
  const revisionIn = (text: string): string => /revision: (\w+)/.exec(text)![1]!

  it('gives what the user has selected, and how they see it', async () => {
    expect(await selection()).toContain('not open in any window')
    await open('user-list')
    await expect.poll(selection).toContain('The user has user-list open, with the example "default". No node is selected.')
    await pick('li button')
    await page.getByRole('button', { name: 'Phone' }).click()
    await expect.poll(selection).toContain('at 375 pixels. The selected node is 0.1.0.0.0:')
    const text = await selection()
    expect(text).toContain('--- selected ---\n<button type="button" on-click="select(user.id)">')
    // Enough to change it without another call.
    expect(await call('apply_ops', {
      component: 'user-list', revision: revisionIn(text), ops: [{ op: 'setAttr', node: [0, 1, 0, 0, 0], name: 'title', value: 'Open' }],
    })).toContain('Saved:')
    await expect.poll(() => preview('li button').first().getAttribute('title')).toBe('Open')
  })

  it('never gives the path of an older version', async () => {
    await open('user-list')
    await pick('li button')
    await expect.poll(selection).toContain('node is 0.1.0.0.0:')
    for (let count = 1; count <= 5; count++) {
      const revision = revisionIn(await call('read_component', { component: 'user-list' }))
      await call('apply_ops', { component: 'user-list', revision, ops: [{ op: 'insert', parent: [0], index: 0, html: '<hr>' }] })
      expect(await selection()).toContain(`node is 0.${count + 1}.0.0.0:\n\n--- selected ---\n<button`)
    }
  })

  it('follows the window that the user went to last', async () => {
    await open('user-list')
    await expect.poll(selection).toContain('has user-list open')
    const other = await browser.newPage()
    await other.goto(`${server.url}#tab-bar`)
    await expect.poll(selection).toContain('has tab-bar open')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(selection).toContain('has user-list open')
    await other.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(selection).toContain('has tab-bar open')
    await other.close()
    await expect.poll(selection).toContain('has user-list open')
  })
})

describe('server', () => {
  /** `fetch` does not allow changing these headers. */
  const statusWith = (path: string, headers: Record<string, string>): Promise<number | undefined> =>
    new Promise((resolve, reject) => {
      request(new URL(path, server.url), { headers }, (response) => {
        response.resume()
        resolve(response.statusCode)
      }).on('error', reject).end()
    })

  it('answers only to pages of its own', async () => {
    expect(await statusWith('/api/project', {})).toBe(200)
    expect(await statusWith('/api/project', { Origin: new URL(server.url).origin })).toBe(200)
    for (const path of ['/api/project', '/mcp', '/']) {
      expect(await statusWith(path, { Origin: 'https://example.com' })).toBe(403)
      expect(await statusWith(path, { Host: 'example.com' })).toBe(403)
    }
  })

  it('takes changes only as JSON of its own pages', async () => {
    const post = (headers: Record<string, string>, body: string): Promise<number> =>
      fetch(`${server.url}api/ops`, { method: 'POST', headers, body }).then(({ status }) => status)
    const json = { 'Content-Type': 'application/json' }
    expect(await post({ 'Content-Type': 'text/plain' }, '{}')).toBe(415)
    expect(await post(json, '{')).toBe(400)
    expect(await post(json, JSON.stringify({ component: 'user-list', ops: [{ op: 'nope' }] }))).toBe(400)
    expect(await post(json, ' '.repeat(1_100_000))).toBe(413)
    expect(await post(json, JSON.stringify({ component: 'user-list', revision: 'old', ops: [{ op: 'remove', node: [0] }] }))).toBe(409)
    expect(await post(json, JSON.stringify({ component: '../../x-y', ops: [{ op: 'create', html: '<p></p>' }] }))).toBe(422)
  })

  it('takes images only as files of its own pages', async () => {
    const post = (headers: Record<string, string>): Promise<number> =>
      fetch(`${server.url}api/images?name=a.svg`, { method: 'POST', headers, body: '<svg/>' }).then(({ status }) => status)
    const binary = { 'Content-Type': 'application/octet-stream' }
    expect(await post({ 'Content-Type': 'text/plain' })).toBe(415)
    expect(await post({ ...binary, Origin: 'https://example.com' })).toBe(403)
    // There is no public directory.
    expect(await post(binary)).toBe(422)
  })

  it('serves the public files of the site, and no pages', async () => {
    await writeFile(join(directory, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    expect(await statusWith('/logo.svg', {})).toBe(404)
    await writeFile(join(directory, 'onesight.json'), '{ "public": "." }')
    await expect.poll(() => statusWith('/logo.svg', {})).toBe(200)
    expect(await statusWith('/logo.svg', { Host: 'example.com' })).toBe(403)
    expect(await statusWith('/user-list/user-list.html', {})).toBe(404)
  })

  it('serves only the files of the editor', async () => {
    expect(await statusWith('/user-list/user-list.html', {})).toBe(404)
    expect(await statusWith('/..%2f..%2fpackage.json', {})).toBe(404)
  })
})
