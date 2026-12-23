import { createCipheriv, createDecipheriv, createHash, createSecretKey, randomBytes, type KeyObject } from 'node:crypto'

/*
 * The cryptography, and nothing about the database (src/lib/db/sealed.ts has
 * that). AES-256-GCM, a new random 96-bit nonce for every value, the full
 * 128-bit tag. See docs/encryption.md.
 *
 * A stored value is one of:
 *   \x01e1.<master key id>.<r|n>.<nonce>.<ciphertext + tag>   encrypted
 *   \x01p.<text>     text that itself starts with \x01, kept plain
 *   anything else    plain
 */
const MARK = '\u0001'
export const SEALED = `${MARK}e1.`
const ESCAPED = `${MARK}p.`
const WRAPPED = `${MARK}k1.`
const NONCE = 12
const TAG = 16

/** Never carries a value or a key: it ends up in server logs. */
export class CryptError extends Error {
  constructor(message: string) { super(`[encryption] ${message}`); this.name = 'CryptError' }
}

export interface MasterKey { id: string; key: KeyObject }

export function parseMasterKey(text: string, name = 'ACTURE_MASTER_KEY'): MasterKey {
  const raw = Buffer.from(text, 'base64')
  // Buffer skips what it cannot read: only the exact spelling of 32 bytes is taken.
  if (raw.length !== 32 || raw.toString('base64') !== text) throw new CryptError(`${name} must be exactly 32 bytes, base64 (openssl rand -base64 32)`)
  const id = createHash('sha256').update('acture-master-key-id').update(raw).digest('hex').slice(0, 8)
  return { id, key: createSecretKey(raw) }
}

const parsed = new Map<string, MasterKey>()
function fromEnv(name: string): MasterKey | undefined {
  const text = process.env[name]?.trim()
  if (!text) return undefined
  const known = parsed.get(text)
  if (known) return known
  const key = parseMasterKey(text, name)
  parsed.set(text, key)
  return key
}

/** The key in use, and the one being rotated away from. Both undefined: encryption is not set up. */
export const masterKeys = () => ({ current: fromEnv('ACTURE_MASTER_KEY'), previous: fromEnv('ACTURE_MASTER_KEY_PREVIOUS') })

/** Stage two of the rollout (docs/encryption.md). Anything unclear is refused rather than read as "off". */
export function writesEncrypted(): boolean {
  const v = process.env.ACTURE_ENCRYPT_WRITES?.trim() ?? ''
  if (v === '' || v === '0') return false
  if (v !== '1') throw new CryptError('ACTURE_ENCRYPT_WRITES must be 1, 0 or unset')
  if (!masterKeys().current) throw new CryptError('ACTURE_ENCRYPT_WRITES is on but ACTURE_MASTER_KEY is not set')
  return true
}

function encrypt(key: KeyObject, text: string, aad: string): string {
  const nonce = randomBytes(NONCE)
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG })
  cipher.setAAD(Buffer.from(aad))
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()])
  return `${nonce.toString('base64url')}.${body.toString('base64url')}`
}

function decrypt(key: KeyObject, nonceText: string, bodyText: string, aad: string): string {
  const nonce = Buffer.from(nonceText, 'base64url')
  const body = Buffer.from(bodyText, 'base64url')
  if (nonce.length !== NONCE || body.length < TAG) throw new CryptError('a stored value is damaged')
  try {
    const d = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG })
    d.setAAD(Buffer.from(aad))
    d.setAuthTag(body.subarray(body.length - TAG))
    return Buffer.concat([d.update(body.subarray(0, body.length - TAG)), d.final()]).toString('utf8')
  } catch {
    throw new CryptError('a stored value could not be decrypted: wrong key, or it was damaged or moved')
  }
}

/** Where a value lives. All of it is authenticated, so a value put anywhere else does not open. */
export interface Place { userId: number; table: string; field: string; rowId?: number }

// JSON, not joined text: a field name may hold any character.
const aadOf = (kid: string, p: Place, rowId: number | null) => JSON.stringify(['acture', 1, kid, p.userId, p.table, p.field, rowId])

export const isSealed = (v: unknown): v is string => typeof v === 'string' && v.startsWith(SEALED)

/** `value` is any JSON value; it comes back with the same type. `kid` names the master key of the day. */
export function seal(key: KeyObject, kid: string, place: Place, value: unknown): string {
  const bound = place.rowId !== undefined
  return `${SEALED}${kid}.${bound ? 'r' : 'n'}.${encrypt(key, JSON.stringify(value), aadOf(kid, place, place.rowId ?? null))}`
}

/** `place.rowId` is the row the value was read from; it counts only for a value bound to its row. */
export function unseal(key: KeyObject, place: Place, text: string): unknown {
  const parts = text.slice(SEALED.length).split('.')
  const [kid, bound, nonce, body] = parts
  if (parts.length !== 4 || (bound !== 'r' && bound !== 'n') || (bound === 'r' && place.rowId === undefined)) throw new CryptError('a stored value is damaged')
  return JSON.parse(decrypt(key, nonce, body, aadOf(kid, place, bound === 'r' ? place.rowId! : null)))
}

/** For storing as plain text: text that would read as one of the forms above is marked as plain. */
export const escapePlain = (v: unknown) => (typeof v === 'string' && v.startsWith(MARK) ? ESCAPED + v : v)
export const unescapePlain = (v: unknown) => (typeof v === 'string' && v.startsWith(ESCAPED) ? v.slice(ESCAPED.length) : v)

const wrapAad = (kid: string, userId: number) => JSON.stringify(['acture-datakey', 1, kid, userId])

/** A user's data key, encrypted by the master key: the only form it is stored in. */
export function wrapKey(master: MasterKey, userId: number, dataKey: Buffer): string {
  return `${WRAPPED}${master.id}.${encrypt(master.key, dataKey.toString('base64'), wrapAad(master.id, userId))}`
}

export const wrappedWith = (wrapped: string) => wrapped.slice(WRAPPED.length).split('.')[0]

export function unwrapKey(userId: number, wrapped: unknown): KeyObject {
  const { current, previous } = masterKeys()
  if (!current) throw new CryptError('there is encrypted data and ACTURE_MASTER_KEY is not set')
  const parts = typeof wrapped === 'string' && wrapped.startsWith(WRAPPED) ? wrapped.slice(WRAPPED.length).split('.') : []
  if (parts.length !== 3) throw new CryptError('a data key record is damaged')
  const [kid, nonce, body] = parts
  const master = [current, previous].find((m) => m?.id === kid)
  if (!master) throw new CryptError(`the data key is wrapped by master key ${kid}, and that key is not configured`)
  return createSecretKey(Buffer.from(decrypt(master.key, nonce, body, wrapAad(kid, userId)), 'base64'))
}
