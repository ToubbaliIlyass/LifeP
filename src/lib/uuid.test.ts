import test from 'node:test'
import assert from 'node:assert/strict'
import { uuid } from './uuid'

test('an id is a v4 UUID with or without crypto.randomUUID', (t) => {
  const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  assert.match(uuid(), V4)
  Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true })
  t.after(() => { delete (crypto as { randomUUID?: unknown }).randomUUID })
  const made = new Set(Array.from({ length: 200 }, uuid))
  assert.equal(made.size, 200)
  for (const id of made) assert.match(id, V4)
})
