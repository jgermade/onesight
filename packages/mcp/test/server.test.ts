import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { compileProject } from '@onesight/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createServer, loadProject } from '../src/index.js'

const examples = fileURLToPath(new URL('../../../examples', import.meta.url))
let directory: string
let client: Client

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'onesight-'))
  await cp(examples, directory, { recursive: true })
  const [near, far] = InMemoryTransport.createLinkedPair()
  client = new Client({ name: 'test', version: '0.0.0' })
  await Promise.all([createServer(directory).connect(far), client.connect(near)])
})

afterEach(async () => {
  await client.close()
  await rm(directory, { recursive: true })
})

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; failed: boolean }> {
  const result = await client.callTool({ name, arguments: args })
  const content = result.content as { type: string; text: string }[]
  return { text: content.map(({ text }) => text).join(''), failed: result.isError === true }
}

const revision = (text: string): string => /revision: (\w+)/.exec(text)![1]!
const read = (path: string): Promise<string> => readFile(join(directory, path), 'utf8')

describe('MCP server', () => {
  it('offers its tools and explains the format', async () => {
    const { tools } = await client.listTools()
    expect(tools.map(({ name }) => name)).toEqual(['list_components', 'read_component', 'apply_ops'])
    expect(client.getInstructions()).toContain('<template each=')
  })

  it('lists components with types and tokens', async () => {
    const { text } = await call('list_components')
    expect(text).toContain("app-button\n  props: variant: 'primary' | 'secondary' = 'primary'; size:")
    expect(text).toContain('events: select(string)')
    expect(text).toContain('export interface User')
    expect(text).toContain('--color-accent')
    expect(text).not.toContain('--- errors ---')
  })

  it('reads a component with the path of each node', async () => {
    const { text } = await call('read_component', { component: 'user-list' })
    expect(text).toContain(await read('user-list/user-list.html').then((html) => html.trimEnd()))
    expect(text).toContain('0.1.0.0.0  <button type="button" on-click="select(user.id)">')
    expect((await call('read_component', { component: 'nope' })).text).toContain('There are: app-button, invoice-table')
  })

  it('creates a component and then changes it', async () => {
    const created = await call('apply_ops', {
      component: 'user-card',
      ops: [
        { op: 'create', html: '<article class="card"><h3>{user.name}</h3></article>' },
        { op: 'addProp', name: 'user', type: 'User', fixture: { id: 'u1', name: 'Ada', email: 'a@example.com' } },
      ],
    })
    expect(created).toMatchObject({ failed: false })
    const changed = await call('apply_ops', {
      component: 'user-card',
      revision: revision(created.text),
      ops: [{ op: 'addVariant', prop: 'tone', value: 'dark', default: 'light', declarations: { color: 'white' } }],
    })
    expect(changed).toMatchObject({ failed: false })
    expect(await read('user-card/user-card.html')).toContain('data-tone="{tone}"')
    expect(await read('user-card/user-card.css')).toContain(".card[data-tone='dark']")
    expect(compileProject(await loadProject(directory)).ok).toBe(true)
    expect((await readdir(join(directory, 'user-card'))).sort()).toEqual(['user-card.css', 'user-card.fixtures.json', 'user-card.html'])
  })

  it('saves nothing when an operation fails or leaves an error', async () => {
    const before = await loadProject(directory)
    const { text } = await call('read_component', { component: 'user-list' })
    const attempt = (op: unknown) => call('apply_ops', {
      component: 'user-list', revision: revision(text), ops: [{ op: 'setAttr', node: [0], name: 'class', value: 'z' }, op],
    })
    const failed = await attempt({ op: 'remove', node: [9] })
    expect(failed.failed).toBe(true)
    expect(failed.text).toContain('Operation 2 (remove) failed: There is no node 9.')
    const invalid = await attempt({ op: 'insert', parent: [0], html: '{user.nmae}' })
    expect(invalid.failed).toBe(true)
    expect(invalid.text).toMatch(/user-list\/user-list\.html:\d+:\d+: "user\.nmae" does not exist here/)
    expect(await loadProject(directory)).toEqual(before)
  })

  it('refuses to change a component that was edited meanwhile', async () => {
    const { text } = await call('read_component', { component: 'app-button' })
    await writeFile(join(directory, 'app-button/app-button.css'), '.button { color: red }')
    const ops = [{ op: 'setAttr', node: [0], name: 'title', value: 'x' }]
    expect(await call('apply_ops', { component: 'app-button', revision: revision(text), ops })).toMatchObject({ failed: true })
    expect((await call('apply_ops', { component: 'app-button', ops })).text).toContain('revision is missing')
  })

  it('does not break components that use the changed one', async () => {
    const { text } = await call('read_component', { component: 'app-button' })
    const result = await call('apply_ops', {
      component: 'app-button', revision: revision(text), ops: [{ op: 'setAttr', node: [0], name: 'on-click', value: 'tap()' }],
    })
    expect(result.text).toContain('"app-button" does not emit "press"')
  })

  it.each(['../evil-one', 'evil/../../x-y', 'X-Y', 'plain'])('does not create "%s"', async (component) => {
    expect((await call('apply_ops', { component, ops: [{ op: 'create', html: '<b></b>' }] })).failed).toBe(true)
  })

  it('runs simultaneous changes one after the other', async () => {
    const { text } = await call('read_component', { component: 'app-button' })
    const change = (value: string) => call('apply_ops', {
      component: 'app-button', revision: revision(text), ops: [{ op: 'setAttr', node: [0], name: 'title', value }],
    })
    const results = await Promise.all([change('a'), change('b')])
    expect(results.map(({ failed }) => failed)).toEqual([false, true])
  })
})
