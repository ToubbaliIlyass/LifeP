import { getTableColumns, getTableName } from 'drizzle-orm'
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core'
import * as s from '@/lib/db/schema'

/*
 * Which table each type of thing is in, and how its fields map to columns.
 * The app speaks of types and properties; only src/lib/graph/queries.ts and
 * src/lib/db/ know there are tables.
 */

type Link = 'areaId' | 'listId' | 'todoId'
export interface Spec {
  type: string
  /** What `items.kind` says. */
  kind: string
  table: SQLiteTable
  name: string
  /** Every column, by the name the app has for it. */
  columns: Record<string, SQLiteColumn>
  /** The properties with a column of their own. The rest go in `extra`. */
  fields: string[]
  /** The column holding what it sits in, and the types that can be. */
  link?: Link
  into: string[]
}

function spec(type: string, kind: string, table: SQLiteTable, link?: Link, into: string[] = []): Spec {
  const columns = getTableColumns(table) as Record<string, SQLiteColumn>
  const structure = new Set(['id', 'userId', 'extra', 'createdAt', 'updatedAt', ...(link ? [link, 'linkedAt'] : []), ...(table === s.lists ? ['kind', 'areaId', 'linkedAt'] : [])])
  return { type, kind, table, name: getTableName(table), columns, fields: Object.keys(columns).filter((c) => !structure.has(c)), link, into }
}

/** Lists come before what sits in them: copied in this order, no link points at a row that is not there yet. */
export const SPECS: Spec[] = [
  spec('Goal', 'area', s.lists),
  spec('Project', 'project', s.lists, 'areaId', ['Goal']),
  spec('Task', 'todo', s.todos, 'listId', ['Project', 'Goal']),
  spec('Event', 'event', s.events, 'listId', ['Project', 'Goal']),
  spec('TimeBlock', 'time_block', s.timeBlocks, 'todoId', ['Task']),
  spec('Memory', 'memory', s.memories),
  spec('AvailabilityRule', 'availability_rule', s.availabilityRules),
  spec('ActivitySignal', 'activity_signal', s.activitySignals),
  spec('Settings', 'settings', s.userSettings),
  spec('AiUsage', 'ai_usage', s.aiUsage),
  spec('PushDevice', 'push_device', s.pushDevices),
  spec('ApiToken', 'api_token', s.apiTokens),
  spec('SyncOp', 'sync_op', s.syncOps),
]
const byType = new Map(SPECS.map((x) => [x.type, x]))
const byKind = new Map(SPECS.map((x) => [x.kind, x]))

/** One per table: areas and projects share theirs. */
export const TABLE_SPECS = SPECS.filter((x) => x.type !== 'Goal')

export const isStoredType = (type: unknown): type is string => typeof type === 'string' && byType.has(type)
export const ofKind = (kind: string) => byKind.get(kind)!
export function ofType(type: string): Spec {
  const found = byType.get(type)
  if (!found) throw new Error(`There is no place to keep a ${type}`)
  return found
}

/** Whether something of type `child` can sit in something of type `parent`. */
export const canLink = (child: string, parent: string) => !!byType.get(child)?.into.includes(parent)
export const linkType = (child: string) => (child === 'TimeBlock' ? 'scheduled-for' : 'part-of')

/**
 * The fields SQL itself reads or compares, so they must stay readable to it.
 * Per type: a to-do's own field called `hash` is still encrypted.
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
/** Set by one SQL statement for many rows at once (archiving): a time and a flag. */
const ALWAYS_PLAIN = ['archivedAt', 'archiveKeep']
export const isPlain = (type: string | null, field: string) => ALWAYS_PLAIN.includes(field) || !!PLAIN_FIELDS[type ?? '']?.includes(field)

/** One property as its column holds it. */
export const toCell = (type: string, field: string, value: unknown) =>
  value === undefined ? null : isPlain(type, field) ? value : JSON.stringify(value)

/** Properties (already encrypted, if they are to be) as a row's columns, those not set as null. */
export function toRow(x: Spec, props: Record<string, unknown>): Record<string, unknown> {
  const extra = Object.entries(props).filter(([k, v]) => !x.fields.includes(k) && v !== undefined)
  return {
    ...Object.fromEntries(x.fields.map((f) => [f, toCell(x.type, f, props[f])])),
    ...(x.table === s.lists ? { kind: x.kind } : {}),
    extra: JSON.stringify(Object.fromEntries(extra)),
  }
}

/** A row's properties, still as stored (encrypted values not opened). */
export function toProps(x: Spec, row: Record<string, unknown>): Record<string, unknown> {
  const set = x.fields.filter((f) => row[f] !== null && row[f] !== undefined)
  return {
    ...(JSON.parse(String(row.extra)) as Record<string, unknown>),
    ...Object.fromEntries(set.map((f) => [f, isPlain(x.type, f) ? row[f] : JSON.parse(String(row[f]))])),
  }
}
