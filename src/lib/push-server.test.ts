import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * Pushed reminders against a throwaway database and a pretend push service:
 * on the person's own clock, once each, and tried again when a send fails.
 */
const dir = mkdtempSync(join(tmpdir(), 'acture-push-'))
process.env.TURSO_DATABASE_URL = `file:${join(dir, 'test.db')}`
process.env.TURSO_AUTH_TOKEN = ''
process.env.DEV_TEST_LOGIN = '1'

let q: typeof import('@/lib/graph/queries')
let push: typeof import('@/lib/push-server')
let settings: typeof import('@/lib/settings')
let reset: typeof import('@/app/api/graph/reset/route')
let userId = 0

before(async () => {
  const { createClient } = await import('@libsql/client')
  const { drizzle } = await import('drizzle-orm/libsql')
  const { migrate } = await import('drizzle-orm/libsql/migrator')
  await migrate(drizzle(createClient({ url: process.env.TURSO_DATABASE_URL! })), { migrationsFolder: join(process.cwd(), 'drizzle') })
  q = await import('@/lib/graph/queries')
  push = await import('@/lib/push-server')
  settings = await import('@/lib/settings')
  reset = await import('@/app/api/graph/reset/route')
  userId = (await (await import('@/lib/auth/getCurrentUser')).getCurrentUser())!.id
})
after(() => rmSync(dir, { recursive: true, force: true }))

const wipe = () => reset.POST(new Request('http://x/', { method: 'POST', body: JSON.stringify({ everything: true }) }))
beforeEach(async () => {
  await wipe()
  await settings.writeSettings(userId, { timeZone: 'Africa/Casablanca', remindDoDateAt: null, remindSummaryAt: null })
})

const sub = (name: string) => ({ endpoint: `https://push.example/${name}`, keys: { p256dh: 'p', auth: 'a' } })
const device = (name: string) => push.saveDevice(userId, sub(name), name)
const devices = () => q.getNodes(userId, { type: push.PUSH_TYPE })
const utc = (h: number, m: number) => new Date(Date.UTC(2026, 11, 23, h, m))
const reminderAt = (time: string, over: Record<string, unknown> = {}) =>
  q.createNode(userId, 'Task', { name: 'Call mom', status: 'todo', dueDate: '2026-12-23', reminder: time, ...over })

/** A push service: `fail` says which status a device's sends get. */
function service(fail: Record<string, number | 'offline'> = {}) {
  const got: string[] = []
  const send = async (s: { endpoint: string }) => {
    const name = s.endpoint.split('/').pop()!
    const f = fail[name]
    if (f === 'offline') throw new Error('ECONNRESET')
    if (f) throw Object.assign(new Error('refused'), { statusCode: f })
    got.push(name)
  }
  return { got, send, fail }
}

test('a reminder in Casablanca goes out at its time there, on UTC+0', async () => {
  await device('phone')
  await reminderAt('10:00')
  const s = service()
  await push.dispatchFor(userId, utc(9, 1), s.send) // what old zone data calls 10:01
  assert.deepEqual(s.got, [])
  await push.dispatchFor(userId, utc(10, 0), s.send)
  await push.dispatchFor(userId, utc(10, 1), s.send)
  assert.deepEqual(s.got, ['phone'])
})

test('a send that fails for the moment is tried again, on that device only', async () => {
  await device('phone'); await device('mac')
  await reminderAt('10:00')
  const s = service({ phone: 503 })
  await push.dispatchFor(userId, utc(10, 0), s.send)
  assert.deepEqual(s.got, ['mac'])
  s.fail.phone = 'offline'
  await push.dispatchFor(userId, utc(10, 1), s.send)
  assert.deepEqual(s.got, ['mac'])
  delete s.fail.phone
  await push.dispatchFor(userId, utc(10, 2), s.send)
  await push.dispatchFor(userId, utc(10, 3), s.send)
  assert.deepEqual(s.got, ['mac', 'phone'])
})

test('what is owed is dropped once done, once too old, or once the device is gone', async () => {
  await device('phone')
  const t = await reminderAt('10:00')
  const s = service({ phone: 500 })
  await push.dispatchFor(userId, utc(10, 0), s.send)
  const now = (await q.getNodeById(userId, t.id))!
  await q.updateNode(userId, t.id, { ...(now.properties as object), status: 'done' })
  delete s.fail.phone
  await push.dispatchFor(userId, utc(10, 1), s.send)
  assert.deepEqual(s.got, [], 'done meanwhile')

  await reminderAt('11:00')
  s.fail.phone = 500
  await push.dispatchFor(userId, utc(11, 0), s.send)
  delete s.fail.phone
  await push.dispatchFor(userId, utc(15, 30), s.send)
  assert.deepEqual(s.got, [], 'four hours on')

  await reminderAt('16:00')
  s.fail.phone = 410
  await push.dispatchFor(userId, utc(16, 0), s.send)
  assert.equal((await devices()).length, 0)
})

test('two runs at once send one', async () => {
  await device('phone')
  await reminderAt('10:00')
  await settings.writeSettings(userId, { remindSummaryAt: '10:00' })
  const s = service()
  await Promise.all([1, 2, 3].map(() => push.dispatchFor(userId, utc(10, 0), s.send)))
  assert.equal(s.got.length, 2) // the reminder, and the morning summary
})

test('a job that stopped for half an hour still sends what was set by hand, not what was automatic', async () => {
  await device('phone')
  await reminderAt('10:00')
  await q.createNode(userId, 'Task', { name: 'Tidy', status: 'todo', dueDate: '2026-12-23' })
  await settings.writeSettings(userId, { remindDoDateAt: '09:55' })
  const s = service()
  assert.equal(await push.dispatchFor(userId, utc(10, 30), s.send), 1)
  assert.deepEqual(s.got, ['phone'])
})

test('a device told about twice is one, unwritten; and it comes back after Start over', async () => {
  await device('phone')
  const [first] = await devices()
  await device('phone')
  const [again] = await devices()
  assert.equal(again.updatedAt, first.updatedAt)
  assert.equal((await devices()).length, 1)
  await wipe()
  assert.equal((await devices()).length, 0)
  await device('phone')
  assert.equal((await devices()).length, 1)
})

test('settings saved at the same moment both stay, in one node, and null is a value', async () => {
  await wipe()
  await Promise.all([
    settings.writeSettings(userId, { timeZone: 'Africa/Casablanca' }),
    settings.writeSettings(userId, { archiveSweepDay: '2026-12-23' }),
    settings.writeSettings(userId, { remindDoDateAt: null, profile: { name: "O'Neil \"é\"", about: '', tone: 'gentle' } }),
  ])
  assert.equal((await q.getNodes(userId, { type: 'Settings' })).length, 1)
  const s = await settings.readSettings(userId)
  assert.equal(s.timeZone, 'Africa/Casablanca')
  assert.equal(s.archiveSweepDay, '2026-12-23')
  assert.equal(s.remindDoDateAt, null)
  assert.equal(s.profile.name, "O'Neil \"é\"")
  assert.equal(s.remindSummaryAt, '08:00')
})

test('a device told to the server twice at once is one device, and one sent twice before is rung once', async () => {
  // Two tabs opened after "Start over", each on its first load.
  await Promise.all([device('phone'), device('phone'), device('phone')])
  assert.equal((await devices()).length, 1)
  await q.createNode(userId, push.PUSH_TYPE, sub('phone'))
  await reminderAt('10:00')
  const s = service()
  await push.dispatchFor(userId, utc(10, 0), s.send)
  await push.dispatchFor(userId, utc(10, 1), s.send)
  assert.deepEqual(s.got, ['phone'])
})
