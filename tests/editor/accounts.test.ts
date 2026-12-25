import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page } from 'playwright'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { freePort, MailBox } from '../server/mail.js'
import type { RunningServer } from '../server/rust.js'
import { startServer } from '../server/rust.js'
import { allow, browser, directory, editorDirectory, page } from './harness.js'

let own: RunningServer & { readonly code: string | null }
const box = new MailBox()
beforeEach(async () => {
  box.received.length = 0
  await box.open()
  for (const name of ['acme', 'other']) {
    await mkdir(join(directory, 'all', name, 'apps/web'), { recursive: true })
    await writeFile(join(directory, 'all', name, 'onesight.project.json'), `{ "name": "${name}" }`)
    await writeFile(join(directory, 'all', name, 'apps/web/onesight.json'), '{ "name": "Web" }')
  }
  own = await startServer(join(directory, 'all'), await freePort(), editorDirectory)
})
afterEach(async () => {
  await page.goto('about:blank')
  await own.close()
  await box.close()
})

async function setUp(): Promise<void> {
  await page.goto(own.url)
  await page.getByRole('heading', { name: 'Set up this onesight' }).waitFor()
  await page.getByLabel('Setup code').fill(own.code!)
  await page.getByLabel('Your email').fill('ana@example.com')
  await page.getByLabel('Mail server').fill('127.0.0.1')
  await page.getByLabel('Port').fill(String(box.port))
  await page.getByLabel('The mail comes from').fill('onesight@example.com')
  await page.getByLabel('Connection').selectOption('none')
  await page.getByRole('button', { name: 'Send me a code to try it' }).click()
  await page.getByLabel('Code', { exact: true }).fill(await box.code('ana@example.com'))
  await page.keyboard.press('Enter')
  await page.getByRole('region', { name: 'acme' }).waitFor()
}
async function enter(other: Page, email: string): Promise<void> {
  await other.getByLabel('Email').fill(email)
  await other.keyboard.press('Enter')
  await other.getByLabel('Code', { exact: true }).fill(await box.code(email))
  await other.getByRole('button', { name: 'Enter' }).click()
}

it('sets a server up, and shares a project with a person', async () => {
  await setUp()
  await page.getByRole('button', { name: 'People of acme' }).click()
  const people = page.getByRole('dialog', { name: 'People of acme' })
  await people.getByLabel('Email').fill('leo@example.com')
  await people.getByRole('button', { name: 'Add' }).click()
  await people.getByLabel('Role of leo@example.com').waitFor()
  expect(await box.next('leo@example.com')).toContain('shares the project "acme"')

  const context = await browser.newContext()
  const other = await context.newPage()
  other.setDefaultTimeout(10_000)
  // It goes where the person wanted to go.
  await other.goto(`${own.url}acme/apps/web/-/`)
  await enter(other, 'leo@example.com')
  await other.getByRole('heading', { name: 'What do you want to design first?' }).waitFor()
  await other.getByRole('link', { name: 'All the projects' }).click()
  await other.getByRole('region', { name: 'acme' }).waitFor()
  expect(await other.getByRole('region', { name: 'other' }).count()).toBe(0)
  expect(await other.getByRole('button', { name: /People of|New project|Server|the project acme/ }).count()).toBe(0)
  await other.getByRole('button', { name: 'New app of acme' }).waitFor()

  await people.getByLabel('Role of leo@example.com').selectOption('owner')
  await expect.poll(async () => { await other.reload(); return other.getByRole('button', { name: 'People of acme' }).isVisible().catch(() => false) }).toBe(true)
  await people.getByRole('button', { name: 'Take leo@example.com out' }).click()
  await expect.poll(() => people.getByRole('listitem').count()).toBe(0)
  await other.reload()
  await other.getByRole('heading', { name: 'There is no project for you yet' }).waitFor()

  // Without the account, the page asks to enter.
  await people.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('button', { name: 'Server' }).click()
  const accounts = page.getByRole('dialog', { name: 'Server' })
  expect(await accounts.getByLabel('Mail server').inputValue()).toBe('127.0.0.1')
  await accounts.getByRole('button', { name: 'Delete the account leo@example.com' }).click()
  await accounts.getByRole('button', { name: 'Delete the account', exact: true }).click()
  await expect.poll(() => accounts.getByRole('listitem').count()).toBe(1)
  await other.evaluate(() => window.dispatchEvent(new Event('focus')))
  await other.getByRole('heading', { name: 'Enter in onesight' }).waitFor()
  await context.close()

  // Nobody is left without an administrator.
  allow(/422/)
  await accounts.getByLabel('ana@example.com is an administrator').click()
  await accounts.getByText('It is the only administrator').waitFor()
  expect(await accounts.getByLabel('ana@example.com is an administrator').isChecked()).toBe(true)
})

it('enters with a passkey', async () => {
  const devices = await page.context().newCDPSession(page)
  await devices.send('WebAuthn.enable', { enableUI: false })
  await devices.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  })
  await setUp()
  await page.getByRole('button', { name: 'ana@example.com' }).click()
  const account = page.getByRole('dialog', { name: 'Your account' })
  await account.getByRole('form', { name: 'New passkey' }).getByLabel('Name').fill('Laptop')
  await account.getByRole('button', { name: 'Add a passkey' }).click()
  await account.getByRole('button', { name: 'Delete the passkey Laptop' }).waitFor()

  const token = account.getByRole('form', { name: 'New token' })
  await token.getByLabel('Name').fill('Claude')
  await token.getByLabel('Project').selectOption('acme')
  await token.getByRole('button').click()
  const command = (await account.locator('.command').textContent())!
  const list = await fetch(`${own.url}acme/apps/web/-/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: /Bearer onesight_[\w-]+/.exec(command)![0] }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
  })
  expect(list.status).toBe(200)

  // The browser offers it by itself, and this one accepts at once.
  const entered = () => page.waitForResponse((response) => response.url().endsWith('/api/account/passkey/enter') && response.ok())
  await Promise.all([entered(), account.getByRole('button', { name: 'Leave' }).click()])
  await page.getByRole('region', { name: 'acme' }).waitFor()
  // Or with the button, where it cannot offer it.
  await page.addInitScript(() => { if ('PublicKeyCredential' in window) PublicKeyCredential.isConditionalMediationAvailable = async () => false })
  await page.reload()
  await page.getByRole('button', { name: 'ana@example.com' }).click()
  await account.getByRole('listitem').filter({ hasText: 'Used on' }).first().waitFor()
  await account.getByRole('button', { name: 'Leave' }).click()
  await Promise.all([entered(), page.getByRole('button', { name: 'Use a passkey' }).click()])
  await page.getByRole('region', { name: 'acme' }).waitFor()
})
