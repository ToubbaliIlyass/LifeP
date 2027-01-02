import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyOps, localId, Outbox, type Change, type Op, type Store } from './outbox'
import type { Todo, TodosPayload } from './todos'

/*
 * The outbox against the real route and a throwaway database, with the network
 * failing in every way that loses or doubles a change.
 */
const dir = mkdtempSync(join(tmpdir(), 'acture-outbox-'))
process.env.TURSO_DATABASE_URL = `file:${join(dir, 'test.db')}`
process.env.TURSO_AUTH_TOKEN = ''
process.env.DEV_TEST_LOGIN = '1'

let q: typeof import('@/lib/graph/queries')
let route: typeof import('@/app/api/outbox/route')
let user = 0
before(async () => {
  const { createClient } = await import('@libsql/client')
  const { drizzle } = await import('drizzle-orm/libsql')
  const { migrate } = await import('drizzle-orm/libsql/migrator')
  await migrate(drizzle(createClient({ url: process.env.TURSO_DATABASE_URL! })), { migrationsFolder: join(process.cwd(), 'drizzle') })
  q = await import('@/lib/graph/queries')
  route = await import('@/app/api/outbox/route')
  user = (await (await import('@/lib/auth/getCurrentUser')).getCurrentUser())!.id
})
after(() => rmSync(dir, { recursive: true, force: true }))

type Net = 'ok' | 'lost' | 'off' | '500' | '401'
let net: Net = 'ok'
let disk: Map<string, string>
let refusals: { op: Op; kept: boolean }[]
let open: Outbox[] = []
const store = (): Store => ({ keys: () => [...disk.keys()], get: (k) => disk.get(k) ?? null, set: (k, v) => { disk.set(k, v); return true }, remove: (k) => { disk.delete(k) } })
let saved: TodosPayload | null = null
beforeEach(() => { net = 'ok'; disk = new Map(); refusals = []; open = []; saved = null })

/** A page: opening another over the same disk is a reload. */
function page(as = user) {
  const box = new Outbox({
    store: store(),
    online: () => true,
    refused: (op, _s, _e, kept) => { refusals.push({ op, kept }) },
    drained: () => {},
    save: (d) => { saved = d },
    send: async (body) => {
      if (net === 'off') throw new Error('offline')
      if (net === '500') return new Response('{}', { status: 500 })
      if (net === '401') return new Response('{}', { status: 401 })
      const res = await route.POST(new Request('http://t/api/outbox', { method: 'POST', body }))
      if (net === 'lost') { net = 'ok'; throw new Error('the answer was lost') }
      return res
    },
  })
  box.open(as)
  open.push(box)
  return box
}
const waiting = (b: Outbox) => b.snapshot().ops.filter((o) => !o.acked && !o.refused)
/** Keeps trying, as time would, until nothing is waiting. */
async function settle(b: Outbox) {
  for (let i = 0; i < 40 && waiting(b).length; i++) { b.wake(); await new Promise((r) => setTimeout(r, 25)) }
}
const pause = (ms = 30) => new Promise((r) => setTimeout(r, ms))

const TODO: Todo = { id: 0, type: 'Task', title: '', notes: '', when: null, evening: false, someday: false, deadline: null, time: null, timePlanned: false, minutes: null, tags: [], checklist: [], listId: null, headingId: null, done: false, doneAt: null, order: 0, repeats: null, repeatDays: null, reminder: null, priority: null }
const add = (title: string, local = localId()): Change => ({ method: 'POST', path: '/api/todos', body: { title }, show: [{ k: 'addTodo', todo: { ...TODO, id: local, title } }], on: [local], name: title, local })
const edit = (id: number, set: Partial<Todo>, typed = true): Change => ({ method: 'PATCH', path: `/api/todos/${id}`, body: set as Record<string, unknown>, show: [{ k: 'todo', id, set }], on: [id], name: 'x', typed })
const del = (id: number): Change => ({ method: 'DELETE', path: `/api/nodes/${id}`, show: [{ k: 'dropTodo', id }], on: [id], name: 'x' })
const named = async (name: string) => (await q.getNodes(user, { type: 'Task' })).filter((n) => (n.properties as { name: string }).name === name)
const props = async (id: number) => (await q.getNodeById(user, id))?.properties as Record<string, unknown> | undefined
const EMPTY: TodosPayload = { date: '2026-12-23', todos: [], lists: [], events: [] }

test('an add whose answer is lost lands once', async () => {
  const b = page()
  net = 'lost'
  b.add(add('Lost answer'))
  await settle(b)
  assert.equal((await named('Lost answer')).length, 1)
})

test('add, edit, tick and delete made offline survive a reload and land once, in order', async () => {
  const old = await q.createNode(user, 'Task', { name: 'Old one', status: 'todo' })
  net = 'off'
  const b = page()
  const id = localId()
  b.add(add('Offline', id))
  b.add(edit(id, { title: 'Offline, edited' }))
  b.add(edit(id, { done: true }, false))
  b.add(del(old.id))
  await pause()
  assert.equal(disk.size, 4)

  const c = page()
  const seen = applyOps({ ...EMPTY, todos: [{ ...TODO, id: old.id }] }, c.snapshot().ops).todos
  assert.deepEqual(seen.map((t) => [t.title, t.done]), [['Offline, edited', true]], 'still on screen after the reload')
  net = 'lost'
  await settle(c)
  const [n, ...more] = await named('Offline, edited')
  assert.equal(more.length, 0)
  assert.equal((n.properties as { status: string }).status, 'done')
  assert.equal(await props(old.id), undefined)
  assert.equal(disk.size, 0)
})

test('a tick sent twice makes one next round', async () => {
  const t = await q.createNode(user, 'Task', { name: 'Daily', status: 'todo', dueDate: '2026-12-23', recurrence: { frequency: 'daily' } })
  const b = page()
  net = 'lost'
  b.add(edit(t.id, { done: true }, false))
  await settle(b)
  assert.equal((await named('Daily')).length, 2)
})

test('a tick that arrives late counts from when it was made', async () => {
  const t = await q.createNode(user, 'Task', { name: 'Ticked offline', status: 'todo' })
  const at = new Date(Date.now() - 2 * 86_400_000).toISOString()
  const b = page()
  b.add({ ...edit(t.id, { done: true }, false), body: { done: true, at } })
  await settle(b)
  assert.equal((await props(t.id))?.completedAt, at)
})

test('the same change sent twice at once is applied once', async () => {
  const op = { id: 'same', method: 'POST', path: '/api/todos', body: { title: 'Twice at once' }, on: [] }
  const send = () => route.POST(new Request('http://t', { method: 'POST', body: JSON.stringify({ user, ops: [op] }) }))
  await Promise.all([send(), send(), send()])
  assert.equal((await named('Twice at once')).length, 1)
})

test('typing joins into one change, and is stored before it is sent', async () => {
  const t = await q.createNode(user, 'Task', { name: 'T', status: 'todo' })
  const b = page()
  b.add(edit(t.id, { title: 'Ty' }))
  b.add(edit(t.id, { title: 'Typed' }))
  b.add(edit(t.id, { notes: 'n' }))
  assert.equal(waiting(b).length, 1)
  assert.equal(disk.size, 1)
  await b.flush(true)
  assert.deepEqual([(await props(t.id))?.name, (await props(t.id))?.notes], ['Typed', 'n'])
})

test('a server error keeps the change and tries again', async () => {
  const b = page()
  net = '500'
  b.add(add('Server down'))
  await pause()
  assert.equal(waiting(b)[0].failed, 1)
  net = 'ok'
  await settle(b)
  assert.equal((await named('Server down')).length, 1)
})

test('a refusal is not tried again, and keeps the words', async () => {
  const b = page()
  const bad = add('Refused')
  b.add({ ...bad, body: { title: '' } })
  await pause()
  assert.equal(waiting(b).length, 0)
  assert.equal(refusals[0].kept, true)
  assert.equal(applyOps(EMPTY, b.snapshot().ops).todos[0].title, 'Refused')
  // Changed, it goes again.
  b.replace(b.making(bad.local!)!, { ...add('Put right', bad.local), typed: true })
  await pause(500); await settle(b)
  assert.equal((await named('Put right')).length, 1)
})

test('words typed into a to-do deleted elsewhere come back as a new one', async () => {
  const b = page()
  b.add({ ...edit(999_999, { title: 'Precious' }), again: add('Precious') })
  await b.flush(true)
  await pause()
  assert.equal(refusals[0].kept, true)
  assert.equal(applyOps(EMPTY, b.snapshot().ops).todos[0].title, 'Precious')
})

test('signed out keeps the queue; another account never gets it', async () => {
  const b = page()
  net = '401'
  b.add(add('Mine'))
  await pause()
  assert.equal(b.snapshot().signedOut, true)
  assert.equal(disk.size, 1)
  net = 'ok'
  const other = page(user + 1)
  assert.equal(other.snapshot().ops.length, 0)
  // The session changed under an open tab: the server refuses, the queue stays.
  other.add(add('Theirs'))
  await pause()
  assert.equal((await named('Theirs')).length, 0)
  assert.equal(disk.size, 2)
  await settle(b)
  assert.equal((await named('Mine')).length, 1)
})

test('a failing change holds back only what is about the same thing', async () => {
  const t = await q.createNode(user, 'Task', { name: 'Free', status: 'todo' })
  const waitsForGhost = localId()
  const ops = [
    { id: 'g1', method: 'PATCH', path: `/api/todos/${waitsForGhost}`, body: { title: 'x' }, on: [waitsForGhost] },
    { id: 'g2', method: 'PATCH', path: `/api/todos/${t.id}`, body: { title: 'Went through' }, on: [t.id] },
  ]
  const res = await route.POST(new Request('http://t', { method: 'POST', body: JSON.stringify({ user, ops }) }))
  const { results } = (await res.json()) as { results: { status: number }[] }
  assert.deepEqual(results.map((r) => r.status), [424, 200])
})

test('undoing a delete puts it back under its own id, once', async () => {
  const t = await q.createNode(user, 'Task', { name: 'Back', status: 'todo' })
  const b = page()
  const op = b.add(del(t.id))
  await pause()
  assert.equal(b.cancel(op.id), false, 'too late to take back: it was sent')
  net = 'lost'
  b.add({ method: 'POST', path: '/api/nodes/restore', body: { of: op.id, previousId: t.id }, show: [], on: [t.id], name: 'Back' })
  await settle(b)
  assert.deepEqual((await named('Back')).map((n) => n.id), [t.id])
})

test('something not yet sent is simply taken back, with what was done to it', async () => {
  net = 'off'
  const b = page()
  const id = localId()
  const op = { ...add('Never'), local: id, on: [id], typed: true }
  const made = b.add(op)
  b.add(edit(id, { deadline: '2027-01-01' }, false))
  assert.equal(b.cancel(made.id), true)
  assert.equal(disk.size, 0)
})

test('a landed change stays on screen until a load that began after it', async () => {
  const b = page()
  const early = b.loadBegins()
  b.add(add('Flicker'))
  await pause()
  b.loaded(early, EMPTY)
  assert.equal(applyOps(EMPTY, b.snapshot().ops).todos.length, 1)
  b.loaded(b.loadBegins(), EMPTY)
  assert.equal(b.snapshot().ops.length, 0)
})

test('taken back in one tab, a change is not sent by another that had picked it up', async () => {
  const a = page()
  net = 'off'
  const op = a.add({ ...add('Second thoughts'), typed: true })
  const b = page()
  assert.equal(waiting(b).length, 1)
  await pause()
  assert.equal(a.cancel(op.id), true)
  net = 'ok'
  await settle(b)
  assert.equal((await named('Second thoughts')).length, 0)
})

test('a space typed at the end of a title stays, and holds on to nothing else', async () => {
  const t = await q.createNode(user, 'Task', { name: 'Call', status: 'todo' })
  const b = page()
  b.add(edit(t.id, { title: 'Call ', notes: 'mine' }, false))
  await pause()
  const server = { ...EMPTY, todos: [{ ...TODO, id: t.id, title: 'Call', notes: 'from another device' }] }
  b.loaded(b.loadBegins(), server)
  const [seen] = applyOps(server, b.snapshot().ops).todos
  assert.deepEqual([seen.title, seen.notes], ['Call ', 'from another device'])
})

test('moved to a list deleted elsewhere, the words typed with it are still saved, and nothing is doubled', async () => {
  const t = await q.createNode(user, 'Task', { name: 'Old words', status: 'todo' })
  const b = page()
  b.add({ ...edit(t.id, { title: 'New words', listId: 999_999 }), again: add('New words') })
  await settle(b)
  assert.equal((await props(t.id))?.name, 'New words')
  assert.equal(b.snapshot().ops.some((o) => o.refused), false)
})

test('ticking one that was refused sends it again, and the tick after it', async () => {
  const b = page()
  const id = localId()
  b.add({ ...edit(888_888, { title: 'Back again' }), again: { ...add('Back again'), on: [id], local: id, show: [{ k: 'addTodo', todo: { ...TODO, id, title: 'Back again' } }] } })
  await settle(b)
  assert.equal(b.snapshot().ops[0]?.refused, true)
  b.add(edit(id, { done: true }, false))
  await settle(b)
  assert.deepEqual((await named('Back again')).map((n) => (n.properties as { status?: string }).status), ['done'])
  assert.equal(waiting(b).length, 0)
})

test('saved lists open a page with no connection, as today, with what is waiting over them', async () => {
  net = 'off'
  const first = page()
  first.loaded(first.loadBegins(), { ...EMPTY, user, todos: [{ ...TODO, id: 7, title: 'kept', when: '2026-12-23' }] })
  first.add(add('made offline'))
  assert.deepEqual(saved!.todos.map((t) => t.title), ['kept'], 'what is waiting is not saved twice')

  const again = page()
  again.restore(saved!, '2026-12-24')
  const { data, ops } = again.snapshot()
  assert.equal(data!.date, '2026-12-24')
  assert.deepEqual(applyOps(data!, ops).todos.map((t) => t.title), ['kept', 'made offline'])
  // Back online, so nothing is left retrying.
  net = 'ok'
  await settle(first)
})

test('saved lists never take the place of ones the server has answered with', () => {
  const b = page()
  b.loaded(b.loadBegins(), { ...EMPTY, user, date: '2026-12-24' })
  b.restore({ ...EMPTY, user, todos: [{ ...TODO, id: 7, title: 'old' }] }, '2026-12-25')
  assert.deepEqual(b.snapshot().data!.todos, [])
  assert.equal(b.snapshot().data!.date, '2026-12-24')
})

test('a change the server took is in the saved lists before any new load', async () => {
  const b = page()
  b.loaded(b.loadBegins(), { ...EMPTY, user })
  b.add(add('landed'))
  await settle(b)
  assert.deepEqual(saved!.todos.map((t) => t.title), ['landed'])
  assert.equal(saved!.todos[0].id, (await named('landed'))[0].id, 'under its real id')
})

test('another account loading replaces the saved lists', () => {
  const b = page()
  b.loaded(b.loadBegins(), { ...EMPTY, user, todos: [{ ...TODO, id: 7, title: 'mine' }] })
  b.loaded(b.loadBegins(), { ...EMPTY, user: user + 1000 })
  assert.deepEqual(saved!.todos, [])
  assert.equal(saved!.user, user + 1000)
})
