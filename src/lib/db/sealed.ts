import { randomBytes, type KeyObject } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { CryptError, SEALED, escapePlain, isSealed, masterKeys, seal, unescapePlain, unseal, unwrapKey, wrapKey, writesEncrypted, type Place } from '@/lib/crypt'
import { db, getDb } from '@/lib/db'

/*
 * What is encrypted, and each user's data key. Only the query modules use this:
 * src/lib/graph/queries.ts and src/lib/db/{proposals,node-types,users}.ts.
 *
 * Encrypted: every value inside node and edge `properties`, a node type's
 * schema, a proposal's summary, operations, rejection reason and result, and a
 * user's name and email. A field added later is encrypted without doing
 * anything. Plain only when listed below. Ids, types, statuses and times are
 * columns of their own and stay plain.
 *
 * Do not move or rename stored values in SQL (a migration, a console): each is
 * bound to its user, table and field name, and will not open anywhere else.
 */

/**
 * The fields SQL itself reads or compares, so they must stay readable to it.
 * Per node type: a to-do's own field called `hash` is still encrypted.
 * Adding a name here does not decrypt what is already stored under it.
 */
const PLAIN_FIELDS: Record<string, string[]> = {
  // The outbox's receipt: the change's own random id and the id a device made up, both found by SQL (sync-ops.ts).
  SyncOp: ['op', 'local'],
  // SHA-256 of a random token, looked up by SQL when an AI client signs in.
  ApiToken: ['hash'],
  // The push service's address for one device, matched by SQL so a device is kept once. Not to-do content.
  PushDevice: ['endpoint'],
  // The day the morning summary was last sent, compared by SQL so it goes once. A date.
  Settings: ['remindSummarySentOn'],
}
/** Set on any node by one SQL statement for many rows at once (archiving): a time and a flag. */
const ALWAYS_PLAIN = ['archivedAt', 'archiveKeep']
/** Lists that SQL appends to: the list stays a list, and each thing in it is encrypted. */
const EACH_ITEM: Record<string, string[]> = { PushDevice: ['retry'] }

/** The row a user's wrapped data key lives in. The query modules never return, change or delete it. */
export const KEY_TYPE = 'DataKey'

type Walk = (field: string, value: unknown) => Promise<unknown>

/** Every value in `properties` that is subject to encryption, put through `fn`. `type` is the node's, or null for an edge. */
export async function mapProps(type: string | null, props: unknown, fn: Walk): Promise<unknown> {
  if (!props || typeof props !== 'object' || Array.isArray(props)) return fn('*', props)
  const plain = [...ALWAYS_PLAIN, ...(PLAIN_FIELDS[type ?? ''] ?? [])]
  const out: [string, unknown][] = []
  for (const [k, v] of Object.entries(props)) {
    if (v !== undefined) out.push([k, plain.includes(k) ? v : await mapField(type, k, v, fn)])
  }
  return Object.fromEntries(out)
}

async function mapField(type: string | null, field: string, value: unknown, fn: Walk): Promise<unknown> {
  if (!EACH_ITEM[type ?? '']?.includes(field) || !Array.isArray(value)) return fn(field, value)
  const items: unknown[] = []
  for (const item of value) items.push(await fn(`${field}[]`, item))
  return items
}

/*
 * Data keys, kept in memory once read. Held against the connection they were
 * read on: one read or made inside a transaction is forgotten with it, so a key
 * from a transaction that was rolled back is never used again.
 */
const known = new WeakMap<object, Map<string, KeyObject>>()

const keyRow = async (userId: number) =>
  (await getDb().all<{ properties: string }>(sql`select properties from nodes where user_id = ${userId} and type = ${KEY_TYPE} order by id limit 1`))[0]

export async function dataKey(userId: number, create: boolean): Promise<KeyObject> {
  const master = masterKeys().current
  if (!master) throw new CryptError('there is encrypted data and ACTURE_MASTER_KEY is not set')
  const tag = `${master.id}:${userId}`
  const scope: object = getDb()
  const hit = known.get(db)?.get(tag) ?? known.get(scope)?.get(tag)
  if (hit) return hit
  let row = await keyRow(userId)
  if (!row && create && await hasSealed(userId)) {
    // Read again: another request may have made the key and written with it since the read above.
    // Still none, and it is lost: a second key must never take its place.
    row = await keyRow(userId)
    if (!row) throw new CryptError('the data key of a user with encrypted data is missing')
  }
  if (!row) {
    if (!create) throw new CryptError('there is encrypted data and no data key for it')
    const wrapped = JSON.stringify({ wrapped: wrapKey(master, userId, randomBytes(32)) })
    // Decided by the database, so of two first requests one key is stored, and both read that one.
    await getDb().run(sql`insert into nodes (user_id, type, properties)
      select ${userId}, ${KEY_TYPE}, ${wrapped}
      where not exists (select 1 from nodes where user_id = ${userId} and type = ${KEY_TYPE})`)
    row = (await keyRow(userId))!
  }
  const key = unwrapKey(userId, (JSON.parse(row.properties) as { wrapped?: unknown }).wrapped)
  const map = known.get(scope) ?? new Map<string, KeyObject>()
  known.set(scope, map.set(tag, key))
  return key
}

/** Whether anything of this user's is stored encrypted. Reads only the start of each value. */
export async function hasSealed(userId: number): Promise<boolean> {
  // As a column of text holds it, and as JSON text holds it.
  const json = `"\\u0001e1.`
  const inProps = (table: 'nodes' | 'edges') => sql`exists (select 1 from ${sql.raw(table)} t, json_each(t.properties) j where t.user_id = ${userId} and instr(j.value, ${SEALED}) = 1)`
  const [row] = await getDb().all<{ found: number }>(sql`select (
    ${inProps('nodes')} or ${inProps('edges')}
    or exists (select 1 from nodes t, json_each(t.properties, '$.retry') j where t.user_id = ${userId} and t.type = 'PushDevice' and instr(j.value, ${SEALED}) = 1)
    or exists (select 1 from node_types where user_id = ${userId} and instr(schema, ${json}) = 1)
    or exists (select 1 from proposals where user_id = ${userId} and (instr(summary, ${SEALED}) = 1 or instr(operations, ${json}) = 1
      or instr(rejection_reason, ${SEALED}) = 1 or instr(execution_result, ${json}) = 1))
    or exists (select 1 from users where id = ${userId} and (instr(name, ${SEALED}) = 1 or instr(email, ${SEALED}) = 1))
  ) as found`)
  return !!row.found
}

/** Users a plain write was found safe for, under the key configured at the time. */
const plainSafe = new Set<string>()

/**
 * A plain write beside encrypted data is refused unless the key that opens that
 * data is configured: with a missing or wrong one, the app must not carry on.
 * Looked at once per user per process.
 */
async function checkPlainWrite(userId: number): Promise<void> {
  const tag = `${masterKeys().current?.id ?? '-'}:${userId}`
  if (plainSafe.has(tag)) return
  if (await hasSealed(userId)) await dataKey(userId, false)
  plainSafe.add(tag)
}

export const encryptValue = async (place: Place, value: unknown): Promise<string> =>
  seal(await dataKey(place.userId, true), masterKeys().current!.id, place, value)

/** A value as it is to be stored now. */
export async function sealValue(place: Place, value: unknown): Promise<unknown> {
  if (writesEncrypted()) return encryptValue(place, value)
  await checkPlainWrite(place.userId)
  return escapePlain(value)
}

/** A stored value as it was written. Throws rather than hand back something that is not. */
export async function openValue(place: Place, value: unknown): Promise<unknown> {
  return isSealed(value) ? unseal(await dataKey(place.userId, false), place, value) : unescapePlain(value)
}

/** For a column (not `properties`). Null stays null: it means something. */
export const sealColumn = (place: Place, value: unknown) => (value === null || value === undefined ? Promise.resolve(value) : sealValue(place, value))

export const sealProps = (userId: number, table: 'nodes' | 'edges', type: string | null, props: unknown, rowId?: number) =>
  mapProps(type, props, (field, v) => sealValue({ userId, table, field, rowId }, v)) as Promise<Record<string, unknown>>

/** One field, for a statement that sets fields one by one. */
export const sealField = (userId: number, type: string, field: string, value: unknown, rowId: number) =>
  mapProps(type, { [field]: value }, (f, v) => sealValue({ userId, table: 'nodes', field: f, rowId }, v)).then((o) => (o as Record<string, unknown>)[field])

export const openProps = (userId: number, table: 'nodes' | 'edges', type: string | null, props: unknown, rowId: number) =>
  mapProps(type, props, (field, v) => openValue({ userId, table, field, rowId }, v))
