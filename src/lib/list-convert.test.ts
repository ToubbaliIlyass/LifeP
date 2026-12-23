import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planConversion } from './list-convert'
import { buildTodos } from './todos'
import type { Edge, Node } from './db/schema'

let nextId = 1
const node = (type: string, properties: Record<string, unknown>): Node => ({
  id: nextId++, userId: 1, type, properties, createdAt: '2026-10-01 08:00:00', updatedAt: '2026-10-12T09:00:00.000Z',
})
const edge = (sourceId: number, targetId: number, type = 'part-of'): Edge => ({
  id: nextId++, userId: 1, sourceId, targetId, type, properties: {}, createdAt: '2026-10-01 08:00:00',
})

/** The graph after a plan is applied, as the route does it. */
function apply(list: Node, plan: NonNullable<ReturnType<typeof planConversion>>, nodes: Node[], edges: Edge[]) {
  const tasks = new Map(plan.tasks.map((t) => [t.id, t.properties]))
  return {
    nodes: nodes.map((n) => (n.id === list.id ? { ...n, type: plan.type, properties: plan.properties } : tasks.has(n.id) ? { ...n, properties: tasks.get(n.id)! } : n)),
    edges: edges.filter((e) => !plan.dropEdges.includes(e.id)),
  }
}

test('a project becomes an area: its to-dos stay, its headings and its own area go', () => {
  const home = node('Goal', { name: 'Home', status: 'active' })
  const move = node('Project', { name: 'Move house', status: 'active', dueDate: '2026-12-01', headings: [{ id: 'h1', title: 'Packing' }] })
  const box = node('Task', { name: 'Buy boxes', status: 'todo', headingId: 'h1' })
  const call = node('Task', { name: 'Call movers', status: 'todo' })
  const edges = [edge(move.id, home.id), edge(box.id, move.id), edge(call.id, move.id)]
  const nodes = [home, move, box, call]

  const plan = planConversion(move, 'area', nodes, edges)!
  assert.equal(plan.type, 'Goal')
  assert.equal(plan.properties.targetDate, '2026-12-01')
  assert.equal(plan.properties.dueDate, undefined)
  assert.equal(plan.properties.headings, undefined)
  assert.deepEqual(plan.dropEdges, [edges[0].id])
  assert.deepEqual(plan.tasks.map((t) => t.id), [box.id])
  assert.equal(plan.tasks[0].properties.headingId, undefined)

  const after = apply(move, plan, nodes, edges)
  const { lists, todos } = buildTodos({ date: '2026-11-01', ...after })
  const area = lists.find((l) => l.id === move.id)!
  assert.equal(area.kind, 'area')
  assert.equal(area.deadline, '2026-12-01')
  assert.equal(area.areaId, null)
  assert.deepEqual(todos.filter((t) => t.listId === move.id).map((t) => t.title).sort(), ['Buy boxes', 'Call movers'])
  assert.equal(todos.find((t) => t.id === box.id)!.headingId, null)
})

test('an area becomes a project: its projects move out, its to-dos stay', () => {
  const health = node('Goal', { name: 'Health', status: 'active', targetDate: '2027-01-01' })
  const run = node('Project', { name: '10k', status: 'active' })
  const water = node('Task', { name: 'Drink water', status: 'todo' })
  const tempo = node('Task', { name: 'Tempo run', status: 'todo' })
  const edges = [edge(run.id, health.id), edge(water.id, health.id), edge(tempo.id, run.id)]
  const nodes = [health, run, water, tempo]

  const plan = planConversion(health, 'project', nodes, edges)!
  assert.equal(plan.type, 'Project')
  assert.equal(plan.properties.dueDate, '2027-01-01')
  assert.equal(plan.properties.targetDate, undefined)
  assert.deepEqual(plan.freedProjects, [run.id])
  assert.deepEqual(plan.dropEdges, [edges[0].id])

  const after = apply(health, plan, nodes, edges)
  const { lists, todos } = buildTodos({ date: '2026-11-01', ...after })
  assert.equal(lists.find((l) => l.id === health.id)!.kind, 'project')
  assert.equal(lists.find((l) => l.id === run.id)!.areaId, null)
  assert.equal(todos.find((t) => t.id === water.id)!.listId, health.id)
  // The other project's own to-do is untouched.
  assert.equal(todos.find((t) => t.id === tempo.id)!.listId, run.id)
})

test('nothing to do when it already is that kind, or is not a list', () => {
  const p = node('Project', { name: 'P' })
  assert.equal(planConversion(p, 'project', [p], []), null)
  const t = node('Task', { name: 'T' })
  assert.equal(planConversion(t, 'area', [t], []), null)
})

test('links that are not about membership are left alone', () => {
  const area = node('Goal', { name: 'Work' })
  const block = node('TimeBlock', { startTime: '09:00' })
  const idea = node('Note', { title: 'Idea' })
  const edges = [edge(block.id, area.id, 'scheduled-for'), edge(idea.id, area.id, 'relates-to')]
  const plan = planConversion(area, 'project', [area, block, idea], edges)!
  assert.deepEqual(plan.dropEdges, [])
})

test('a project’s tags stay stored while it is an area, and are its own again after', () => {
  const p = node('Project', { name: 'Thesis', status: 'active', tags: ['school'] })
  const tagsIn = (n: typeof p) => buildTodos({ date: '2026-11-01', nodes: [n], edges: [] }).lists[0].tags
  const toArea = planConversion(p, 'area', [p], [])!
  const area = { ...p, type: toArea.type, properties: toArea.properties }
  assert.deepEqual([tagsIn(p), tagsIn(area)], [['school'], []])
  const back = planConversion(area, 'project', [area], [])!
  assert.deepEqual(tagsIn({ ...area, type: back.type, properties: back.properties }), ['school'])
})
