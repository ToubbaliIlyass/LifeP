import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDecipheriv, createSecretKey, randomBytes, webcrypto } from 'node:crypto'
import { CryptError, SEALED, escapePlain, parseMasterKey, seal, unescapePlain, unseal, unwrapKey, wrapKey, writesEncrypted } from '@/lib/crypt'

const raw = randomBytes(32)
const key = createSecretKey(raw)
const place = { userId: 7, table: 'nodes', field: 'name', rowId: 3 }
const env = (vars: Record<string, string | undefined>) => {
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v
}

test('the cipher is AES-256-GCM: NIST test vectors open with the same parameters', () => {
  // GCM specification, test cases 14 and 15 (256-bit key, 96-bit nonce).
  const open = (k: string, iv: string, c: string, t: string) => {
    const d = createDecipheriv('aes-256-gcm', Buffer.from(k, 'hex'), Buffer.from(iv, 'hex'), { authTagLength: 16 })
    d.setAuthTag(Buffer.from(t, 'hex'))
    return Buffer.concat([d.update(Buffer.from(c, 'hex')), d.final()]).toString('hex')
  }
  assert.equal(open('00'.repeat(32), '00'.repeat(12), 'cea7403d4d606b6e074ec5d3baf39d18', 'd0d1c8a799996bf0265b98b5d48ab919'), '00'.repeat(16))
})

test('another implementation (Web Crypto) reads what we write, and we read what it writes', async () => {
  const subtle = webcrypto.subtle
  const other = await subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
  const aad = (bound: number | null) => Buffer.from(JSON.stringify(['acture', 1, 'abcd1234', 7, 'nodes', 'name', bound]))
  const value = { text: 'héllo ✓', n: [1, null, true] }

  const parts = seal(key, 'abcd1234', place, value).slice(SEALED.length).split('.')
  assert.equal(parts.length, 4)
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(parts[2], 'base64url'), additionalData: aad(3), tagLength: 128 }, other, Buffer.from(parts[3], 'base64url'))
  assert.deepEqual(JSON.parse(Buffer.from(plain).toString()), value)

  const iv = randomBytes(12)
  const made = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(null), tagLength: 128 }, other, Buffer.from(JSON.stringify(value)))
  assert.deepEqual(unseal(key, place, `${SEALED}abcd1234.n.${iv.toString('base64url')}.${Buffer.from(made).toString('base64url')}`), value)
})

test('every value gets its own nonce', () => {
  const seen = new Set(Array.from({ length: 2000 }, () => seal(key, 'k', place, 'same').split('.')[3]))
  assert.equal(seen.size, 2000)
})

test('any change to a stored value, and any other place, is refused', () => {
  const stored = seal(key, 'abcd1234', place, 'secret')
  assert.equal(unseal(key, place, stored), 'secret')
  const parts = stored.split('.')
  const flip = (i: number) => {
    const p = [...parts]
    const b = Buffer.from(p[i], 'base64url'); b[0] ^= 1
    p[i] = b.toString('base64url')
    return p.join('.')
  }
  assert.equal(parts.length, 5)
  for (const bad of [flip(3), flip(4), stored.slice(0, -4), stored.replace('abcd1234', 'abcd1235'), stored.replace('.r.', '.n.'), `${SEALED}x`]) {
    assert.throws(() => unseal(key, place, bad), CryptError, bad)
  }
  for (const elsewhere of [{ ...place, userId: 8 }, { ...place, field: 'notes' }, { ...place, table: 'edges' }, { ...place, rowId: 4 }, { ...place, rowId: undefined }]) {
    assert.throws(() => unseal(key, elsewhere, stored), CryptError, JSON.stringify(elsewhere))
  }
  assert.throws(() => unseal(createSecretKey(randomBytes(32)), place, stored), CryptError)
  // Written before its row had an id: opens on any row of the same user and field, and nowhere else.
  const unbound = seal(key, 'k', { ...place, rowId: undefined }, 'secret')
  assert.equal(unseal(key, { ...place, rowId: 99 }, unbound), 'secret')
  assert.throws(() => unseal(key, { ...place, userId: 8 }, unbound), CryptError)
})

test('an error says what is wrong without the value', () => {
  try { unseal(key, { ...place, userId: 8 }, seal(key, 'k', place, 'PRIVATE')); assert.fail() }
  catch (e) { assert.ok(!(e as Error).message.includes('PRIVATE') && !(e as Error).message.includes(SEALED)) }
})

test('the master key is exactly 32 bytes of base64', () => {
  const good = randomBytes(32).toString('base64')
  assert.equal(parseMasterKey(good).id.length, 8)
  for (const bad of ['', 'abc', randomBytes(31).toString('base64'), randomBytes(33).toString('base64'), `${good}x`, good.slice(0, -1), raw.toString('hex')]) {
    assert.throws(() => parseMasterKey(bad), CryptError)
  }
})

test('a data key is wrapped by a master key and only for its user; the previous master key still opens it', () => {
  const [a, b] = [randomBytes(32).toString('base64'), randomBytes(32).toString('base64')]
  const dataKey = randomBytes(32)
  env({ ACTURE_MASTER_KEY: a, ACTURE_MASTER_KEY_PREVIOUS: undefined })
  const wrapped = wrapKey(parseMasterKey(a), 1, dataKey)
  assert.deepEqual(unwrapKey(1, wrapped).export(), dataKey)
  assert.throws(() => unwrapKey(2, wrapped), CryptError)
  env({ ACTURE_MASTER_KEY: b })
  assert.throws(() => unwrapKey(1, wrapped), /not configured/)
  env({ ACTURE_MASTER_KEY_PREVIOUS: a })
  assert.deepEqual(unwrapKey(1, wrapped).export(), dataKey)
  env({ ACTURE_MASTER_KEY: undefined, ACTURE_MASTER_KEY_PREVIOUS: undefined })
  assert.throws(() => unwrapKey(1, wrapped), /not set/)
})

test('encrypted writes need a key, and an unclear switch is refused', () => {
  env({ ACTURE_MASTER_KEY: undefined, ACTURE_ENCRYPT_WRITES: '1' })
  assert.throws(() => writesEncrypted(), CryptError)
  env({ ACTURE_ENCRYPT_WRITES: 'true' })
  assert.throws(() => writesEncrypted(), CryptError)
  env({ ACTURE_ENCRYPT_WRITES: '0' })
  assert.equal(writesEncrypted(), false)
  env({ ACTURE_ENCRYPT_WRITES: undefined })
  assert.equal(writesEncrypted(), false)
})

test('plain text that looks encrypted is marked, and comes back as it was', () => {
  for (const text of [`${SEALED}abc.r.x.y`, '\u0001p.hello', '\u0001', 'plain', '']) {
    const stored = escapePlain(text) as string
    assert.ok(!stored.startsWith(SEALED))
    assert.equal(unescapePlain(stored), text)
  }
  assert.equal(escapePlain(4), 4)
})
