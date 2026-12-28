import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findByWords } from '@/lib/ai/find'

const node = (name: string, more: Record<string, unknown> = {}) => ({ properties: { name, ...more } })
const all = [
  node('Edit video thumbnails'),
  node('Set up the payment account', { notes: 'Check the tax rate first.' }),
  node('Reply to client', { status: 'done' }),
  node('Reply to client about the contract', { status: 'todo' }),
  node('Écrire le café'),
  node('اتصل بالبنك'),
  node('Gym'),
]
const find = (q: string) => findByWords(all, q).map((n) => (n.properties as { name: string }).name)

test('words in any order, with any ending, in the name or the notes', () => {
  assert.deepEqual(find('thumbnail video'), ['Edit video thumbnails'])
  assert.deepEqual(find('taxes'), ['Set up the payment account'])
  assert.deepEqual(find('client replies'), ['Reply to client about the contract', 'Reply to client'], 'open before done')
  assert.deepEqual(find('café'), ['Écrire le café'])
  assert.deepEqual(find('بالبنك'), ['اتصل بالبنك'])
  assert.deepEqual(find('go to the gym'), ['Gym'], 'small words find nothing')
})

test('different words, field names and nothing at all find nothing', () => {
  for (const q of ['gymnastics', 'conference', 'status', 'notes', '', '  ?']) assert.deepEqual(find(q), [], q)
})
