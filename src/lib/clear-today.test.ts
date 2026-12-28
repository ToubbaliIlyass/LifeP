import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const url = `file:${join(mkdtempSync(join(tmpdir(), 'acture-clear-')), 'test.db')}`
const today = '2026-12-28' // a Monday
let q: typeof import('@/lib/graph/queries')
let clearToday: typeof import('@/lib/clear-today').clearToday
let u = 0

before(async () => {
  process.env.TURSO_DATABASE_URL = url
  await migrate(drizzle({ connection: { url } }), { migrationsFolder: 'drizzle' })
  q = await import('@/lib/graph/queries')
  ;({ clearToday } = await import('@/lib/clear-today'))
  const { db } = await import('@/lib/db')
  const { users } = await import('@/lib/db/schema')
  u = (await db.insert(users).values({ name: 'T' }).returning().get()).id
})

test('the rest of Today goes, once, and what must stay stays', async () => {
  const task = async (name: string, props: Record<string, unknown>) => (await q.createNode(u, 'Task', { name, status: 'todo', dueDate: today, ...props })).id
  const day = async (id: number) => ((await q.getNodeById(u, id))!.properties as { dueDate: string }).dueDate
  const gym = await task('Gym', { recurrence: { frequency: 'daily' } })
  const plain = await task('Invoices', {})
  const late = await task('Left over', { dueDate: '2026-12-20' })
  const daily = await task('Read', { recurrence: { frequency: 'daily' } })
  const weekly = await task('Review', { recurrence: { frequency: 'weekly', daysOfWeek: [1] } })
  const dueNow = await task('Tax return', { deadline: today })
  const isha = await task('Isha', { prayer: 'isha', recurrence: { frequency: 'daily' } })
  const friday = await task('Friday thing', { dueDate: '2027-01-01' })
  const block = await q.createNode(u, 'TimeBlock', { date: today, startTime: '16:00', endTime: '16:30', firmness: 'hard' })
  await q.createEdge(u, block.id, plain)
  const days = () => Promise.all([gym, plain, late, daily, weekly, dueNow, isha, friday].map(day))
  const before = await days()

  const wrong = await clearToday(u, [gym, friday], today)
  assert.equal(wrong.ok, false)
  assert.deepEqual(await days(), before, 'a wrong id moves nothing')

  const r = await clearToday(u, [gym], today)
  assert.ok(r.ok)
  assert.deepEqual([r.moved.sort(), r.skipped.sort(), r.stayed], [['Invoices', 'Left over'], ['Read', 'Review'], ['Tax return']])
  const after = [today, '2026-12-29', '2026-12-29', '2026-12-29', '2027-01-04', today, today, '2027-01-01']
  assert.deepEqual(await days(), after)
  assert.equal(((await q.getNodeById(u, block.id))!.properties as { date: string }).date, '2026-12-29', 'its time goes with it')

  assert.deepEqual(await clearToday(u, [gym], today), { ok: true, moved: [], skipped: [], stayed: ['Tax return'] })
  assert.deepEqual(await days(), after, 'asked twice, moved once')
})
