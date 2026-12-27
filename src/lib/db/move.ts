import { isDeepStrictEqual } from 'node:util'
import { sql } from 'drizzle-orm'
import { getDb } from '@/lib/db'
import { edges as oldEdges, items, nodes as oldNodes, dataKeys } from '@/lib/db/schema'
import { encryptValue, mapProps, openProps } from '@/lib/db/sealed'
import { isPlain, isStoredType, ofType, toRow } from '@/lib/db/tables'
import { isSealed } from '@/lib/crypt'
import { addDays } from '@/lib/date'
import { getEdges, getNodes } from '@/lib/graph/queries'
import { buildTodos, containerOf } from '@/lib/todos'
import { remindersIn } from '@/lib/reminders'
import type { Edge, Node } from '@/lib/db/schema'

/*
 * From `nodes` and `edges` to a table per kind of thing, in the database this
 * process is connected to. scripts/move-to-tables.ts runs it on a copy, never
 * on the real one. Everything keeps its id and its times; what was encrypted is
 * encrypted again for its new place and what was plain stays plain. Anything
 * that has no place stops it: nothing is left behind without a word.
 */

const KEY_TYPE = 'DataKey'

interface Old { nodes: Node[]; edges: Edge[] }

/** The old tables, opened. */
async function readOld(): Promise<{ stored: Node[]; byUser: Map<number, Old> }> {
  const stored = (await getDb().select().from(oldNodes).orderBy(oldNodes.id).all()).filter((n) => n.type !== KEY_TYPE) as Node[]
  const byUser = new Map<number, Old>()
  const of = (userId: number) => byUser.get(userId) ?? byUser.set(userId, { nodes: [], edges: [] }).get(userId)!
  for (const n of stored) of(n.userId).nodes.push({ ...n, properties: await openProps(n.userId, 'nodes', n.type, n.properties, n.id) })
  for (const e of await getDb().select().from(oldEdges).orderBy(oldEdges.id).all()) {
    of(e.userId).edges.push({ ...e, properties: await openProps(e.userId, 'edges', null, e.properties, e.id) })
  }
  return { stored, byUser }
}

/** Where each thing sits, as the app has shown it (containerOf, buildTodos), and what cannot be carried over. */
function placesOf({ nodes, edges }: Old): { places: Map<number, Edge>; problems: string[] } {
  const typeById = new Map(nodes.map((n) => [n.id, n.type]))
  const kindById = new Map<number, 'area' | 'project'>()
  for (const n of nodes) if (n.type === 'Goal' || n.type === 'Project') kindById.set(n.id, n.type === 'Goal' ? 'area' : 'project')
  const places = new Map<number, Edge>()
  const problems = nodes.filter((n) => !isStoredType(n.type)).map((n) => `#${n.id} is a ${n.type}, which has no table`)
  const used = new Set<number>()
  const put = (child: number, parent: number | null) => {
    if (parent === null) return
    const edge = edges.find((e) => e.type !== 'scheduled-for' && ((e.sourceId === child && e.targetId === parent) || (e.targetId === child && e.sourceId === parent)))!
    places.set(child, edge.sourceId === child ? edge : { ...edge, sourceId: child, targetId: parent })
    used.add(edge.id)
  }
  for (const n of nodes) {
    if (n.type === 'Task' || n.type === 'Event') put(n.id, containerOf(n.id, edges, kindById))
    else if (n.type === 'Project') {
      const up = edges.find((e) => (e.sourceId === n.id && kindById.get(e.targetId) === 'area') || (e.targetId === n.id && kindById.get(e.sourceId) === 'area'))
      put(n.id, up ? (up.sourceId === n.id ? up.targetId : up.sourceId) : null)
    } else if (n.type === 'TimeBlock') {
      const mine = edges.filter((e) => e.type === 'scheduled-for' && e.sourceId === n.id && typeById.get(e.targetId) === 'Task')
      if (mine.length) { places.set(n.id, mine[0]); used.add(mine[0].id) }
    }
  }
  for (const e of edges) {
    if (!used.has(e.id)) problems.push(`link ${e.id} (${typeById.get(e.sourceId)} ${e.type} ${typeById.get(e.targetId)}) has no place`)
    if (Object.keys(e.properties as object).length) problems.push(`link ${e.id} carries fields of its own`)
  }
  return { places, problems }
}

/** Fills the new tables from the old ones. */
export async function move(): Promise<{ things: Record<string, number>; links: number }> {
  const on = getDb()
  if ((await on.all(sql`select 1 from items limit 1`)).length) throw new Error('The new tables already hold something: this was done before.')
  for (const k of await on.select().from(oldNodes).where(sql`type = ${KEY_TYPE}`).orderBy(oldNodes.id).all()) {
    // The first is the one in use, as dataKey() read it.
    await on.insert(dataKeys).values({ userId: k.userId, wrapped: (k.properties as { wrapped: string }).wrapped }).onConflictDoNothing().run()
  }
  const { stored, byUser } = await readOld()
  const places = new Map<number, Edge>()
  const problems: string[] = []
  for (const old of byUser.values()) {
    const found = placesOf(old)
    for (const [id, edge] of found.places) places.set(id, edge)
    problems.push(...found.problems)
  }
  if (problems.length) throw new Error(`Not moved. ${problems.length} without a place:\n${problems.slice(0, 50).join('\n')}`)

  const things: Record<string, number> = {}
  // What sits in something goes in after it.
  const order = ['Goal', 'Project', 'Task']
  const rank = (n: Node) => (order.includes(n.type) ? order.indexOf(n.type) : order.length)
  for (const n of [...stored].sort((a, b) => rank(a) - rank(b) || a.id - b.id)) {
    const x = ofType(n.type)
    const opened = await openProps(n.userId, 'nodes', n.type, n.properties, n.id) as Record<string, unknown>
    // Each value as it was: encrypted for its new place if it was encrypted, plain (as stored) if it was plain.
    const flat: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(n.properties as Record<string, unknown>)) {
      const list = Array.isArray(v) && v.some(isSealed)
      flat[k] = isPlain(n.type, k) || (!list && !isSealed(v)) ? v
        : ((await mapProps(n.type, { [k]: opened[k] }, (field, value) => encryptValue({ userId: n.userId, table: x.name, field, rowId: n.id }, value))) as Record<string, unknown>)[k]
    }
    const place = places.get(n.id)
    await on.insert(items).values({ id: n.id, userId: n.userId, kind: x.kind }).run()
    await on.insert(x.table).values({
      ...toRow(x, flat), id: n.id, userId: n.userId, createdAt: n.createdAt, updatedAt: n.updatedAt,
      ...(place ? { [x.link!]: place.targetId, linkedAt: place.createdAt } : {}),
    } as never).run()
    things[x.name] = (things[x.name] ?? 0) + 1
  }
  // No id that was ever given out is given again.
  const seq = (await on.all<{ seq: number }>(sql`select seq from sqlite_sequence where name = 'nodes'`))[0]?.seq ?? 0
  await on.run(sql`update sqlite_sequence set seq = max(seq, ${seq}) where name = 'items'`)
  return { things, links: places.size }
}

/** A plain column that is empty reads as not set, where the old one could hold a null. */
const comparable = (n: Node) => ({ ...n, properties: Object.fromEntries(Object.entries(n.properties as object).filter(([k, v]) => !(v === null && isPlain(n.type, k)))) })

/** Reads both, the new through the app's own code, and says every way they differ. Empty is a match. */
export async function differences(today: string): Promise<string[]> {
  const out: string[] = []
  const { byUser } = await readOld()
  for (const [userId, old] of byUser) {
    const now: Old = { nodes: await getNodes(userId), edges: await getEdges(userId) }
    const byId = new Map(now.nodes.map((n) => [n.id, n]))
    if (now.nodes.length !== old.nodes.length) out.push(`user ${userId}: ${old.nodes.length} things before, ${now.nodes.length} now`)
    for (const n of old.nodes) if (!isDeepStrictEqual(comparable(n), byId.get(n.id) && comparable(byId.get(n.id)!))) out.push(`user ${userId}: ${n.type} ${n.id} is not the same`)
    for (let i = -7; i <= 7; i++) {
      const date = addDays(today, i)
      const [a, b] = [old, now].map((d) => buildTodos({ date, ...d }))
      if (!isDeepStrictEqual(a, b)) out.push(`user ${userId}: the lists differ on ${date}`)
      if (!isDeepStrictEqual(remindersIn({ ...a, date }), remindersIn({ ...b, date }))) out.push(`user ${userId}: the reminders differ on ${date}`)
    }
    const blocks = (d: Old) => JSON.stringify(d.edges.filter((e) => e.type === 'scheduled-for').map((e) => [e.sourceId, e.targetId]).sort((x, y) => x[0] - y[0]))
    if (blocks(old) !== blocks(now)) out.push(`user ${userId}: the time blocks differ`)
  }
  return out
}
