import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * Writes that must not quietly go wrong, against a real throwaway database:
 * a repeating to-do handing off to its next round, and a backup imported
 * whole, with the links inside its data still pointing at the right things.
 * The local test login stands in for a session, so routes run as they are.
 */
const dir = mkdtempSync(join(tmpdir(), 'acture-writes-'))
process.env.TURSO_DATABASE_URL = `file:${join(dir, 'test.db')}`
process.env.TURSO_AUTH_TOKEN = ''
process.env.DEV_TEST_LOGIN = '1'

let q: typeof import('@/lib/graph/queries')
let tasks: typeof import('@/lib/tasks')
let importRoute: typeof import('@/app/api/import/route')
let userId = 0

before(async () => {
  const { createClient } = await import('@libsql/client')
  const { drizzle } = await import('drizzle-orm/libsql')
  const { migrate } = await import('drizzle-orm/libsql/migrator')
  await migrate(drizzle(createClient({ url: process.env.TURSO_DATABASE_URL! })), { migrationsFolder: join(process.cwd(), 'drizzle') })
  q = await import('@/lib/graph/queries')
  tasks = await import('@/lib/tasks')
  importRoute = await import('@/app/api/import/route')
  userId = (await (await import('@/lib/auth/getCurrentUser')).getCurrentUser())!.id
})
after(() => rmSync(dir, { recursive: true, force: true }))

const open = async (seriesId: number) =>
  (await q.getNodes(userId, { type: 'Task' })).filter((n) => {
    const p = n.properties as Record<string, unknown>
    return p.status !== 'done' && (p.seriesId === seriesId || n.id === seriesId)
  })

test('ticking a daily to-do makes its next round once, even ticked, unticked and ticked again', async () => {
  const t = await q.createNode(userId, 'Task', { name: 'Stretch', status: 'todo', dueDate: '2026-12-01', recurrence: { frequency: 'daily' } })
  const first = await tasks.setTaskStatus(userId, t.id, 'done')
  assert.ok(first?.spawned)
  const next = await q.getNodeById(userId, first.spawned.id)
  assert.equal((next?.properties as Record<string, unknown>).dueDate, '2026-12-02')

  await tasks.setTaskStatus(userId, t.id, 'todo')
  await tasks.setTaskStatus(userId, t.id, 'done')
  const rounds = (await open(t.id)).filter((n) => n.id !== t.id)
  assert.equal(rounds.length, 1, 'one next round, not one per tick')
})

test('a repeating to-do stops at its deadline', async () => {
  const t = await q.createNode(userId, 'Task', { name: 'Revise', status: 'todo', dueDate: '2026-12-09', deadline: '2026-12-09', recurrence: { frequency: 'daily' } })
  const r = await tasks.setTaskStatus(userId, t.id, 'done')
  assert.equal(r?.spawned, null)
})

const post = (body: unknown) => importRoute.POST(new Request('http://x/api/import', { method: 'POST', body: JSON.stringify(body) }))

test('an import points the ids kept inside its data at the new nodes', async () => {
  const res = await post({
    version: 1,
    nodeTypes: [],
    nodes: [
      { id: 9001, type: 'Task', properties: { name: 'Gym', status: 'done' } },
      { id: 9002, type: 'Task', properties: { name: 'Gym', status: 'todo', seriesId: 9001 } },
      { id: 9003, type: 'ActivitySignal', properties: { kind: 'done', itemId: 9001, sourceId: 9002, withIds: [9002, 42] } },
    ],
    edges: [],
  })
  assert.equal(res.status, 200)
  const all = await q.getNodes(userId)
  const gym = all.filter((n) => (n.properties as Record<string, unknown>).name === 'Gym')
  const root = gym.find((n) => (n.properties as Record<string, unknown>).status === 'done')!
  const round = gym.find((n) => (n.properties as Record<string, unknown>).status === 'todo')!
  const signal = all.find((n) => n.type === 'ActivitySignal')!.properties as Record<string, unknown>
  assert.equal((round.properties as Record<string, unknown>).seriesId, root.id)
  assert.equal(signal.itemId, root.id)
  assert.equal(signal.sourceId, round.id)
  // An id that was not in the file is left as it was.
  assert.deepEqual(signal.withIds, [round.id, 42])
})

test('an import that fails halfway leaves nothing behind', async () => {
  const before = (await q.getNodes(userId)).length
  // The second node has no type, which the database refuses after the first was written.
  await post({ version: 1, nodeTypes: [], nodes: [{ id: 1, type: 'Task', properties: { name: 'Half' } }, { id: 2, type: null, properties: {} }], edges: [] }).catch(() => null)
  assert.equal((await q.getNodes(userId)).length, before)
})

test('the identities migration keeps who someone is becoming as a goal memory', async () => {
  const { createClient } = await import('@libsql/client')
  const { readFileSync } = await import('node:fs')
  const db = createClient({ url: process.env.TURSO_DATABASE_URL! })
  const runnerNode = await q.createNode(userId, 'Identity', { name: 'a runner', hue: 2 })
  await q.createNode(userId, 'Identity', { name: '  ' })
  const area = await q.createNode(userId, 'Goal', { name: 'Health' })
  await q.createEdge(userId, runnerNode.id, area.id, 'counts')
  // Already applied to this database when it was set up, so run its statements again by hand.
  const sql = readFileSync(join(process.cwd(), 'drizzle/0005_identities_to_memories.sql'), 'utf8')
  for (const st of sql.split('--> statement-breakpoint')) await db.execute(st)
  const all = await q.getNodes(userId)
  assert.equal(all.filter((n) => n.type === 'Identity').length, 0)
  const goals = all.filter((n) => n.type === 'Memory').map((n) => n.properties)
  assert.deepEqual(goals, [{ text: 'Wants to become a runner', category: 'goal', source: 'chat' }])
  assert.equal((await q.getEdges(userId)).filter((e) => e.sourceId === runnerNode.id).length, 0)
})
