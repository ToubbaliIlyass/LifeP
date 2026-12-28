import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/* What Tuck is shown with every message: it adds again what it cannot see. */
const url = `file:${join(mkdtempSync(join(tmpdir(), 'acture-context-')), 'test.db')}`
const clock = { date: '2026-12-28', minutes: 600 } // a Monday
let q: typeof import('@/lib/graph/queries')
let show: (userId: number) => Promise<string>
let newUser: () => Promise<number>

before(async () => {
  process.env.TURSO_DATABASE_URL = url
  await migrate(drizzle({ connection: { url } }), { migrationsFolder: 'drizzle' })
  q = await import('@/lib/graph/queries')
  const { db } = await import('@/lib/db')
  const { users } = await import('@/lib/db/schema')
  const { buildContextSnapshot } = await import('@/lib/ai/context')
  show = (id) => buildContextSnapshot(id, clock, 'UTC')
  newUser = async () => (await db.insert(users).values({ name: 'T' }).returning().get()).id
})

const section = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to))

test('all of Today is shown, as today, however many newer to-dos there are', async () => {
  const u = await newUser()
  const task = (name: string, props: Record<string, unknown> = {}) => q.createNode(u, 'Task', { name, status: 'todo', ...props })
  const list = await q.createNode(u, 'Project', { name: 'Shop', status: 'active' })
  const pins = await task('First 15 pins', { dueDate: clock.date, notes: 'Link them\nto the shop' })
  await q.createEdge(u, pins.id, list.id)
  await task('Left over', { dueDate: '2026-12-26' })
  await task('Gone already', { dueDate: clock.date, status: 'done', completedAt: '2026-12-28T08:00:00Z' })
  await task('Landing page', { dueDate: '2026-12-31' })
  await q.createNode(u, 'Event', { name: 'Dentist', date: '2026-12-31', time: '15:00', duration: 45 })
  await task('Parked', { someday: true })
  for (let i = 0; i < 230; i++) await task(`Later ${i}`)

  const text = await show(u)
  const today = section(text, 'On Today now', 'The next days')
  assert.match(today, /Monday 2026-12-28\): 2 to-dos/)
  assert.match(today, new RegExp(`${pins.id} · First 15 pins \\(in Shop\\) -- Link them to the shop`))
  assert.match(today, /Left over \(since 2026-12-26\)/)
  assert.match(today, /Already done today: \d+ · Gone already/)
  assert.match(text, /Thursday 2026-12-31:\n  \d+ · 15:00 Dentist \(Event\)\n  \d+ · Landing page/)
  assert.match(text, /Tomorrow, Tuesday 2026-12-29: nothing dated/)
  assert.match(text, /Later 229/)
  assert.match(text, /Not shown: 31 more open to-dos/, 'what is cut is said to be cut')
  assert.equal(text.split('First 15 pins').length, 2, 'nothing is listed twice')
})

test('prayers are set apart, and nothing private or of another account is shown', async () => {
  const [u, other] = [await newUser(), await newUser()]
  await q.createNode(u, 'Settings', { prayer: { enabled: true, method: 'morocco', madhab: 'standard' }, weather: { lat: 33.57, lon: -7.59 } })
  await q.createNode(u, 'Task', { name: 'Isha', status: 'todo', prayer: 'isha', recurrence: { frequency: 'daily' } })
  await q.createNode(u, 'ApiToken', { name: 'laptop token', hash: 'h-context' })
  await q.createNode(other, 'Task', { name: 'Not yours', status: 'todo', dueDate: clock.date })
  const text = await show(u)
  assert.match(text, /: 0 to-dos/)
  assert.match(text, /never move or skip one\): \d+ · Isha \d\d:\d\d/)
  assert.doesNotMatch(text, /laptop|Not yours/)
})
