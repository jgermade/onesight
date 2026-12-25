import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const run = promisify(execFile)
const script = fileURLToPath(new URL('../setup.sh', import.meta.url))
let home: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'onesight-setup-'))
  // What the script calls, with a note of each call. `curl` is the real one, except for asking to the program.
  await command('docker', 'echo "docker $*" >>"$HOME/calls"; [ -e "$HOME/docker" ] || exit 1; case "$1" in inspect) [ -e "$HOME/container" ] || exit 1; case "$*" in *Config.Image*) cat "$HOME/container" ;; *Mounts*) echo "$HOME/designs" ;; *PortBindings*) echo 4400/tcp ;; esac ;; esac')
  await command('systemctl', 'echo "systemctl $*" >>"$HOME/calls"; [ -e "$HOME/systemd" ]')
  await command('helm', 'echo "helm $*" >>"$HOME/calls"; case "$1" in list) cat "$HOME/chart" 2>/dev/null ;; esac; exit 0')
  await command('kubectl', '[ -e "$HOME/cluster" ] || exit 1; case "$1" in config) echo mine ;; logs) echo "use this code" ;; esac')
  await command('curl', 'case "$*" in *http://127.0.0.1:*) exit 0 ;; *) PATH="${PATH#*:}" exec curl "$@" ;; esac')
  await command('cosign', 'echo "cosign $1" >>"$HOME/calls"; [ ! -e "$HOME/forged" ]')
  for (const version of ['v1.0.0', 'v1.1.0']) await release(version)
})
afterEach(() => rm(home, { recursive: true }))

async function command(name: string, code: string): Promise<void> {
  await mkdir(join(home, 'bin'), { recursive: true })
  await writeFile(join(home, 'bin', name), `#!/bin/sh\n${code}\n`)
  await chmod(join(home, 'bin', name), 0o755)
}
async function release(version: string): Promise<void> {
  const directory = join(home, 'releases/download', version)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'onesight'), `#!/bin/sh\necho "onesight ${version.slice(1)}"\n`)
  await chmod(join(directory, 'onesight'), 0o755)
  const sums: string[] = []
  for (const target of ['x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu', 'aarch64-apple-darwin']) {
    const file = `onesight-${version}-${target}.tar.gz`
    await run('tar', ['-czf', join(directory, file), '-C', directory, 'onesight'])
    sums.push(`${createHash('sha256').update(await readFile(join(directory, file))).digest('hex')}  ${file}\n`)
  }
  await writeFile(join(directory, 'SHA256SUMS.txt'), sums.join(''))
  await writeFile(join(directory, 'SHA256SUMS.txt.sigstore.json'), '{}')
}
/** Without a terminal, so it does not ask. */
async function setup(...options: string[]): Promise<{ code: number; text: string }> {
  const environment = { HOME: home, PATH: `${home}/bin:${process.env.PATH}`, ONESIGHT_RELEASES: `file://${home}/releases` }
  return run('sh', [script, ...options, '--yes'], { env: environment }).then(({ stderr }) => ({ code: 0, text: stderr }), (error) => ({ code: error.code, text: error.stderr }))
}
const calls = async (): Promise<string> => {
  const made = await readFile(join(home, 'calls'), 'utf8').catch(() => '')
  await rm(join(home, 'calls'), { force: true })
  return made.replaceAll(home, '~')
}
const program = () => run(join(home, '.local/bin/onesight'), ['--version']).then(({ stdout }) => stdout.trim(), () => undefined)
const having = (...names: string[]) => Promise.all(names.map((name) => writeFile(join(home, name), '')))

describe('the program', () => {
  it('is installed, updated and uninstalled', async () => {
    const { code, text } = await setup('install', '--version', '1.0.0')
    expect([code, text]).toEqual([0, expect.stringContaining(`onesight "${home}/designs" --home --port 4310`)])
    expect(await program()).toBe('onesight 1.0.0')
    expect((await setup('install', '--version', 'v1.1.0')).text).toContain('onesight v1.0.0 is installed already (binary)')
    expect((await setup('update', '--version', 'v1.1.0')).text).toContain('onesight is now v1.1.0. It was v1.0.0.')
    expect(await program()).toBe('onesight 1.1.0')
    expect((await setup('update', '--version', 'v1.1.0')).text).toContain('is the one that you have')

    await writeFile(join(home, 'designs/mine.html'), 'a')
    expect((await setup('uninstall')).code).toBe(0)
    expect([await program(), await readFile(join(home, 'designs/mine.html'), 'utf8')]).toEqual([undefined, 'a'])
    expect((await setup('uninstall')).text).toContain('onesight is not installed.')
  })

  it('is only installed if it is the one that was released', async () => {
    await having('forged')
    expect((await setup('install', '--version', 'v1.0.0')).text).toContain('The signature of the release v1.0.0 is not right.')
    await rm(join(home, 'forged'))
    const sums = join(home, 'releases/download/v1.0.0/SHA256SUMS.txt')
    await writeFile(sums, (await readFile(sums, 'utf8')).replaceAll(/^\w{8}/gm, '00000000'))
    const { code, text } = await setup('install', '--version', 'v1.0.0')
    expect([code, text]).toEqual([1, expect.stringContaining('What was downloaded is not what was released.')])
    expect((await setup('install', '--version', 'v9.0.0')).text).toContain('The release v9.0.0 could not be downloaded.')
    expect(await program()).toBeUndefined()
  })

  it('starts with the session', async () => {
    await having('systemd')
    const directory = join(home, 'My designs')
    expect((await setup('install', '--version', 'v1.0.0', '--service', '--directory', directory, '--port', '4400')).text).toContain('onesight is at http://127.0.0.1:4400/')
    const unit = join(home, '.config/systemd/user/onesight.service')
    expect(await readFile(unit, 'utf8')).toContain(`ExecStart="${home}/.local/bin/onesight" "${directory}" --home --port 4400\n`)
    expect(await calls()).toContain('systemctl --user enable --quiet onesight\nsystemctl --user restart onesight\n')
    await setup('update', '--version', 'v1.1.0')
    expect(await calls()).toContain('systemctl --user try-restart onesight')
    await setup('uninstall')
    expect(await calls()).toContain('systemctl --user disable --quiet --now onesight')
    expect(await stat(unit).catch(() => undefined)).toBeUndefined()
  })
})

describe('the container', () => {
  it('is installed for this machine and this user, updated as it was, and uninstalled', async () => {
    await having('docker')
    const { text } = await setup('install', '--method', 'docker', '--version', 'v1.0.0')
    expect(text).toContain('onesight is at http://127.0.0.1:4310/')
    const user = `${process.getuid!()}:${process.getgid!()}`
    expect(await calls()).toContain(`docker run -d --name onesight --init --restart unless-stopped --user ${user} -p 127.0.0.1:4310:4310 -v ~/designs:/designs ghcr.io/jgermade/onesight:v1.0.0 /designs --home --port 4310\n`)

    await writeFile(join(home, 'container'), 'ghcr.io/jgermade/onesight:v1.0.0\n')
    expect((await setup('update', '--version', 'v1.1.0')).text).toContain('onesight is now v1.1.0. It was v1.0.0.')
    expect(await calls()).toMatch(/docker pull \S+:v1.1.0\n[^]*docker rm -f onesight\ndocker run .* -p 127.0.0.1:4400:4400 -v ~\/designs:\/designs .*:v1.1.0 \/designs --home --port 4400\n/)
    await setup('uninstall')
    expect(await calls()).toContain('docker rm -f onesight\ndocker rmi ghcr.io/jgermade/onesight:v1.0.0\n')
  })

  it('needs Docker', async () => {
    expect((await setup('install', '--method', 'docker')).text).toContain('Docker is not running')
  })
})

describe('the chart', () => {
  const upgrade = (version: string) => `helm upgrade --install onesight oci://ghcr.io/jgermade/charts/onesight --version ${version} --namespace design --create-namespace --reset-then-reuse-values --wait --timeout 5m`
  const helm = (...options: string[]) => setup(...options, '--method', 'helm', '--namespace', 'design')

  it('is installed with its address, updated with what it had, and uninstalled', async () => {
    await having('cluster')
    expect((await helm('install', '--version', 'v1.0.0')).text).toContain('It needs an address')
    await calls()
    const { code, text } = await helm('install', '--version', 'v1.0.0', '--domain', 'design.example.com', '--ingress-class', 'nginx', '--tls-issuer', 'letsencrypt')
    expect([code, text]).toEqual([0, expect.stringMatching(/The cluster is mine, and the namespace design\.[^]*use this code/)])
    expect(await calls()).toContain(`${upgrade('1.0.0')} --set domain=design.example.com --set ingress.enabled=true --set ingress.className=nginx --set-string ingress.annotations.cert-manager\\.io/cluster-issuer=letsencrypt --set ingress.tlsSecret=onesight-tls\n`)

    await writeFile(join(home, 'chart'), '[{"name":"onesight","namespace":"design","status":"deployed","chart":"onesight-1.0.0","app_version":"v1.0.0"}]')
    expect((await helm('update', '--version', 'v1.1.0')).text).toContain('onesight is now v1.1.0. It was v1.0.0.')
    expect(await calls()).toContain(`${upgrade('1.1.0')}\n`)
    await helm('uninstall')
    expect(await calls()).toContain('helm uninstall onesight --namespace design --wait\n')
  })

  it('needs a cluster, and names that Kubernetes takes', async () => {
    expect((await helm('install', '--domain', 'a.example.com')).text).toContain('It needs helm and kubectl')
    await having('cluster')
    expect((await helm('install', '--domain', 'https://a.example.com')).text).toContain('is not a name for Kubernetes')
    expect((await helm('install', '--domain', 'a.example.com', '--tls-secret', 'a')).text).toContain('Give --ingress-class too.')
  })
})

it('says what is wrong in the options', async () => {
  expect((await setup('install', '--method', 'snap')).text).toContain('The method is binary, docker or helm.')
  expect((await setup('install', '--port', '80;ls')).text).toContain('is not a port')
  expect((await setup('install', '--version', '../v1')).text).toContain('is not a version')
  expect((await setup('install', '--version', 'v1.0.0', '--directory', join(home, 'a$(ls)'))).text).toContain('The directory cannot have')
  expect((await setup('--nothing')).text).toContain('There is no option "--nothing".')
  expect((await setup()).text).toContain('Say what to do')
})
