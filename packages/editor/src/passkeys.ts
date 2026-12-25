import { ask } from './api'

interface Ceremony<Options> { readonly id: string; readonly options: Options }

export const HAS_PASSKEYS = typeof PublicKeyCredential === 'function' && 'parseRequestOptionsFromJSON' in PublicKeyCredential

/** Whether the browser can offer the passkeys in the field of the email. */
export const canOffer = async (): Promise<boolean> => HAS_PASSKEYS && (await PublicKeyCredential.isConditionalMediationAvailable?.()) === true

/** Enters with a passkey. `false` if the person did not choose one. */
export async function enterWithPasskey(isOffer: boolean, signal: AbortSignal): Promise<boolean> {
  const { id, options } = await ask<Ceremony<PublicKeyCredentialRequestOptionsJSON>>('api/account/passkey', {})
  const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(options)
  const credential = await navigator.credentials.get({ publicKey, signal, ...(isOffer && { mediation: 'conditional' as const }) }).catch(unlessClosed)
  if (!credential) return false
  await ask('api/account/passkey/enter', { id, credential: (credential as PublicKeyCredential).toJSON() })
  return true
}

/** `false` if the person did not go on. */
export async function addPasskey(name: string): Promise<boolean> {
  const { id, options } = await ask<Ceremony<PublicKeyCredentialCreationOptionsJSON>>('api/account/passkeys/start', {})
  const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(options)
  const credential = await navigator.credentials.create({ publicKey }).catch((error: unknown) => {
    if (error instanceof DOMException && error.name === 'InvalidStateError') throw new Error('This device has a passkey for your account already.')
    return unlessClosed(error)
  })
  if (!credential) return false
  await ask('api/account/passkeys', { id, name, credential: (credential as PublicKeyCredential).toJSON() })
  return true
}

function unlessClosed(error: unknown): null {
  if (error instanceof DOMException && ['NotAllowedError', 'AbortError'].includes(error.name)) return null
  throw error
}
