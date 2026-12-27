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
  const first = await tasks.setTaskStatus(userId, t.id, 'done', '2026-12-01')
  assert.ok(first?.spawned)
  const next = await q.getNodeById(userId, first.spawned.id)
  assert.equal((next?.properties as Record<string, unknown>).dueDate, '2026-12-02')

  await tasks.setTaskStatus(userId, t.id, 'todo', '2026-12-01')
  await tasks.setTaskStatus(userId, t.id, 'done', '2026-12-01')
  const rounds = (await open(t.id)).filter((n) => n.id !== t.id)
  assert.equal(rounds.length, 1, 'one next round, not one per tick')
})

test('a repeating to-do stops at its deadline', async () => {
  const t = await q.createNode(userId, 'Task', { name: 'Revise', status: 'todo', dueDate: '2026-12-09', deadline: '2026-12-09', recurrence: { frequency: 'daily' } })
  const r = await tasks.setTaskStatus(userId, t.id, 'done', '2026-12-09')
  assert.equal(r?.spawned, null)
})

type Props = Record<string, unknown>
const propsOf = async (id: number) => ((await q.getNodeById(userId, id))?.properties ?? {}) as Props
const blocksOf = async (id: number) => {
  const ids = new Set((await q.getEdges(userId, { targetId: id, type: 'scheduled-for' })).map((e) => e.sourceId))
  return (await q.getNodes(userId, { type: 'TimeBlock' })).filter((b) => ids.has(b.id)).map((b) => b.properties as Props)
}
const daily = (extra: Props) => q.createNode(userId, 'Task', { name: 'Water plants', status: 'todo', recurrence: { frequency: 'daily' }, ...extra })
const blockFor = async (taskId: number, props: Props) => {
  const b = await q.createNode(userId, 'TimeBlock', props)
  await q.createEdge(userId, b.id, taskId)
  return b
}
/** The day the next round lands on, ticking one due `dueDate` when it is `today`. */
const nextAfter = async (dueDate: string, today: string, recurrence: Props, extra: Props = {}) => {
  const t = await daily({ dueDate, recurrence, ...extra })
  const r = await tasks.setTaskStatus(userId, t.id, 'done', today)
  return r?.spawned ? (await propsOf(r.spawned.id)).dueDate : null
}

test('the next round is the first one from today on, not one per day missed', async () => {
  // 2026-12-02 is a Wednesday.
  assert.equal(await nextAfter('2026-11-29', '2026-12-02', { frequency: 'daily' }), '2026-12-02', 'missed for days: today’s round is next')
  assert.equal(await nextAfter('2026-12-02', '2026-12-02', { frequency: 'daily' }), '2026-12-03', 'never the day just done')
  assert.equal(await nextAfter('2026-12-04', '2026-12-02', { frequency: 'daily' }), '2026-12-05', 'ticked early still moves on')
  assert.equal(await nextAfter('2026-12-03', '2026-12-06', { frequency: 'weekdays', daysOfWeek: [1, 2, 3, 4, 5] }), '2026-12-07', 'Sunday: Monday is next')
  assert.equal(await nextAfter('2026-11-24', '2026-12-02', { frequency: 'weekly', daysOfWeek: [2, 4] }), '2026-12-03', 'Tuesdays and Thursdays')
  assert.equal(await nextAfter('2026-11-24', '2026-12-02', { frequency: 'weekly' }), '2026-12-08', 'weekly with no day named keeps its own weekday')
  assert.equal(await nextAfter('2026-11-29', '2026-12-02', { frequency: 'daily' }, { deadline: '2026-12-01' }), null, 'over by now')
  assert.equal(await nextAfter('2026-11-29', '2026-12-02', { frequency: 'daily' }, { deadline: '2026-12-02' }), '2026-12-02')
})

test('a round already done today is not made again by ticking an older one', async () => {
  const old = await daily({ dueDate: '2026-11-30' })
  await daily({ dueDate: '2026-12-02', status: 'done', seriesId: old.id })
  const r = await tasks.setTaskStatus(userId, old.id, 'done', '2026-12-02')
  assert.equal((await propsOf(r!.spawned!.id)).dueDate, '2026-12-03')
})

test('the next round keeps the list and the time set by hand, and drops what was for this round only', async () => {
  const project = await q.createNode(userId, 'Project', { name: 'House', status: 'active' })
  const t = await daily({ dueDate: '2026-12-02', headingId: 'h1', snoozedUntil: '2026-12-02T10:00', remindAt: '2026-12-02T09:00', remindersSent: ['x'], reminder: '08:00' })
  await q.createEdge(userId, t.id, project.id)
  await blockFor(t.id, { date: '2026-12-02', startTime: '08:00', endTime: '08:45', firmness: 'hard' })

  const r = await tasks.setTaskStatus(userId, t.id, 'done', '2026-12-02')
  const next = await propsOf(r!.spawned!.id)
  assert.equal(next.headingId, 'h1')
  assert.equal(next.reminder, '08:00', 'a reminder at a time of day comes back each round')
  assert.deepEqual([next.snoozedUntil, next.remindAt, next.remindersSent], [undefined, undefined, undefined])
  assert.deepEqual((await q.getEdges(userId, { sourceId: r!.spawned!.id })).map((e) => [e.targetId, e.type]), [[project.id, 'part-of']])
  const [block, ...more] = await blocksOf(r!.spawned!.id)
  assert.deepEqual([block.date, block.startTime, block.endTime, block.firmness, more.length], ['2026-12-03', '08:00', '08:45', 'hard', 0])
  assert.equal((await blocksOf(t.id))[0].date, '2026-12-02', 'the finished round keeps its own')
})

test('a time the planner chose, and a record of when it happened, stay behind', async () => {
  const t = await daily({ dueDate: '2026-12-02' })
  await blockFor(t.id, { date: '2026-12-02', startTime: '08:00', endTime: '08:30', firmness: 'tentative', autoScheduled: true })
  await blockFor(t.id, { date: '2026-12-02', startTime: '09:00', endTime: '09:30', firmness: 'hard', happened: true })
  const r = await tasks.setTaskStatus(userId, t.id, 'done', '2026-12-02')
  assert.deepEqual(await blocksOf(r!.spawned!.id), [])
})

test('un-ticking takes the round it made away, with its slot; one written in since stays', async () => {
  const count = async () => (await q.getNodes(userId, { type: 'TimeBlock' })).length
  const t = await daily({ dueDate: '2026-12-02', checklist: [{ id: 'a', text: 'Balcony', done: true }] })
  await blockFor(t.id, { date: '2026-12-02', startTime: '08:00', endTime: '08:30', firmness: 'hard' })
  const blocks = await count()
  const r = await tasks.setTaskStatus(userId, t.id, 'done', '2026-12-02')
  await blockFor(r!.spawned!.id, { date: '2026-12-03', startTime: '12:00', endTime: '12:30', firmness: 'tentative' })
  await tasks.setTaskStatus(userId, t.id, 'todo', '2026-12-02')
  assert.equal(await q.getNodeById(userId, r!.spawned!.id), undefined)
  assert.equal(await count(), blocks, 'no slot left standing for nothing')

  const again = await tasks.setTaskStatus(userId, t.id, 'done', '2026-12-02')
  await q.updateNode(userId, again!.spawned!.id, { ...(await propsOf(again!.spawned!.id)), notes: 'use the blue can' })
  await tasks.setTaskStatus(userId, t.id, 'todo', '2026-12-02')
  assert.ok(await q.getNodeById(userId, again!.spawned!.id), 'notes are never thrown away by an un-tick')
  // Ticked again, days later: that round is still the next one, and it was not made by this tick.
  const third = await tasks.setTaskStatus(userId, t.id, 'done', '2026-12-05')
  assert.equal(third!.spawned, null)
  assert.equal((await open(t.id)).length, 1)
})

test('deleting a to-do takes its slot along, and undoing that brings both back', async () => {
  const { DELETE } = await import('@/app/api/nodes/[id]/route')
  const { POST } = await import('@/app/api/nodes/restore/route')
  const t = await q.createNode(userId, 'Task', { name: 'Dentist', status: 'todo', dueDate: '2026-12-02' })
  const b = await blockFor(t.id, { date: '2026-12-02', startTime: '15:00', endTime: '15:30', firmness: 'hard' })
  const res = await DELETE(new Request('http://x', { method: 'DELETE' }), { params: Promise.resolve({ id: String(t.id) }) })
  const { deleted } = await res.json()
  assert.equal(await q.getNodeById(userId, b.id), undefined)
  const back = await (await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ ...deleted, previousId: t.id }) }))).json()
  assert.deepEqual((await blocksOf(back.node.id)).map((p) => p.startTime), ['15:00'])
})

test('a project’s tags are saved, survive delete and undo, and are not written on an area', async () => {
  const todosRoute = await import('@/app/api/todos/route')
  const one = await import('@/app/api/todos/[id]/route')
  const nodeRoute = await import('@/app/api/nodes/[id]/route')
  const restore = await import('@/app/api/nodes/restore/route')
  const req = (method: string, body?: unknown) => new Request('http://x', { method, ...(body ? { body: JSON.stringify(body) } : {}) })
  const at = (id: number) => ({ params: Promise.resolve({ id: String(id) }) })

  const { id } = await (await todosRoute.POST(req('POST', { kind: 'project', title: 'Thesis', tags: ['school', 5] }))).json()
  assert.deepEqual((await propsOf(id)).tags, ['school'])
  await one.PATCH(req('PATCH', { tags: ['school', 'writing'] }), at(id))
  await one.PATCH(req('PATCH', { title: 'Thesis, part two' }), at(id))
  const { deleted } = await (await nodeRoute.DELETE(req('DELETE'), at(id))).json()
  const back = await (await restore.POST(req('POST', { ...deleted, previousId: id }))).json()
  assert.deepEqual((await propsOf(back.node.id)).tags, ['school', 'writing'])
  await one.PATCH(req('PATCH', { tags: [] }), at(back.node.id))
  assert.equal((await propsOf(back.node.id)).tags, undefined)

  const area = await q.createNode(userId, 'Goal', { name: 'Home', status: 'active', tags: ['kept'] })
  await one.PATCH(req('PATCH', { tags: [] }), at(area.id))
  assert.deepEqual((await propsOf(area.id)).tags, ['kept'])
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

test('two devices changing different fields of one to-do at once both keep their change', async () => {
  const read = await q.createNode(userId, 'Task', { name: 'Shared', notes: 'old', tags: ['a'] })
  await q.patchNode(userId, read, { name: 'Shared', notes: 'phone', tags: ['a'] })
  await q.patchNode(userId, read, { name: 'Renamed', notes: 'old' })
  assert.deepEqual(await propsOf(read.id), { name: 'Renamed', notes: 'phone' })
})

test('the version moves with every edit, also one stamped earlier than the latest', async () => {
  const { versionOf } = await import('@/lib/sync-version')
  const { getDb } = await import('@/lib/db')
  const { sql } = await import('drizzle-orm')
  const a = await q.createNode(userId, 'Task', { name: 'A' })
  const b = await q.createNode(userId, 'Task', { name: 'B' })
  await q.updateNode(userId, b.id, { name: 'B2' })
  const before = await versionOf(userId)
  assert.equal(await versionOf(userId), before)
  await getDb().run(sql`update todos set updated_at = '2025-06-01T10:00:00.000Z' where id = ${a.id}`)
  const between = await versionOf(userId)
  assert.notEqual(between, before)
  await getDb().run(sql`update todos set updated_at = '2025-06-01T10:00:00.001Z' where id = ${a.id}`)
  assert.notEqual(await versionOf(userId), between, 'a millisecond is enough')
})

test('the version moves when something is put in another list, though it is not an edit', async () => {
  const { versionOf } = await import('@/lib/sync-version')
  const [t, a, b] = [await q.createNode(userId, 'Task', { name: 'Moves' }), await q.createNode(userId, 'Project', { name: 'A' }), await q.createNode(userId, 'Project', { name: 'B' })]
  await q.createEdge(userId, t.id, a.id)
  const before = await versionOf(userId)
  await new Promise((r) => setTimeout(r, 3))
  await q.createEdge(userId, t.id, b.id)
  assert.notEqual(await versionOf(userId), before)
  assert.equal((await q.getNodeById(userId, t.id))!.updatedAt, t.updatedAt)
})

test('things made at the same moment in one transaction each get an id of their own', async () => {
  const { getDb, inTransaction } = await import('@/lib/db')
  const { sql } = await import('drizzle-orm')
  const kinds = ['Task', 'Memory', 'Task', 'Event', 'Memory']
  const made = await inTransaction(() => Promise.all([
    ...kinds.map((type, i) => q.createNode(userId, type, { name: `together ${i}` })),
    q.insertNodeUnlessExists(userId, 'PushDevice', { endpoint: 'https://push.example/t' }, 'endpoint'),
    q.insertNodeUnlessExists(userId, 'PushDevice', { endpoint: 'https://push.example/t' }, 'endpoint'),
  ]))
  assert.equal(new Set(made.slice(0, 5).map((n) => n!.id)).size, 5)
  for (const [i, type] of kinds.entries()) assert.equal((await q.getNodeById(userId, made[i]!.id))?.type, type)
  assert.equal((await q.getNodes(userId, { type: 'PushDevice' })).length, 1)
  const [{ n }] = await getDb().all<{ n: number }>(sql`select count(*) as n from items where user_id = ${userId}`)
  assert.equal(n, (await q.getNodes(userId)).length, 'no id is held by nothing')
})
