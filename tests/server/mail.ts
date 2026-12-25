import type { Server } from 'node:net'
import { createServer } from 'node:net'

export interface Mail { readonly to: string; readonly text: string }

/** A mail server that keeps what it gets. */
export class MailBox {
  readonly received: Mail[] = []
  private server: Server | undefined
  port = 0

  async open(): Promise<void> {
    this.server = createServer((socket) => {
      let to = ''
      let text: string | undefined
      let rest = ''
      const say = (line: string) => socket.write(`${line}\r\n`)
      say('220 mail')
      socket.on('error', () => {})
      socket.on('data', (data) => {
        rest += data
        for (let end = rest.indexOf('\r\n'); end >= 0; end = rest.indexOf('\r\n')) {
          const line = rest.slice(0, end)
          rest = rest.slice(end + 2)
          if (text !== undefined) {
            if (line === '.') {
              this.received.push({ to, text })
              text = undefined
              say('250 kept')
            } else text += `${line}\n`
          } else if (line === 'DATA') {
            text = ''
            say('354 go on')
          } else {
            to = /^RCPT TO:<(.+)>/.exec(line)?.[1] ?? to
            say(line === 'QUIT' ? '221 bye' : '250 ok')
          }
        }
      })
    })
    await new Promise<void>((done) => this.server!.listen(0, '127.0.0.1', done))
    this.port = (this.server.address() as { port: number }).port
  }
  close(): Promise<void> {
    return new Promise((done) => { this.server!.close(() => done()) })
  }

  /** The next one for somebody, which is taken from the box. */
  async next(to: string): Promise<string> {
    for (let tries = 0; tries < 200; tries++) {
      const at = this.received.findIndex((mail) => mail.to === to)
      if (at >= 0) return this.received.splice(at, 1)[0]!.text
      await new Promise((done) => setTimeout(done, 20))
    }
    throw new Error(`There is no mail for ${to}.`)
  }
  async code(to: string): Promise<string> {
    return /^(\d{6}) is your code to enter/m.exec(await this.next(to))![1]!
  }
}

/** A port that nobody uses. */
export async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as { port: number }
  await new Promise((done) => server.close(done))
  return port
}
