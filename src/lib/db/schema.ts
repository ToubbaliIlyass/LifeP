import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core'

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  // Supabase issues UUIDs, but every table here keys off an integer userId
  // and to-dos carry integer references of their own. Rather than
  // re-key everything, a Supabase identity is *linked* to a local user
  // row: authId is the join, and existing data keeps the id it already has.
  authId: text('auth_id').unique(),
  email: text('email'),
  createdAt: text('created_at')
    .notNull()
    .default(sql`(datetime('now'))`),
})

/*
 * What the user has: one table per kind of thing (docs/database.md).
 *
 * Each column is keyed here by the name the app calls it (`dueDate`) and named
 * in the database for what it means (`when_date`). A content column holds the
 * value as JSON text, encrypted when encryption is on (src/lib/db/sealed.ts),
 * so it comes back with the type it had; null is "not set". Readable columns
 * are ids, links, kinds, times of writing and the few listed in tables.ts.
 * A field with no column of its own goes in `extra`.
 */

/** Every id ever given out, and which table holds it: ids are unique across all kinds, so an id alone names a thing. */
export const items = sqliteTable(
  'items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
  },
  (t) => [index('items_user_id_idx').on(t.userId)],
)

const base = () => ({
  id: integer('id').primaryKey().references(() => items.id, { onDelete: 'cascade' }),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  extra: text('extra').notNull().default('{}'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
})
const archive = () => ({
  archivedAt: text('archived_at'),
  archiveKeep: integer('archive_keep', { mode: 'boolean' }),
})
const reminders = () => ({
  reminder: text('reminder_time'),
  remindBefore: text('remind_before'),
  snoozedUntil: text('snoozed_until'),
  remindersSent: text('reminders_sent'),
})

/** Areas (never finished) and projects (which may sit in an area). */
export const lists = sqliteTable(
  'lists',
  {
    ...base(),
    kind: text('kind', { enum: ['area', 'project'] }).notNull(),
    areaId: integer('area_id').references((): AnySQLiteColumn => lists.id, { onDelete: 'set null' }),
    linkedAt: text('linked_at'),
    name: text('title'),
    description: text('notes'),
    status: text('status'),
    completedAt: text('completed_at'),
    dueDate: text('deadline'),
    targetDate: text('target_date'),
    headings: text('headings'),
    tags: text('tags'),
    hideFromToday: text('hide_from_today'),
    icon: text('icon'),
    color: text('color'),
    order: text('sort_order'),
    ...archive(),
  },
  (t) => [
    index('lists_user_id_idx').on(t.userId),
    index('lists_area_id_idx').on(t.areaId),
    check('lists_kind', sql`${t.kind} in ('area', 'project')`),
    check('lists_no_nested_area', sql`${t.kind} = 'project' or ${t.areaId} is null`),
  ],
)

export const todos = sqliteTable(
  'todos',
  {
    ...base(),
    listId: integer('list_id').references(() => lists.id, { onDelete: 'set null' }),
    linkedAt: text('linked_at'),
    name: text('title'),
    notes: text('notes'),
    status: text('status'),
    completedAt: text('completed_at'),
    dueDate: text('when_date'),
    deadline: text('deadline'),
    evening: text('evening'),
    someday: text('someday'),
    priority: text('priority'),
    estimatedMinutes: text('minutes'),
    took: text('took_minutes'),
    tookAt: text('took_at'),
    headingId: text('heading_id'),
    tags: text('tags'),
    checklist: text('checklist'),
    recurrence: text('repeat_rule'),
    /** The first round's id. No foreign key: the rounds stay together after the first is deleted. */
    seriesId: text('series_id'),
    nextRoundOn: text('next_round_on'),
    skipped: text('skipped'),
    prayer: text('prayer_key'),
    doneDates: text('done_dates'),
    ...reminders(),
    remindAt: text('remind_at'),
    noAutoRemind: text('no_auto_remind'),
    order: text('sort_order'),
    ...archive(),
  },
  (t) => [index('todos_user_id_idx').on(t.userId), index('todos_list_id_idx').on(t.listId)],
)

export const events = sqliteTable(
  'events',
  {
    ...base(),
    listId: integer('list_id').references(() => lists.id, { onDelete: 'set null' }),
    linkedAt: text('linked_at'),
    name: text('title'),
    notes: text('notes'),
    location: text('location'),
    date: text('first_date'),
    time: text('time'),
    duration: text('duration_minutes'),
    frequency: text('frequency'),
    daysOfWeek: text('days_of_week'),
    until: text('until_date'),
    /** How each day of it went: { date: 'attended' | 'cancelled' | 'missed' }. */
    resolved: text('resolved_days'),
    ...reminders(),
  },
  (t) => [index('events_user_id_idx').on(t.userId), index('events_list_id_idx').on(t.listId)],
)

/** A place on the clock: for a to-do, or (no `todo_id`) time that is simply kept. */
export const timeBlocks = sqliteTable(
  'time_blocks',
  {
    ...base(),
    todoId: integer('todo_id').references(() => todos.id, { onDelete: 'set null' }),
    linkedAt: text('linked_at'),
    date: text('date'),
    startTime: text('start_time'),
    endTime: text('end_time'),
    firmness: text('firmness'),
    autoScheduled: text('auto_scheduled'),
    happened: text('happened'),
  },
  (t) => [index('time_blocks_user_id_idx').on(t.userId), index('time_blocks_todo_id_idx').on(t.todoId)],
)

/* What the assistant keeps about the user: facts it was told, rules about their week, and what it has seen them do. */

export const memories = sqliteTable(
  'memories',
  { ...base(), text: text('text'), category: text('category'), source: text('source') },
  (t) => [index('memories_user_id_idx').on(t.userId)],
)

export const availabilityRules = sqliteTable(
  'availability_rules',
  {
    ...base(),
    kind: text('kind'),
    days: text('days'),
    start: text('start_time'),
    end: text('end_time'),
    activity: text('activity'),
    note: text('note'),
  },
  (t) => [index('availability_rules_user_id_idx').on(t.userId)],
)

export const activitySignals = sqliteTable(
  'activity_signals',
  {
    ...base(),
    kind: text('kind'),
    itemId: text('item_id'),
    itemType: text('item_type'),
    sourceId: text('source_id'),
    withIds: text('with_ids'),
    name: text('name'),
    date: text('date'),
    dow: text('day_of_week'),
    minute: text('minute'),
    plannedMinute: text('planned_minute'),
    endMinute: text('end_minute'),
    approximate: text('approximate'),
    at: text('recorded_at'),
  },
  (t) => [index('activity_signals_user_id_idx').on(t.userId)],
)

/** One row each. The settings themselves are in `extra`: they are read whole and keep changing. */
export const userSettings = sqliteTable(
  'user_settings',
  { ...base(), remindSummarySentOn: text('remind_summary_sent_on') },
  (t) => [uniqueIndex('user_settings_user_id_unique').on(t.userId)],
)

export const aiUsage = sqliteTable(
  'ai_usage',
  { ...base(), total: text('total'), months: text('months'), days: text('days'), sources: text('sources') },
  (t) => [index('ai_usage_user_id_idx').on(t.userId)],
)

export const pushDevices = sqliteTable(
  'push_devices',
  {
    ...base(),
    endpoint: text('endpoint'),
    keys: text('keys'),
    label: text('label'),
    savedAt: text('saved_at'),
    retry: text('retry'),
  },
  (t) => [index('push_devices_user_id_idx').on(t.userId)],
)

export const apiTokens = sqliteTable(
  'api_tokens',
  {
    ...base(),
    hash: text('token_hash'),
    name: text('name'),
    prefix: text('prefix'),
    lastUsedAt: text('last_used_at'),
  },
  (t) => [index('api_tokens_user_id_idx').on(t.userId), uniqueIndex('api_tokens_token_hash_unique').on(t.hash)],
)

/** The answer each change sent by a device was given (src/lib/sync-ops.ts). */
export const syncOps = sqliteTable(
  'sync_ops',
  {
    ...base(),
    op: text('op'),
    local: integer('local'),
    status: text('status'),
    body: text('body'),
  },
  (t) => [index('sync_ops_user_id_op_idx').on(t.userId, t.op), index('sync_ops_user_id_local_idx').on(t.userId, t.local)],
)

/** Each user's data key, encrypted by the master key (docs/encryption.md). Losing a row loses what it opens. */
export const dataKeys = sqliteTable('data_keys', {
  userId: integer('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  wrapped: text('wrapped').notNull(),
})

/*
 * The tables before these: everything as `nodes` and `edges`. Nothing in the
 * app reads or writes them. They stay, as they were at the move
 * (src/lib/db/move.ts), until docs/database.md says to drop them.
 */
export const nodes = sqliteTable(
  'nodes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    properties: text('properties', { mode: 'json' }).notNull().default('{}'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(datetime('now'))`),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (t) => [
    index('nodes_user_id_idx').on(t.userId),
    index('nodes_user_id_type_idx').on(t.userId, t.type),
  ],
)

export const edges = sqliteTable(
  'edges',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sourceId: integer('source_id')
      .notNull()
      .references(() => nodes.id, { onDelete: 'cascade' }),
    targetId: integer('target_id')
      .notNull()
      .references(() => nodes.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    properties: text('properties', { mode: 'json' }).notNull().default('{}'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (t) => [
    index('edges_user_id_idx').on(t.userId),
    index('edges_source_id_idx').on(t.userId, t.sourceId),
    index('edges_target_id_idx').on(t.userId, t.targetId),
  ],
)

export const nodeTypes = sqliteTable(
  'node_types',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    schema: text('schema', { mode: 'json' }).notNull().default('{}'),
    isBuiltin: integer('is_builtin', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (t) => [
    index('node_types_user_id_idx').on(t.userId),
  ],
)

export const proposals = sqliteTable(
  'proposals',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    summary: text('summary').notNull(),
    operations: text('operations', { mode: 'json' }).notNull().default('[]'),
    status: text('status', { enum: ['pending', 'executing', 'approved', 'rejected', 'undone'] })
      .notNull()
      .default('pending'),
    rejectionReason: text('rejection_reason'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(datetime('now'))`),
    resolvedAt: text('resolved_at'),
    schemaVersion: integer('schema_version').notNull().default(0),
    executionResult: text('execution_result', { mode: 'json' }),
  },
  (t) => [
    index('proposals_user_id_idx').on(t.userId),
    index('proposals_user_id_status_idx').on(t.userId, t.status),
  ],
)

export type Proposal = typeof proposals.$inferSelect
export type NewProposal = typeof proposals.$inferInsert

export type User = typeof users.$inferSelect
export type NewUser = typeof users.$inferInsert

/** A thing of the user's as the app handles it, whichever table it is in: `type` is Task, Project, Goal (an area), Event… */
export interface Node {
  id: number
  userId: number
  type: string
  properties: unknown
  createdAt: string
  updatedAt: string
}
/** That `sourceId` sits in `targetId`: a to-do in a list ('part-of'), a time block for a to-do ('scheduled-for'). Its id is the source's. */
export interface Edge {
  id: number
  userId: number
  sourceId: number
  targetId: number
  type: string
  properties: unknown
  createdAt: string
}
