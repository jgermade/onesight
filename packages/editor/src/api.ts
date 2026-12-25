/** Whether the session ended. The page is asked again, which goes to the one to enter. */
export function leftOut(response: Response): boolean {
  if (response.status === 401) location.reload()
  return response.status === 401
}

/** What the server answers, or an error that people can read. With a body, it changes something. */
export async function ask<Answer = unknown>(path: string, body?: unknown): Promise<Answer> {
  const response = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .catch(() => { throw new Error('There is no connection with onesight.') })
  const answer = (await response.json().catch(() => ({ error: 'It could not be done. The onesight process tells why.' }))) as Answer | { error: string }
  if (typeof answer === 'object' && answer !== null && 'error' in answer) throw new Error(answer.error)
  return answer as Answer
}

export interface MailServer {
  host: string
  port: number
  from: string
  username: string
  password: string
  tls: 'starttls' | 'tls' | 'none'
}

/** What is in the fields of `MailFields`. */
export function mailIn(form: HTMLFormElement): MailServer {
  const text = (name: string): string => String(new FormData(form).get(name) ?? '').trim()
  return { host: text('host'), port: Number(text('port')), from: text('from'), username: text('username'), password: text('password'), tls: text('tls') as MailServer['tls'] }
}
