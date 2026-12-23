import { and, eq, inArray, lt, ne, sql, type SQL } from 'drizzle-orm'
import { getDb } from '@/lib/db'
import { edges, nodes, proposals } from '@/lib/db/schema'
import { KEY_TYPE, openProps, sealField, sealProps } from '@/lib/db/sealed'
import type { Edge, NewEdge, NewNode, Node } from '@/lib/db/schema'

/*
 * Every function here is async. That is not a style choice: libSQL talks to
 * the database over a network (or a local file through the same async API),
 * so the synchronous .get()/.all()/.run() that better-sqlite3 allowed are
 * gone. Callers must await.
 */

/*
 * Nodes and edges are read and written here and nowhere else (the other tables
 * in src/lib/db/), so that what is stored encrypted (src/lib/db/sealed.ts) is
 * encrypted on the way in and opened on the way out. A value that cannot be
 * opened throws: it is never handed on, left out or written over.
 */

/** The row holding a user's wrapped data key is not one of their things: nothing here returns, changes or deletes it. */
const notKey = ne(nodes.type, KEY_TYPE)
function refuseKeyType(type: string) {
  if (type === KEY_TYPE) throw new Error(`${KEY_TYPE} is not a type of thing`)
}

async function open(row: Node): Promise<Node> {
  return { ...row, properties: await openProps(row.userId, 'nodes', row.type, row.properties, row.id) }
}
async function openAll(rows: Node[]): Promise<Node[]> {
  const out: Node[] = []
  for (const row of rows) out.push(await open(row))
  return out
}
const openEdge = async (row: Edge): Promise<Edge> => ({ ...row, properties: await openProps(row.userId, 'edges', null, row.properties, row.id) })

export interface NodeFilter {
  type?: string
  /** Only these types: for a hot path that must not read every learning record ever written. */
  types?: string[]
}

export interface EdgeFilter {
  sourceId?: number
  targetId?: number
  type?: string
}

export async function getNodes(userId: number, filter?: NodeFilter): Promise<Node[]> {
  const conditions = [eq(nodes.userId, userId), notKey]
  if (filter?.type) conditions.push(eq(nodes.type, filter.type))
  if (filter?.types) conditions.push(inArray(nodes.type, filter.types))
  return openAll(await getDb().select().from(nodes).where(and(...conditions)).all())
}

export async function getEdges(userId: number, filter?: EdgeFilter): Promise<Edge[]> {
  const conditions = [eq(edges.userId, userId)]
  if (filter?.sourceId) conditions.push(eq(edges.sourceId, filter.sourceId))
  if (filter?.targetId) conditions.push(eq(edges.targetId, filter.targetId))
  if (filter?.type) conditions.push(eq(edges.type, filter.type))
  const out: Edge[] = []
  for (const row of await getDb().select().from(edges).where(and(...conditions)).all()) out.push(await openEdge(row))
  return out
}

export async function createNode(
  userId: number,
  type: string,
  properties: Record<string, unknown>,
): Promise<Node> {
  refuseKeyType(type)
  return open(await getDb()
    .insert(nodes)
    .values({ userId, type, properties: await sealProps(userId, 'nodes', type, properties) } satisfies NewNode)
    .returning()
    .get())
}

/**
 * Puts a deleted node back under the id it had, when that id is free, so
 * everything that pointed at it by id (an identity's lists, a
 * repeat's series) points at it again. A new id only if the old one has been taken.
 */
export async function restoreNode(
  userId: number,
  id: number,
  type: string,
  properties: Record<string, unknown>,
): Promise<Node> {
  const taken = await getDb().select({ id: nodes.id }).from(nodes).where(eq(nodes.id, id)).get()
  if (taken) return createNode(userId, type, properties)
  refuseKeyType(type)
  const values = { id, userId, type, properties: await sealProps(userId, 'nodes', type, properties, id) } satisfies NewNode
  return open(await getDb().insert(nodes).values(values).returning().get())
}

export async function createEdge(
  userId: number,
  sourceId: number,
  targetId: number,
  type: string,
  properties: Record<string, unknown> = {},
): Promise<Edge> {
  return openEdge(await getDb()
    .insert(edges)
    .values({ userId, sourceId, targetId, type, properties: await sealProps(userId, 'edges', null, properties) } satisfies NewEdge)
    .returning()
    .get())
}

/**
 * An identical source→target→type edge already in the graph, if any.
 *
 * The AI re-proposes relationships it can already see in the graph snapshot,
 * which silently accumulated duplicate parallel edges. Callers that write on
 * the model's behalf dedupe through this.
 */
export async function findExistingEdge(
  userId: number,
  sourceId: number,
  targetId: number,
  type: string,
): Promise<Edge | undefined> {
  return (await getEdges(userId, { sourceId, targetId, type }))[0]
}

export async function updateNode(
  userId: number,
  nodeId: number,
  properties: Record<string, unknown>,
): Promise<Node | undefined> {
  // Read first: what cannot be opened is not written over.
  const was = await getNodeById(userId, nodeId)
  if (!was) return undefined
  const row = await getDb()
    .update(nodes)
    .set({ properties: await sealProps(userId, 'nodes', was.type, properties, nodeId), updatedAt: new Date().toISOString() })
    .where(and(eq(nodes.id, nodeId), eq(nodes.userId, userId)))
    .returning()
    .get()
  return row && open(row)
}

/**
 * Writes what differs between `node`, as it was read, and `next`: only those
 * fields, in one statement. Two devices changing different fields of one
 * to-do at the same moment both keep their change.
 */
export async function patchNode(userId: number, node: Node, next: Record<string, unknown>): Promise<Node> {
  const was = node.properties as Record<string, unknown>
  const same = (k: string) => JSON.stringify(was[k]) === JSON.stringify(next[k])
  const changed = [...new Set([...Object.keys(was), ...Object.keys(next)])].filter((k) => !same(k))
  if (!changed.length) return node
  const path = (k: string) => `$.${JSON.stringify(k)}`
  const gone = changed.filter((k) => next[k] === undefined).map((k) => sql`, ${path(k)}`)
  const set: SQL[] = []
  for (const k of changed.filter((k) => next[k] !== undefined)) {
    set.push(sql`, ${path(k)}, json(${JSON.stringify(await sealField(userId, node.type, k, next[k], node.id))})`)
  }
  let properties = sql`${nodes.properties}`
  if (gone.length) properties = sql`json_remove(${properties}${sql.join(gone)})`
  if (set.length) properties = sql`json_set(${properties}${sql.join(set)})`
  const row = await getDb()
    .update(nodes)
    .set({ properties, updatedAt: new Date().toISOString() })
    .where(and(eq(nodes.id, node.id), eq(nodes.userId, userId), notKey))
    .returning()
    .get()
  return row ? open(row) : node
}

/**
 * Changes what a node is, keeping its id, properties and every edge.
 *
 * Only for types that share a shape — a Task becoming a Milestone keeps its
 * name, status and due date and simply stops being scheduled as work.
 */
export async function setNodeType(userId: number, nodeId: number, type: string): Promise<Node | undefined> {
  refuseKeyType(type)
  const row = await getDb()
    .update(nodes)
    .set({ type, updatedAt: new Date().toISOString() })
    .where(and(eq(nodes.id, nodeId), eq(nodes.userId, userId), notKey))
    .returning()
    .get()
  return row && open(row)
}

export async function deleteNode(userId: number, nodeId: number): Promise<void> {
  // Foreign key cascade removes connected edges when the node is deleted.
  await getDb().delete(nodes).where(and(eq(nodes.id, nodeId), eq(nodes.userId, userId), notKey)).run()
}

export async function deleteEdge(userId: number, edgeId: number): Promise<void> {
  await getDb().delete(edges).where(and(eq(edges.id, edgeId), eq(edges.userId, userId))).run()
}

export async function getNodeById(userId: number, nodeId: number): Promise<Node | undefined> {
  const row = await getDb()
    .select()
    .from(nodes)
    .where(and(eq(nodes.id, nodeId), eq(nodes.userId, userId), notKey))
    .get()
  return row && open(row)
}

export async function searchNodes(userId: number, query: string, types?: string[]): Promise<Node[]> {
  const lower = query.toLowerCase()
  const all = await getNodes(userId, types?.length ? { types } : undefined)
  return all.filter((n) => JSON.stringify(n.properties).toLowerCase().includes(lower))
}

/*
 * The statements that only the database can make safely: one that decides for
 * itself whether to write, or sets some fields and leaves the rest. A field
 * named here to match on must be a plain one (PLAIN_FIELDS in db/sealed.ts).
 */

const field = (name: string) => sql<string>`json_extract(${nodes.properties}, ${`$.${name}`})`

/** Makes this node only if the user has none of its type (or none with the same `match` field), as decided by the database. */
export async function insertNodeUnlessExists(userId: number, type: string, properties: Record<string, unknown>, match?: string): Promise<void> {
  refuseKeyType(type)
  const sealed = JSON.stringify(await sealProps(userId, 'nodes', type, properties))
  const same = match ? sql` and json_extract(properties, ${`$.${match}`}) = ${properties[match] as string}` : sql``
  await getDb().run(sql`insert into nodes (user_id, type, properties)
    select ${userId}, ${type}, ${sealed}
    where not exists (select 1 from nodes where user_id = ${userId} and type = ${type}${same})`)
}

/** Sets these fields and no others, in one statement. `touch: false` leaves `updatedAt`, so no device reloads for it. */
export async function setFields(userId: number, nodeId: number, type: string, fields: Record<string, unknown>, touch = true): Promise<void> {
  const sets: SQL[] = []
  // The key goes into a JSON path: only a plain name can.
  for (const [k, v] of Object.entries(fields).filter(([k, v]) => v !== undefined && /^\w+$/.test(k))) {
    sets.push(sql`, ${`$.${k}`}, json(${JSON.stringify(await sealField(userId, type, k, v, nodeId))})`)
  }
  if (!sets.length) return
  await getDb().update(nodes)
    .set({ properties: sql`json_set(${nodes.properties}${sql.join(sets)})`, ...(touch ? { updatedAt: new Date().toISOString() } : {}) })
    .where(and(eq(nodes.id, nodeId), eq(nodes.userId, userId), notKey))
    .run()
}

/**
 * Writes a node only if nobody has since it was read. That is what makes a
 * claim: of two runs that overlap one gets it, and a tick made meanwhile is
 * never written over.
 */
export async function replaceIfUnchanged(node: Node, properties: Record<string, unknown>): Promise<boolean> {
  const sealed = await sealProps(node.userId, 'nodes', node.type, properties, node.id)
  const done = await getDb().update(nodes).set({ properties: sealed, updatedAt: new Date().toISOString() })
    .where(and(eq(nodes.id, node.id), eq(nodes.userId, node.userId), eq(nodes.updatedAt, node.updatedAt), notKey))
    .returning({ id: nodes.id }).all()
  return done.length > 0
}

/** Writes `value` to a plain field of the user's node of this type, unless it says so already; true for the one caller that wrote it. */
export async function claimField(userId: number, type: string, name: string, value: string): Promise<boolean> {
  const done = await getDb().update(nodes)
    .set({ properties: sql`json_set(${nodes.properties}, ${`$.${name}`}, ${value})` })
    .where(and(eq(nodes.userId, userId), eq(nodes.type, type), sql`coalesce(${field(name)}, '') <> ${value}`))
    .returning({ id: nodes.id }).all()
  return done.length > 0
}

/** Adds to a list inside the database, so what another run has put there stays. */
export async function appendToList(userId: number, nodeId: number, type: string, name: string, item: unknown): Promise<void> {
  const [sealed] = await sealField(userId, type, name, [item], nodeId) as unknown[]
  await getDb().update(nodes)
    // A plain item is a JSON object and goes in as json(); a sealed one is a string and goes in as it is.
    .set({
      properties: typeof sealed === 'string'
        ? sql`json_set(json_insert(${nodes.properties}, ${`$.${name}`}, json('[]')), ${`$.${name}[#]`}, ${sealed})`
        : sql`json_set(json_insert(${nodes.properties}, ${`$.${name}`}, json('[]')), ${`$.${name}[#]`}, json(${JSON.stringify(sealed)}))`,
      updatedAt: new Date().toISOString(),
    })
    .where(and(eq(nodes.id, nodeId), eq(nodes.userId, userId), notKey))
    .run()
}

/** Nodes of one type by a plain field. With no user, across everyone: how a token finds its owner. */
export async function findByField(userId: number | null, type: string, name: string, values: (string | number)[]): Promise<Node[]> {
  if (!values.length) return []
  refuseKeyType(type)
  return openAll(await getDb().select().from(nodes)
    .where(and(userId === null ? undefined : eq(nodes.userId, userId), eq(nodes.type, type), inArray(field(name), values as string[])))
    .all())
}

export async function deleteOlderThan(userId: number, type: string, days: number): Promise<void> {
  refuseKeyType(type)
  await getDb().delete(nodes).where(and(eq(nodes.userId, userId), eq(nodes.type, type), lt(nodes.createdAt, sql`datetime('now', ${`-${days} days`})`))).run()
}

export async function userIdsWithType(type: string): Promise<number[]> {
  return (await getDb().selectDistinct({ id: nodes.userId }).from(nodes).where(eq(nodes.type, type)).all()).map((r) => r.id)
}

/** The highest node id ever given out. */
export async function lastNodeId(): Promise<number> {
  return (await getDb().get<{ seq: number }>(sql`select seq from sqlite_sequence where name = 'nodes'`))?.seq ?? 0
}

/** "Start over": the user's nodes (but these types, and their data key), edges and proposals. Returns how many nodes went. */
export async function clearGraph(userId: number, keep: string[]): Promise<number> {
  const removed = await getDb().delete(nodes).where(and(eq(nodes.userId, userId), notKey, ...keep.map((t) => ne(nodes.type, t)))).returning({ id: nodes.id })
  // Edges cascade with their nodes; this is so none is left between nodes that were kept.
  if (keep.length) await getDb().delete(edges).where(eq(edges.userId, userId))
  // Proposals name node ids that no longer exist.
  await getDb().delete(proposals).where(eq(proposals.userId, userId))
  return removed.length
}

/*
 * Archiving only sets a flag in a node's properties, in one statement per
 * batch, and leaves `updated_at` alone: for a node with no completion time
 * that is the only record of when it was finished (src/lib/archive.ts).
 * Both fields are plain ones.
 */

/** SQLite caps the variables in one statement; stay well under it. */
const CHUNK = 400

async function inChunks(userId: number, ids: number[], value: SQL) {
  for (let i = 0; i < ids.length; i += CHUNK) {
    await getDb()
      .update(nodes)
      .set({ properties: value as never })
      .where(and(eq(nodes.userId, userId), inArray(nodes.id, ids.slice(i, i + CHUNK))))
      .run()
  }
}

/** Puts these away: out of the app's lists, still in the database. */
export async function markArchived(userId: number, ids: number[], at: string) {
  if (ids.length) await inChunks(userId, ids, sql`json_set(${nodes.properties}, '$.archivedAt', ${at})`)
}

/** Takes these out of the archive, and marks them so the daily sweep never archives them again. */
export async function markRestored(userId: number, ids: number[]) {
  if (ids.length) await inChunks(userId, ids, sql`json_remove(json_set(${nodes.properties}, '$.archiveKeep', json('true')), '$.archivedAt')`)
}
