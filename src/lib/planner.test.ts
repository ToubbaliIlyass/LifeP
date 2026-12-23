import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/* "Plan my day" against a real throwaway database, read back the way the screen reads it. */
const dir = mkdtempSync(join(tmpdir(), 'acture-plan-'))
process.env.TURSO_DATABASE_URL = `file:${join(dir, 'test.db')}`
process.env.TURSO_AUTH_TOKEN = ''
process.env.DEV_TEST_LOGIN = '1'

let q: typeof import('@/lib/graph/queries')
let plan: typeof import('@/lib/schedule-day')
let todos: typeof import('@/lib/todos')
let views: typeof import('@/lib/todo-views')
let reminders: typeof import('@/lib/reminders')
let time: typeof import('@/lib/task-time')
let route: typeof import('@/app/api/todos/[id]/route')
let userId = 0

before(async () => {
  const { createClient } = await import('@libsql/client')
  const { drizzle } = await import('drizzle-orm/libsql')
  const { migrate } = await import('drizzle-orm/libsql/migrator')
  await migrate(drizzle(createClient({ url: process.env.TURSO_DATABASE_URL! })), { migrationsFolder: join(process.cwd(), 'drizzle') })
  q = await import('@/lib/graph/queries')
  plan = await import('@/lib/schedule-day')
  todos = await import('@/lib/todos')
  views = await import('@/lib/todo-views')
  reminders = await import('@/lib/reminders')
  time = await import('@/lib/task-time')
  route = await import('@/app/api/todos/[id]/route')
  userId = (await (await import('@/lib/auth/getCurrentUser')).getCurrentUser())!.id
})
after(() => rmSync(dir, { recursive: true, force: true }))
beforeEach(async () => { for (const n of await q.getNodes(userId)) await q.deleteNode(userId, n.id) })

// The route reads the real clock, so the days here are counted from the real today.
const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10)
// The route is told UTC, and so are these.
const TODAY = day(0)
const at = (hhmm: string) => ({ date: TODAY, minutes: Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)), zone: 'UTC' })
const task = async (name: string, props: Record<string, unknown> = {}) => (await q.createNode(userId, 'Task', { name, status: 'todo', ...props })).id
const screen = async () => {
  const s = todos.buildTodos({ date: TODAY, nodes: await q.getNodes(userId), edges: await q.getEdges(userId) })
  return { ...s, of: (id: number) => s.todos.find((t) => t.id === id)! }
}
const slots = async () => (await q.getNodes(userId, { type: 'TimeBlock' })).map((b) => b.properties as Record<string, unknown>)
const patch = (id: number, body: Record<string, unknown>) =>
  route.PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify({ tz: 'UTC', ...body }) }), { params: Promise.resolve({ id: String(id) }) })

test('what Plan gives a time shows that time today, and keeps its own day', async () => {
  const late = await task('Overdue', { dueDate: day(-3) })
  const loose = await task('Undated')
  const due = await task('Today', { dueDate: TODAY })
  const later = await task('Later', { dueDate: day(2) })
  const dueBy = await task('Deadline today', { dueDate: day(2), deadline: TODAY })
  const run = await plan.replanDay(userId, TODAY, at('08:00'))
  const s = await screen()
  for (const id of [late, loose, due, dueBy]) {
    assert.ok(s.of(id).time, `${s.of(id).title} has its time`)
    assert.equal(todos.timeDay(s.of(id)), TODAY)
    assert.ok(views.isToday(s.of(id), TODAY, s.lists))
  }
  assert.equal(s.of(late).when, day(-3))
  assert.equal(s.of(loose).when, null)
  assert.equal(s.of(later).time, null, 'a later day keeps its own day and gets nothing')
  assert.equal(run.scheduled, 4)

  const mine = reminders.remindersIn({ ...s, prefs: reminders.reminderPrefs({}) }).filter((r) => r.id === loose)
  assert.equal(mine.length, 1, 'one reminder for the slot')
  assert.equal(mine[0].at.slice(0, 10), TODAY)
})

test('finished and hidden lists are left out of the plan', async () => {
  const done = (await q.createNode(userId, 'Project', { name: 'Shipped', status: 'completed' })).id
  const hidden = (await q.createNode(userId, 'Project', { name: 'Quiet', status: 'active', hideFromToday: true })).id
  for (const list of [done, hidden]) await q.createEdge(userId, await task('In it', { dueDate: day(-1) }), list, 'part-of')
  assert.equal((await plan.replanDay(userId, TODAY, at('08:00'))).scheduled, 0)
  assert.deepEqual(await slots(), [])
})

test("yesterday's planned slot never shows as today's", async () => {
  const id = await task('Missed', { dueDate: day(-1) })
  const b = await q.createNode(userId, 'TimeBlock', { date: day(-1), startTime: '10:00', endTime: '10:30', firmness: 'tentative' })
  await q.createEdge(userId, b.id, id, 'scheduled-for')
  assert.equal((await screen()).of(id).time, null)
})

test('a move takes the slot off today; an edit changes the slot on screen, not the day', async () => {
  const loose = await task('Undated')
  const late = await task('Overdue', { dueDate: day(-2) })
  await plan.replanDay(userId, TODAY, at('08:00'))

  await patch(late, { time: '23:00' })
  let s = await screen()
  assert.deepEqual([s.of(late).when, s.of(late).time, s.of(late).timeOn, s.of(late).timePlanned], [day(-2), '23:00', TODAY, false])
  await patch(late, { time: null })
  assert.equal((await screen()).of(late).time, null)

  await patch(loose, { when: day(1) })
  s = await screen()
  assert.deepEqual([s.of(loose).when, s.of(loose).time], [day(1), null])
  assert.ok(!views.isToday(s.of(loose), TODAY, s.lists))
  assert.deepEqual(await slots(), [])
})

test('ticking keeps the slot as a record but frees its hours', async () => {
  const a = await task('First', { dueDate: TODAY })
  await time.setTaskTime(userId, a, TODAY, { time: '08:00', minutes: 600 })
  await patch(a, { done: true })
  const b = await task('Second', { dueDate: TODAY })
  const run = await plan.replanDay(userId, TODAY, at('08:00'))
  assert.equal(run.placements[0]?.taskId, b)
  assert.ok(run.placements[0].startTime < '18:00')
})

test('Undo takes back exactly what the run did, and leaves a time set since', async () => {
  const a = await task('A', { dueDate: TODAY })
  const b = await task('B')
  const first = await plan.replanDay(userId, TODAY, at('08:00'))
  const before = await screen()
  const second = await plan.replanDay(userId, TODAY, at('12:00'))
  await plan.undoPlan(userId, TODAY, second)
  let s = await screen()
  assert.deepEqual([s.of(a).time, s.of(b).time], [before.of(a).time, before.of(b).time], 'the earlier plan is back')

  const third = await plan.replanDay(userId, TODAY, at('12:00'))
  await patch(a, { time: '22:00' })
  await plan.undoPlan(userId, TODAY, third)
  s = await screen()
  assert.equal(s.of(a).time, '22:00', 'set by hand since: theirs now')
  assert.equal(s.of(b).time, before.of(b).time)
  assert.ok(first.added.length)
})

test('a slot that passed unfinished is planned again; one in progress or set by hand is not moved', async () => {
  const missed = await task('Missed', { dueDate: TODAY })
  const running = await task('Running', { dueDate: TODAY })
  const mine = await task('Mine', { dueDate: TODAY })
  for (const [id, startTime, endTime] of [[missed, '09:00', '09:30'], [running, '11:45', '12:15']] as const) {
    const b = await q.createNode(userId, 'TimeBlock', { date: TODAY, startTime, endTime, firmness: 'tentative' })
    await q.createEdge(userId, b.id, id, 'scheduled-for')
  }
  await time.setTaskTime(userId, mine, TODAY, { time: '08:00' })
  const run = await plan.replanDay(userId, TODAY, at('12:00'))
  assert.deepEqual(run.placements.map((p) => p.taskId), [missed])
  const s = await screen()
  assert.ok(s.of(missed).time! >= '12:00')
  assert.deepEqual([s.of(running).time, s.of(mine).time], ['11:45', '08:00'])
  assert.equal((await slots()).length, 3, 'the missed slot was replaced, not added to')
})

test('a missed slot stays when there is no room left to move it to', async () => {
  const id = await task('Missed', { dueDate: TODAY, estimatedMinutes: 240 })
  const b = await q.createNode(userId, 'TimeBlock', { date: TODAY, startTime: '09:00', endTime: '13:00', firmness: 'tentative' })
  await q.createEdge(userId, b.id, id, 'scheduled-for')
  const run = await plan.replanDay(userId, TODAY, at('23:30'))
  assert.equal(run.scheduled, 0)
  assert.equal((await screen()).of(id).time, '09:00')
})

test('a raw status write is a real tick: the next round is made, and undoing an approval takes it away', async () => {
  const tasks = await import('@/lib/tasks')
  const router = await import('@/lib/ai/router')
  const open = async () => (await q.getNodes(userId, { type: 'Task' })).filter((n) => (n.properties as Record<string, unknown>).status !== 'done')

  const a = await task('Stretch', { dueDate: TODAY, recurrence: { frequency: 'daily' } })
  const node = (await q.getNodeById(userId, a))!
  await tasks.writeNode(userId, node, { ...(node.properties as object), status: 'done' }, TODAY)
  assert.equal((await open()).length, 1)
  assert.notEqual((await open())[0].id, a)

  const b = await task('Water', { dueDate: TODAY, recurrence: { frequency: 'daily' } })
  const run = await router.executeBatch(userId, [{ kind: 'updateNode', nodeId: b, properties: { status: 'done' } }])
  assert.equal((await open()).length, 2)
  const back = await router.rollbackBatch(userId, run.result)
  assert.deepEqual(back.kept, [])
  assert.deepEqual((await open()).map((n) => n.id).sort((x, y) => x - y).includes(b), true)
  assert.equal((await open()).length, 2, 'the round the tick made is gone')
})

test('an event is the same one only at the same day and time', async () => {
  const { sameThing } = await import('@/lib/graph/naming')
  const a = { name: 'Dentist', date: TODAY, time: '10:00' }
  assert.ok(sameThing('Event', a, { ...a }))
  assert.ok(!sameThing('Event', a, { ...a, date: day(7) }))
  assert.ok(sameThing('Task', { name: 'Milk' }, { name: 'Milk', dueDate: day(7) }))
})

test('a time the user set on a day gone by does not keep Plan away; Undo shows it again', async () => {
  const id = await task('Mine', { dueDate: day(-3) })
  await time.setTaskTime(userId, id, day(-3), { time: '18:00' })
  const run = await plan.replanDay(userId, TODAY, at('08:00'))
  assert.equal(run.scheduled, 1)
  const t = (await screen()).of(id)
  assert.deepEqual([t.when, t.timeOn, t.timePlanned], [day(-3), TODAY, true], 'planned for today, still for its own day')
  await plan.undoPlan(userId, TODAY, run)
  assert.deepEqual([(await screen()).of(id).time, (await screen()).of(id).timeOn], ['18:00', undefined])
})

test('undoing an approved move brings a set time back with the day', async () => {
  const router = await import('@/lib/ai/router')
  const id = await task('Mine', { dueDate: day(1) })
  await time.setTaskTime(userId, id, day(1), { time: '10:00' })
  const run = await router.executeBatch(userId, [{ kind: 'updateNode', nodeId: id, properties: { dueDate: day(3) } }])
  await router.rollbackBatch(userId, run.result)
  assert.deepEqual((await slots()).map((s) => [s.date, s.startTime]), [[day(1), '10:00']])
})

test('a moved to-do keeps one time: the one shown today, else its own', async () => {
  for (const to of [day(1), TODAY]) {
    const id = await task(`Late ${to}`, { dueDate: day(-2) })
    await time.setTaskTime(userId, id, day(-2), { time: '09:00' })
    await time.setTaskTime(userId, id, TODAY, { time: '16:00' })
    await patch(id, { when: to })
    const mine = (await q.getEdges(userId, { targetId: id, type: 'scheduled-for' })).map((e) => e.sourceId)
    const kept = (await q.getNodes(userId, { type: 'TimeBlock' })).filter((b) => mine.includes(b.id)).map((b) => b.properties as Record<string, unknown>)
    assert.deepEqual(kept.map((s) => [s.date, s.startTime]), [[to, '16:00']])
  }
})

test("planning tomorrow is not blocked by today's set times", async () => {
  const today = await task('Now', { dueDate: TODAY, estimatedMinutes: 1439 })
  await time.setTaskTime(userId, today, TODAY, { time: '00:00', minutes: 1439 })
  await task('Tomorrow', { dueDate: day(1), estimatedMinutes: 30 })
  const run = await plan.replanDay(userId, day(1), at('08:00'))
  assert.equal(run.scheduled, 1)
})
