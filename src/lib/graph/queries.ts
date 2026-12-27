import { and, eq, inArray, notInArray, sql, type SQL } from 'drizzle-orm'
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core'
import { db, getDb } from '@/lib/db'
import { items, lists, proposals, todos } from '@/lib/db/schema'
import { openProps, sealField, sealProps } from '@/lib/db/sealed'
import { canLink, isPlain, linkType, ofKind, ofType, SPECS, toCell, toProps, toRow, type Spec } from '@/lib/db/tables'
import type { Edge, Node } from '@/lib/db/schema'

/*
 * Every function here is async. That is not a style choice: libSQL talks to
 * the database over a network (or a local file through the same async API),
 * so the synchronous .get()/.all()/.run() that better-sqlite3 allowed are
 * gone. Callers must await.
 */

/*
 * The user's things are read and written here and nowhere else (the other
 * tables in src/lib/db/), so that what is stored encrypted (src/lib/db/sealed.ts)
 * is encrypted on the way in and opened on the way out. A value that cannot be
 * opened throws: it is never handed on, left out or written over.
 *
 * Each kind has its own table (src/lib/db/tables.ts). The app works with them
 * all in one shape, a Node; what a thing sits in is a column of its own row
 * (a to-do's list, a project's area, a time block's to-do) and is handed out
 * as an Edge. So a thing sits in one place: linking it moves it.
 */

type Row = Record<string, unknown> & { id: number; userId: number; createdAt: string; updatedAt: string }

const typeOf = (x: Spec, row: Row) => ('kind' in row && x.table === lists ? ofKind(String(row.kind)).type : x.type)

async function open(x: Spec, row: Row): Promise<Node> {
  const type = typeOf(x, row)
  return { id: row.id, userId: row.userId, type, createdAt: row.createdAt, updatedAt: row.updatedAt, properties: await openProps(row.userId, x.name, type, toProps(x, row), row.id) }
}
async function openAll(x: Spec, rows: Row[]): Promise<Node[]> {
  const out: Node[] = []
  for (const row of rows) out.push(await open(x, row))
  return out
}

/** The row of this thing, if it is the user's. */
const mine = (x: Spec, userId: number, id: number) => and(eq(x.columns.id, id), eq(x.columns.userId, userId))
/** Areas and projects share a table: only this type's rows in it. */
const only = (x: Spec) => (x.table === lists ? eq(lists.kind, x.kind as 'area' | 'project') : undefined)

const rowsOf = async (x: Spec, where: SQL | undefined): Promise<Row[]> =>
  (await getDb().select().from(x.table).where(where).orderBy(x.columns.id).all()) as Row[]

async function specOf(userId: number, id: number): Promise<Spec | undefined> {
  const item = await getDb().select({ kind: items.kind }).from(items).where(and(eq(items.id, id), eq(items.userId, userId))).get()
  return item && ofKind(item.kind)
}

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
  const wanted = SPECS.filter((x) => (!filter?.type || x.type === filter.type) && (!filter?.types || filter.types.includes(x.type)))
  const all = await Promise.all(wanted.map(async (x) => openAll(x, await rowsOf(x, and(eq(x.columns.userId, userId), only(x))))))
  return all.flat().sort((a, b) => a.id - b.id)
}

const LINKED = SPECS.filter((x) => x.link)

/** What sits in what. */
export async function getEdges(userId: number, filter?: EdgeFilter): Promise<Edge[]> {
  const wanted = LINKED.filter((x) => !filter?.type || linkType(x.type) === filter.type)
  if (!wanted.length) return []
  const parts = wanted.map((x) => {
    const link = sql.identifier(x.columns[x.link!].name)
    return sql`select id, ${link} as target, ${linkType(x.type)} as type, linked_at as at from ${sql.identifier(x.name)}
      where user_id = ${userId} and ${link} is not null${filter?.sourceId ? sql` and id = ${filter.sourceId}` : sql``}${filter?.targetId ? sql` and ${link} = ${filter.targetId}` : sql``}`
  })
  const rows = await getDb().all<{ id: number; target: number; type: string; at: string | null }>(sql`${sql.join(parts, sql` union all `)} order by id`)
  return rows.map((r) => ({ id: r.id, userId, sourceId: r.id, targetId: r.target, type: r.type, properties: {}, createdAt: r.at ?? '' }))
}

async function insert(userId: number, type: string, properties: Record<string, unknown>, id?: number): Promise<Node> {
  const x = ofType(type)
  const row = toRow(x, await sealProps(userId, x.name, type, properties, id))
  const on = getDb()
  const item = on.insert(items).values({ id, userId, kind: x.kind }).returning({ id: items.id })
  const thing = (as: number | SQL) => on.insert(x.table).values({ ...row, id: as, userId } as never).returning()
  // Alone, both go in one round trip. In a transaction others may be writing between the two, so the id is read back.
  const made = on === db ? (await db.batch([item, thing(id ?? sql`last_insert_rowid()`)]))[1] : await thing((await item)[0].id)
  return open(x, (made as Row[])[0])
}

export async function createNode(userId: number, type: string, properties: Record<string, unknown>): Promise<Node> {
  return insert(userId, type, properties)
}

/**
 * Puts a deleted node back under the id it had, when that id is free, so
 * everything that pointed at it by id (a repeat's series, a change still on
 * its way) points at it again. A new id only if the old one has been taken.
 */
export async function restoreNode(
  userId: number,
  id: number,
  type: string,
  properties: Record<string, unknown>,
): Promise<Node> {
  const taken = await getDb().select({ id: items.id }).from(items).where(eq(items.id, id)).get()
  return insert(userId, type, properties, taken ? undefined : id)
}

/**
 * Puts one thing in another: a to-do or an event in a project or an area, a
 * project in an area, a time block at a to-do. Said either way round, it is
 * the one that can sit in the other that moves; it leaves where it was.
 */
export async function createEdge(userId: number, sourceId: number, targetId: number): Promise<Edge> {
  const [source, target] = await Promise.all([specOf(userId, sourceId), specOf(userId, targetId)])
  if (!source || !target) throw new Error(`#${source ? targetId : sourceId} no longer exists`)
  const turned = !canLink(source.type, target.type)
  if (turned && !canLink(target.type, source.type)) throw new Error(`A ${source.type} cannot be put in a ${target.type}`)
  const [x, id, into] = turned ? [target, targetId, sourceId] : [source, sourceId, targetId]
  const at = new Date().toISOString()
  await getDb().update(x.table).set({ [x.link!]: into, linkedAt: at }).where(mine(x, userId, id)).run()
  return { id, userId, sourceId: id, targetId: into, type: linkType(x.type), properties: {}, createdAt: at }
}

/** Puts a link back as it was, unless the thing has been put somewhere since: then it stays there. */
export async function restoreEdge(userId: number, sourceId: number, targetId: number): Promise<boolean> {
  const source = await specOf(userId, sourceId), target = await specOf(userId, targetId)
  if (!source || !target) return false
  const child = canLink(source.type, target.type) ? sourceId : canLink(target.type, source.type) ? targetId : null
  if (child === null || (await getEdges(userId, { sourceId: child })).length) return false
  await createEdge(userId, sourceId, targetId)
  return true
}

/** The link between these two, whichever way round it is said. */
export async function findExistingEdge(userId: number, a: number, b: number): Promise<Edge | undefined> {
  return (await getEdges(userId, { sourceId: a, targetId: b }))[0] ?? (await getEdges(userId, { sourceId: b, targetId: a }))[0]
}

export async function updateNode(
  userId: number,
  nodeId: number,
  properties: Record<string, unknown>,
): Promise<Node | undefined> {
  // Read first: what cannot be opened is not written over.
  const was = await getNodeById(userId, nodeId)
  if (!was) return undefined
  const x = ofType(was.type)
  const [row] = (await getDb()
    .update(x.table)
    .set({ ...toRow(x, await sealProps(userId, x.name, x.type, properties, nodeId)), updatedAt: new Date().toISOString() })
    .where(mine(x, userId, nodeId))
    .returning()) as Row[]
  return row && open(x, row)
}

/** The columns to set for these fields alone; undefined takes one away. */
async function cells(x: Spec, userId: number, id: number, fields: Record<string, unknown>): Promise<Record<string, unknown>> {
  const set: Record<string, unknown> = {}
  const path = (k: string) => `$.${JSON.stringify(k)}`
  const gone: SQL[] = [], put: SQL[] = []
  for (const [k, value] of Object.entries(fields)) {
    const sealed = value === undefined ? undefined : await sealField(userId, x.name, x.type, k, value, id)
    if (x.fields.includes(k)) set[k] = toCell(x.type, k, sealed)
    else if (sealed === undefined) gone.push(sql`, ${path(k)}`)
    else put.push(sql`, ${path(k)}, json(${JSON.stringify(sealed)})`)
  }
  let extra = sql`${x.columns.extra}`
  if (gone.length) extra = sql`json_remove(${extra}${sql.join(gone)})`
  if (put.length) extra = sql`json_set(${extra}${sql.join(put)})`
  if (gone.length || put.length) set.extra = extra
  return set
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
  const x = ofType(node.type)
  const [row] = (await getDb()
    .update(x.table)
    .set({ ...(await cells(x, userId, node.id, Object.fromEntries(changed.map((k) => [k, next[k]])))), updatedAt: new Date().toISOString() })
    .where(mine(x, userId, node.id))
    .returning()) as Row[]
  return row ? open(x, row) : node
}

/** Turns an area into a project or back, keeping its id, properties and what is in it. */
export async function setListType(userId: number, id: number, type: 'Goal' | 'Project'): Promise<void> {
  const { kind } = ofType(type)
  const on = getDb()
  const list = on.update(lists)
    // An area sits in nothing.
    .set({ kind: kind as 'area' | 'project', updatedAt: new Date().toISOString(), ...(type === 'Goal' ? { areaId: null, linkedAt: null } : {}) })
    .where(and(eq(lists.id, id), eq(lists.userId, userId)))
  const item = on.update(items).set({ kind }).where(and(eq(items.id, id), eq(items.userId, userId), inArray(items.kind, ['area', 'project'])))
  if (on === db) await db.batch([list, item])
  else { await list; await item }
}

export async function deleteNode(userId: number, nodeId: number): Promise<void> {
  // Its row goes with it, and whatever sat in it stays, in nothing: the foreign keys see to both.
  await getDb().delete(items).where(and(eq(items.id, nodeId), eq(items.userId, userId))).run()
}

/** Takes a thing out of what it sits in. A link's id is that thing's. */
export async function deleteEdge(userId: number, id: number): Promise<void> {
  const x = await specOf(userId, id)
  if (x?.link) await getDb().update(x.table).set({ [x.link]: null, linkedAt: new Date().toISOString() }).where(mine(x, userId, id)).run()
}

export async function getNodeById(userId: number, nodeId: number): Promise<Node | undefined> {
  const x = await specOf(userId, nodeId)
  const row = x && (await rowsOf(x, mine(x, userId, nodeId)))[0]
  return row && open(x, row)
}

/*
 * The statements that only the database can make safely: one that decides for
 * itself whether to write, or sets some fields and leaves the rest. A field
 * named here to match on must be a plain one (PLAIN_FIELDS in db/tables.ts).
 */

function plain(x: Spec, name: string): SQLiteColumn {
  if (!isPlain(x.type, name)) throw new Error(`${x.type}.${name} is not readable to the database`)
  return x.columns[name]
}

/** Makes this node only if the user has none of its type (or none with the same `match` field), as decided by the database. */
export async function insertNodeUnlessExists(userId: number, type: string, properties: Record<string, unknown>, match?: string): Promise<void> {
  const x = ofType(type)
  const row = toRow(x, await sealProps(userId, x.name, type, properties))
  const names = Object.keys(row)
  const same = match ? sql` and ${sql.identifier(plain(x, match).name)} = ${properties[match]}` : sql``
  const on = getDb()
  const item = sql`insert into items (user_id, kind) select ${userId}, ${x.kind}
    where not exists (select 1 from ${sql.identifier(x.name)} where user_id = ${userId}${same})`
  const thing = (id: SQL, when: SQL) => sql`insert into ${sql.identifier(x.name)} (id, user_id, ${sql.join(names.map((n) => sql.identifier(x.columns[n].name)), sql`, `)})
    select ${id}, ${userId}, ${sql.join(names.map((n) => sql`${row[n]}`), sql`, `)} where ${when}`
  // The second only when the first did write (see insert()).
  if (on === db) {
    await db.batch([db.run(item), db.run(thing(sql`last_insert_rowid()`, sql`changes() = 1`))])
    return
  }
  const [made] = await on.all<{ id: number }>(sql`${item} returning id`)
  if (!made) return
  const done = await on.all(sql`${thing(sql`${made.id}`, sql`not exists (select 1 from ${sql.identifier(x.name)} where user_id = ${userId}${same})`)} returning id`)
  // Another write in this same transaction got there between the two.
  if (!done.length) await deleteNode(userId, made.id)
}

/** Sets these fields and no others, in one statement. `touch: false` leaves `updatedAt`, so no device reloads for it. */
export async function setFields(userId: number, nodeId: number, type: string, fields: Record<string, unknown>, touch = true): Promise<void> {
  const x = ofType(type)
  const set = await cells(x, userId, nodeId, Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)))
  if (!Object.keys(set).length) return
  await getDb().update(x.table)
    .set({ ...set, ...(touch ? { updatedAt: new Date().toISOString() } : {}) })
    .where(mine(x, userId, nodeId))
    .run()
}

/**
 * Writes a node only if nobody has since it was read. That is what makes a
 * claim: of two runs that overlap one gets it, and a tick made meanwhile is
 * never written over.
 */
export async function replaceIfUnchanged(node: Node, properties: Record<string, unknown>): Promise<boolean> {
  const x = ofType(node.type)
  const row = toRow(x, await sealProps(node.userId, x.name, x.type, properties, node.id))
  const done = await getDb().update(x.table).set({ ...row, updatedAt: new Date().toISOString() })
    .where(and(mine(x, node.userId, node.id), eq(x.columns.updatedAt, node.updatedAt)))
    .returning({ id: x.columns.id }).all()
  return done.length > 0
}

/** Writes `value` to a plain field of the user's node of this type, unless it says so already; true for the one caller that wrote it. */
export async function claimField(userId: number, type: string, name: string, value: string): Promise<boolean> {
  const x = ofType(type)
  const done = await getDb().update(x.table).set({ [name]: value })
    .where(and(eq(x.columns.userId, userId), sql`coalesce(${plain(x, name)}, '') <> ${value}`))
    .returning({ id: x.columns.id }).all()
  return done.length > 0
}

/** Adds to a list inside the database, so what another run has put there stays. */
export async function appendToList(userId: number, nodeId: number, type: string, name: string, item: unknown): Promise<void> {
  const x = ofType(type)
  const [sealed] = await sealField(userId, x.name, type, name, [item], nodeId) as unknown[]
  await getDb().update(x.table)
    .set({
      [name]: sql`json_insert(coalesce(${x.columns[name]}, '[]'), '$[#]', json(${JSON.stringify(sealed)}))`,
      updatedAt: new Date().toISOString(),
    })
    .where(mine(x, userId, nodeId))
    .run()
}

/** Nodes of one type by a plain field. With no user, across everyone: how a token finds its owner. */
export async function findByField(userId: number | null, type: string, name: string, values: (string | number)[]): Promise<Node[]> {
  if (!values.length) return []
  const x = ofType(type)
  return openAll(x, await rowsOf(x, and(userId === null ? undefined : eq(x.columns.userId, userId), inArray(plain(x, name), values))))
}

export async function deleteOlderThan(userId: number, type: string, days: number): Promise<void> {
  const x = ofType(type)
  const old = getDb().select({ id: x.columns.id }).from(x.table)
    .where(and(eq(x.columns.userId, userId), sql`${x.columns.createdAt} < datetime('now', ${`-${days} days`})`))
  await getDb().delete(items).where(and(eq(items.userId, userId), inArray(items.id, old))).run()
}

export async function userIdsWithType(type: string): Promise<number[]> {
  const x = ofType(type)
  return (await getDb().selectDistinct({ id: x.columns.userId }).from(x.table).where(only(x)).all()).map((r) => r.id as number)
}

/** The highest id ever given out. */
export async function lastNodeId(): Promise<number> {
  return (await getDb().all<{ seq: number }>(sql`select seq from sqlite_sequence where name = 'items'`))[0]?.seq ?? 0
}

/** "Start over": everything the user has (but these types, and their data key) and their proposals. Returns how many went. */
export async function clearGraph(userId: number, keep: string[]): Promise<number> {
  const kept = keep.map((t) => ofType(t).kind)
  const removed = await getDb().delete(items).where(and(eq(items.userId, userId), kept.length ? notInArray(items.kind, kept) : undefined)).returning({ id: items.id })
  // Proposals name ids that no longer exist.
  await getDb().delete(proposals).where(eq(proposals.userId, userId))
  return removed.length
}

/*
 * Archiving only sets a flag, in one statement per batch, and leaves
 * `updated_at` alone: for something with no completion time that is the only
 * record of when it was finished (src/lib/archive.ts).
 */

/** SQLite caps the variables in one statement; stay well under it. */
const CHUNK = 400

async function setArchive(userId: number, ids: number[], set: { archivedAt: string | null; archiveKeep?: boolean }) {
  for (let i = 0; i < ids.length; i += CHUNK) {
    for (const t of [todos, lists]) {
      await getDb().update(t).set(set).where(and(eq(t.userId, userId), inArray(t.id, ids.slice(i, i + CHUNK)))).run()
    }
  }
}

/** Puts these away: out of the app's lists, still in the database. */
export const markArchived = (userId: number, ids: number[], at: string) => setArchive(userId, ids, { archivedAt: at })

/** Takes these out of the archive, and marks them so the daily sweep never archives them again. */
export const markRestored = (userId: number, ids: number[]) => setArchive(userId, ids, { archivedAt: null, archiveKeep: true })
