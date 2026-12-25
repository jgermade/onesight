import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { freePort, MailBox } from './mail.js'
import type { RunningServer } from './rust.js'
import { startServer } from './rust.js'

let folder: string
let port: number
let server: RunningServer & { readonly code: string | null }
const box = new MailBox()
const start = async () => { server = await startServer(join(folder, 'all'), port, join(folder, 'editor')) }
const put = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(join(folder, path)), { recursive: true })
  await writeFile(join(folder, path), text)
}
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'onesight-accounts-'))
  box.received.length = 0
  await box.open()
  port = await freePort()
  for (const page of ['home', 'index', 'login']) await put(`editor/${page}.html`, `the page ${page}`)
  for (const name of ['acme', 'other']) {
    await put(`all/${name}/onesight.project.json`, '{}')
    await put(`all/${name}/brands/main/brand.json`, '{ "name": "Main" }')
    await put(`all/${name}/apps/web/onesight.json`, '{ "public": "public" }')
    await put(`all/${name}/apps/web/public/a.svg`, '<svg/>')
  }
  await put('all/loose/onesight.json', '{}')
  await start()
})
afterEach(async () => {
  await server.close()
  await box.close()
  await rm(folder, { recursive: true })
})

/** Somebody with a browser. */
class Person {
  cookie = ''
  constructor(readonly email: string) {}
  async ask(path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any; text: string; headers: Headers }> {
    const response = await fetch(server.url + path, {
      redirect: 'manual', headers: { ...(this.cookie && { Cookie: this.cookie }), ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
      ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
    })
    const cookie = response.headers.get('set-cookie')
    if (cookie) this.cookie = cookie.split(';')[0]!
    const text = await response.text()
    return { status: response.status, text, headers: response.headers, json: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : undefined }
  }
  async status(path: string, body?: unknown, headers?: Record<string, string>): Promise<number> {
    return (await this.ask(path, body, headers)).status
  }
  async enter(): Promise<this> {
    expect(await this.status('api/account/code', { email: this.email })).toBe(200)
    expect(await this.status('api/account/enter', { email: this.email, code: await box.code(this.email) })).toBe(200)
    return this
  }
  async sees(): Promise<unknown> {
    const { json } = await this.ask('api/home')
    return [json.projects.map(({ path, role }: { path: string; role: string }) => `${path} ${role}`), json.entries.length]
  }
}
const mail = () => ({ host: '127.0.0.1', port: box.port, from: 'onesight@example.com', tls: 'none' })
/** The first administrator. */
async function setUp(): Promise<Person> {
  const ana = new Person('ana@example.com')
  expect(await ana.status('api/account/setup', { token: server.code, email: ' Ana@example.com', mail: mail() })).toBe(200)
  expect(await ana.status('api/account/setup/code', { token: server.code, code: await box.code(ana.email) })).toBe(200)
  return ana
}
const invite = async (by: Person, email: string, project: string, role: string): Promise<Person> => {
  expect((await by.ask('api/people', { project, email, role })).json).toEqual({ problem: null })
  expect(await box.next(email)).toContain(`${by.email} shares the project "${project}"`)
  return new Person(email).enter()
}

it('is set up once, by who started it', async () => {
  const ana = new Person('ana@example.com')
  expect((await ana.ask('api/account')).json).toEqual({ needsSetup: true })
  expect(await ana.status('api/account/setup', { token: 'wrong', email: ana.email, mail: mail() })).toBe(403)
  expect(await ana.ask('api/account/setup', { token: server.code, email: ana.email, mail: { ...mail(), port: 1 } })).toMatchObject({ status: 422, json: { error: expect.stringContaining('The mail server did not take the mail') } })
  expect(await ana.status('api/account/setup', { token: server.code, email: ana.email, mail: mail() })).toBe(200)
  const code = await box.code(ana.email)
  expect(await ana.status('api/account/setup/code', { token: server.code, code: code === '000000' ? '000001' : '000000' })).toBe(422)
  expect(await ana.status('api/account/setup/code', { token: 'wrong', code })).toBe(403)
  const { status, headers } = await ana.ask('api/account/setup/code', { token: server.code, code })
  expect([status, headers.get('set-cookie')]).toEqual([200, expect.stringMatching(/^onesight=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000$/)])
  expect((await ana.ask('api/account')).json).toEqual({ email: ana.email, isAdmin: true, passkeys: [], tokens: [] })
  expect(await ana.status('api/account/setup', { token: server.code, email: 'eve@example.com', mail: mail() })).toBe(409)

  // Only its user can read it, it is not for git, and it lasts.
  expect((await stat(join(folder, 'all/.onesight/accounts.db'))).mode & 0o777).toBe(0o600)
  expect(await readFile(join(folder, 'all/.onesight/.gitignore'), 'utf8')).toBe('*\n')
  await server.close()
  await start()
  expect([server.code, (await ana.ask('api/account')).json.email]).toEqual([null, ana.email])
})

it('gives nothing without an account', async () => {
  await setUp()
  const eve = new Person('eve@example.com')
  for (const path of ['', 'acme/apps/web/-/']) {
    const { status, headers } = await eve.ask(path)
    expect([status, headers.get('location')]).toEqual([303, `/login?next=${encodeURIComponent(`/${path}`)}`])
  }
  expect((await eve.ask('login')).text).toBe('the page login')
  for (const path of ['api/home', 'api/home/design?path=acme/apps/web', '@files/acme%2Fapps%2Fweb/a.svg', 'acme/apps/web/-/api/project', 'acme/apps/web/-/a.svg', 'nothing/-/api/project', 'api/accounts', 'api/people?project=acme']) {
    expect(await eve.status(path), path).toBe(401)
  }
  expect(await eve.status('acme/apps/web/-/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).toBe(401)
  expect(await eve.status('api/home/create', { kind: 'project', name: 'a' })).toBe(401)
  expect(await eve.status('api/home', undefined, { Cookie: 'onesight=a; onesight=b' })).toBe(401)

  // Nobody learns who has an account.
  expect(await eve.ask('api/account/code', { email: eve.email })).toMatchObject({ status: 200, text: '{}' })
  expect(await eve.ask('api/account/enter', { email: eve.email, code: '123456' })).toMatchObject({ status: 422, json: { error: 'That code is not right, or it expired.' } })
  expect(box.received).toEqual([])
  // Another site cannot ask with the session of somebody, nor by another name.
  const ana = await new Person('ana@example.com').enter()
  expect(await ana.status('api/account/leave', {}, { Origin: 'https://example.com' })).toBe(403)
  const byName = (host: string) => new Promise((done) => request({ port, host: '127.0.0.1', path: '/healthz-not', headers: { Host: host } }, (response) => { response.resume(); done(response.statusCode) }).end())
  expect([await byName(`localhost:${port}`), await byName(`127.0.0.1:${port}`)]).toEqual([401, 403])
})

it('takes a code once, and not after many attempts', async () => {
  await setUp()
  const ana = new Person('ana@example.com')
  const enter = (code: string) => ana.status('api/account/enter', { email: ana.email, code })
  await ana.ask('api/account/code', { email: ana.email })
  const first = await box.code(ana.email)
  expect([await enter(first), await enter(first)]).toEqual([200, 422])
  await ana.ask('api/account/code', { email: ana.email })
  const second = await box.code(ana.email)
  const wrong = second === '111111' ? '222222' : '111111'
  expect(await Promise.all(Array.from({ length: 5 }, () => enter(wrong)))).toEqual([422, 422, 422, 422, 422])
  expect(await enter(second)).toBe(422)
  for (let count = 0; count < 3; count++) expect(await ana.status('api/account/code', { email: ana.email })).toBe(200)
  expect(await ana.status('api/account/code', { email: ana.email })).toBe(429)

  expect(await ana.status('api/home')).toBe(200)
  const { cookie } = ana
  await ana.ask('api/account/leave', {})
  ana.cookie = cookie
  expect(await ana.status('api/home')).toBe(401)
})

it('lets each one do what their role says', async () => {
  const ana = await setUp()
  expect(await ana.sees()).toEqual([['acme owner', ' owner', 'other owner'], 5])
  const leo = await invite(ana, 'leo@example.com', 'acme', 'owner')
  const sam = await invite(leo, 'sam@example.com', 'acme', 'editor')
  expect([await leo.sees(), await sam.sees()]).toEqual([[['acme owner'], 2], [['acme editor'], 2]])

  // Nothing of what is not theirs, as if it was not there.
  for (const path of ['other/apps/web/-/', 'other/apps/web/-/api/project', 'loose/-/api/project', '@files/other%2Fapps%2Fweb/a.svg', 'api/home/design?path=other/apps/web', 'acme%2F..%2Fother/apps/web/-/api/project']) {
    expect([await ana.status(path) === 200 || path.includes('..'), await sam.status(path)], path).toEqual([true, 404])
    // Also after somebody else opened it.
    expect(await leo.status(path), path).toBe(404)
  }
  for (const [path, body] of [
    ['create', { kind: 'app', name: 'a', project: 'other' }], ['create', { kind: 'app', name: 'a' }], ['rename', { kind: 'app', path: 'other/apps/web', name: 'a' }],
    ['remove', { kind: 'app', path: 'loose' }], ['remove', { kind: 'project', path: 'other' }], ['rename', { kind: 'project', path: '', name: 'a' }],
  ] as const) expect(await leo.status(`api/home/${path}`, body), JSON.stringify(body)).toBe(404)
  expect([await leo.status('api/people?project=other'), await leo.status('api/people?project='), await leo.status('api/accounts'), await leo.status('api/accounts', { email: leo.email, isAdmin: true })]).toEqual([403, 403, 403, 403])
  expect(await leo.status('api/people', { project: 'other', email: leo.email, role: 'owner' })).toBe(403)
  expect(await leo.status('api/home/create', { kind: 'project', name: 'Mine' })).toBe(403)

  // An editor works in the project, and an owner also decides about it.
  expect((await sam.ask('acme/apps/web/-/api/project')).json.self.name).toBe('web')
  expect((await sam.ask('@files/acme%2Fapps%2Fweb/a.svg')).text).toBe('<svg/>')
  expect((await sam.ask('api/home/create', { kind: 'app', name: 'Shop', project: 'acme', brand: 'acme/brands/main' })).json.url).toBe('acme/apps/shop/-/')
  expect((await sam.ask('api/home/create', { kind: 'app', name: 'B', project: 'acme', brand: 'other/brands/main' })).status).toBe(422)
  expect([await sam.status('api/home/rename', { kind: 'project', path: 'acme', name: 'A' }), await sam.status('api/people?project=acme'), await sam.status('api/people', { project: 'acme', email: sam.email, role: 'owner' })]).toEqual([403, 403, 403])
  expect(await leo.status('api/home/rename', { kind: 'project', path: 'acme', name: 'Acme & co' })).toBe(200)
  const { json: { id } } = await sam.ask('api/home/remove', { kind: 'app', path: 'acme/apps/shop' })
  const zoe = await invite(ana, 'zoe@example.com', 'other', 'owner')
  expect([await zoe.status('api/home/restore', { id }), await sam.status('api/home/restore', { id })]).toEqual([404, 200])

  // A role counts from the moment that it changes.
  await leo.ask('api/people', { project: 'acme', email: sam.email, role: null })
  expect([await sam.sees(), await sam.status('acme/apps/web/-/api/project')]).toEqual([[[], 0], 404])
  expect((await leo.ask('api/people?project=acme')).json).toEqual([{ email: leo.email, role: 'owner' }])
})

it('does not give a new project the people of an old one', async () => {
  const ana = await setUp()
  expect((await ana.ask('api/home/create', { kind: 'project', name: 'New' })).json.path).toBe('new')
  const leo = await invite(ana, 'leo@example.com', 'new', 'owner')
  const { json: { id } } = await leo.ask('api/home/remove', { kind: 'project', path: 'new' })
  expect([await leo.status('api/home/restore', { id }), await leo.sees()]).toEqual([200, [['new owner'], 0]])
  await leo.ask('api/home/remove', { kind: 'project', path: 'new' })
  await ana.ask('api/home/create', { kind: 'project', name: 'New' })
  expect(await leo.sees()).toEqual([[], 0])
})

it('has tokens for the MCP server of one project', async () => {
  const ana = await setUp()
  const leo = await invite(ana, 'leo@example.com', 'acme', 'editor')
  await leo.ask('api/people', {})
  const { json: { token } } = await leo.ask('api/account/tokens', { name: 'Claude', project: 'acme' })
  expect(token).toMatch(/^onesight_[\w-]{43}$/)
  expect(await leo.status('api/account/tokens', { name: 'Claude', project: 'other' })).toBe(403)
  const program = new Person('')
  const list = (path: string, given = token) => program.status(path, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { Authorization: `Bearer ${given}` })
  expect([await list('acme/apps/web/-/mcp'), await list('other/apps/web/-/mcp'), await list('acme/apps/web/-/mcp', `${token}a`), await list('loose/-/mcp')]).toEqual([200, 404, 401, 404])
  expect([await program.status('api/home', undefined, { Authorization: `Bearer ${token}` }), await list('acme/apps/web/-/api/undo')]).toEqual([401, 401])

  const { json: { tokens } } = await leo.ask('api/account')
  expect(tokens).toMatchObject([{ name: 'Claude', project: 'acme', used: expect.any(Number) }])
  // Only its person can delete it, and it is worth what they are.
  await ana.ask('api/account/tokens/remove', { id: tokens[0].id })
  expect(await list('acme/apps/web/-/mcp')).toBe(200)
  await ana.ask('api/people', { project: 'acme', email: leo.email, role: null })
  expect(await list('acme/apps/web/-/mcp')).toBe(404)
  await ana.ask('api/people', { project: 'acme', email: leo.email, role: 'editor' })
  await leo.ask('api/account/tokens/remove', { id: tokens[0].id })
  expect(await list('acme/apps/web/-/mcp')).toBe(401)
})

it('is managed by its administrators', async () => {
  const ana = await setUp()
  const leo = await invite(ana, 'leo@example.com', 'acme', 'editor')
  expect(await ana.status('api/accounts/remove', { email: ana.email })).toBe(422)
  expect(await ana.status('api/accounts', { email: ana.email, isAdmin: false })).toBe(422)
  expect(await ana.status('api/accounts', { email: leo.email, isAdmin: true })).toBe(200)
  expect(await leo.status('api/home/create', { kind: 'project', name: 'Mine' })).toBe(200)
  const { json, text } = await leo.ask('api/accounts')
  expect(json).toEqual({ accounts: [{ email: ana.email, isAdmin: true, projects: [] }, { email: leo.email, isAdmin: true, projects: ['acme'] }], mail: { ...mail(), username: '' } })
  expect(text).not.toContain('password')
  // The mail server changes only if it works.
  expect(await leo.status('api/accounts/mail', { ...mail(), port: 1 })).toBe(422)
  expect(await leo.status('api/accounts/mail', { ...mail(), from: 'design@example.com' })).toBe(200)
  expect(await box.next(leo.email)).toContain('From: design@example.com')
  await leo.ask('api/accounts/remove', { email: ana.email })
  expect(await ana.status('api/home')).toBe(401)
})

it('keeps a project inside another one from reaching it', async () => {
  // The directory of the server is a project too, as after giving it a name.
  await put('all/onesight.project.json', '{ "name": "All" }')
  await put('all/repo/.git/HEAD', '')
  await put('all/repo/onesight.json', '{ "public": "../acme/apps/web/public" }')
  const leo = await invite(await setUp(), 'leo@example.com', 'repo', 'editor')
  expect((await leo.ask('repo/-/api/project')).json.site.problems).toEqual([expect.stringContaining('is outside')])
  expect([await leo.status('repo/-/a.svg'), await leo.status('@files/repo/a.svg')]).toEqual([404, 404])
})
