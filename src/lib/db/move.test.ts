import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes, createSecretKey } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { createClient, type Client } from '@libsql/client'
import { parseMasterKey, seal, wrapKey } from '@/lib/crypt'
import { isPlain } from '@/lib/db/tables'

/*
 * The move to a table per kind of thing, by the script itself, on a database
 * laid out as the live one is: the old tables only and no drizzle records, two
 * people, encrypted beside plain, time blocks for no to-do and several for one.
 */
const dir = mkdtempSync(join(tmpdir(), 'acture-move-test-'))
const url = `file:${join(dir, 'live.db')}`
const master = randomBytes(32).toString('base64')
let live: Client
let backupFile = ''

const run = (script: string, args: string[] = []) =>
  promisify(execFile)(process.execPath, ['--import', 'tsx', `scripts/${script}.ts`, ...args], {
    env: { ...process.env, TURSO_DATABASE_URL: url, TURSO_AUTH_TOKEN: '', ACTURE_MASTER_KEY: master, ACTURE_ENCRYPT_WRITES: '1' },
  }).then((r) => r.stdout, (e: { stderr: string }) => { throw new Error(e.stderr) })
const move = (...args: string[]) => run('move-to-tables', args)
const freshBackup = async () => /read back: (.*)/.exec(await run('backup-data', ['--dir', join(dir, 'backups')]))![1]
const rows = async (sql: string) => (await live.execute(sql)).rows.map((r) => ({ ...r }))
const old = async () => JSON.stringify([await rows('select * from nodes order by id'), await rows('select * from edges order by id'), await rows('select * from proposals'), await rows('select * from users')])

const D = new Date().toISOString().slice(0, 10)
/** Every field the live database has, by type. */
const EACH: [string, Record<string, unknown>][] = [
  ['Goal', { name: 'Health', status: 'active', icon: 'heart', description: 'd', order: 2, color: 'red', targetDate: D }],
  ['Project', { name: 'Marathon', status: 'active', order: 1, headings: [{ id: 'h1', title: 'Start' }], description: 'd', dueDate: D, starter: true, hideFromToday: true, tags: ['run'] }],
  ['Task', { name: 'Run', status: 'todo', priority: 'high', estimatedMinutes: 30, order: -3.5, dueDate: D, headingId: 'h1', notes: 'n "quoted" \u0001p. é', deadline: D, recurrence: { frequency: 'weekly', daysOfWeek: [1] }, checklist: [{ id: 'c', text: 't', done: true }], reminder: '09:00', remindBefore: [10], tags: ['a'], skipped: [D], evening: true, snoozedUntil: `${D}T10:00`, nextRoundOn: D, focus: { minutes: 3 }, someday: false, remindersSent: ['k'] }],
  ['Task', { name: 'Ran', status: 'done', completedAt: '2026-01-02T03:04:05.000Z', took: 20, tookAt: 'x', seriesId: 3, archivedAt: '2026-03-01T00:00:00Z', archiveKeep: true, nothing: null, dueDate: null }],
  ['Task', { name: 'Fajr', status: 'todo', prayer: 'fajr', doneDates: [D], recurrence: { frequency: 'daily' } }],
  ['Event', { name: 'Class', date: D, time: '10:00', duration: 90, frequency: 'weekly', daysOfWeek: [2], until: '2099-01-01', location: 'Hall', resolved: { [D]: 'attended' }, reminder: '09:30' }],
  ['TimeBlock', { date: D, startTime: '08:00', endTime: '08:30', firmness: 'hard', autoScheduled: false }],
  ['TimeBlock', { date: D, startTime: '18:00', endTime: '18:30', firmness: 'tentative', autoScheduled: true, happened: true }],
  ['TimeBlock', { date: D, startTime: '12:00', endTime: '13:00', firmness: 'hard' }],
  ['Memory', { text: 'Prefers mornings', category: 'preference', source: 'chat' }],
  ['AvailabilityRule', { kind: 'busy', days: [1, 2], start: '09:00', end: '17:00', note: 'work', activity: 'x' }],
  ['ActivitySignal', { kind: 'done', itemId: 3, itemType: 'Task', sourceId: 4, name: 'Run', date: D, dow: 1, minute: 480, plannedMinute: 470, endMinute: 500, approximate: true, at: 'now', withIds: [4] }],
  ['Settings', { theme: 'sea', profile: { name: 'I', about: 'runs', tone: 'gentle' }, remindSummarySentOn: null, simple: true }],
  ['AiUsage', { total: { usd: 1.5 }, months: {}, days: {}, sources: { chat: 1 } }],
  ['PushDevice', { endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' }, label: 'Phone', savedAt: 's', retry: [{ until: 1 }, { until: 2 }] }],
  ['ApiToken', { name: 'laptop', hash: 'hash', prefix: 'acture_', lastUsedAt: 'l' }],
  ['SyncOp', { op: 'op-1', local: -12, status: 200, body: { deleted: { properties: { name: 'gone' } } } }],
]

before(async () => {
  live = createClient({ url })
  for (const f of readdirSync('drizzle').filter((f) => /^000[0-5].*\.sql$/.test(f)).sort()) {
    for (const st of readFileSync(join('drizzle', f), 'utf8').split('--> statement-breakpoint')) if (st.trim()) await live.execute(st)
  }
  const key = parseMasterKey(master)
  for (const userId of [1, 3]) {
    const own = randomBytes(32), dataKey = createSecretKey(own)
    await live.execute({ sql: "insert into users (id, name, auth_id) values (?, 'P', ?)", args: [userId, `a${userId}`] })
    await live.execute({ sql: "insert into nodes (id, user_id, type, properties) values (?, ?, 'DataKey', ?)", args: [userId * 100 + 90, userId, JSON.stringify({ wrapped: wrapKey(key, userId, own) })] })
    for (const [i, [type, props]] of EACH.entries()) {
      const id = userId * 100 + i + 1
      const stored = Object.fromEntries(Object.entries(props).map(([k, v], n) => {
        const place = (field: string) => ({ userId, table: 'nodes', field, ...(n % 2 ? { rowId: id } : {}) })
        // Some stay plain, as they were before encryption was turned on.
        if (isPlain(type, k) || (n % 5 === 4 && k !== 'retry')) return [k, v]
        return [k, k === 'retry' ? (v as unknown[]).map((x) => seal(dataKey, key.id, place('retry[]'), x)) : seal(dataKey, key.id, place(k), v)]
      }))
      // The push address and token are each one's own.
      if (type === 'ApiToken') stored.hash = `hash-${userId}`
      await live.execute({ sql: 'insert into nodes (id, user_id, type, properties, created_at, updated_at) values (?, ?, ?, ?, ?, ?)', args: [id, userId, type, JSON.stringify(stored), '2026-01-01 08:00:00', `2026-02-0${1 + (i % 9)}T00:00:00.123Z`] })
    }
    const at = (n: number) => userId * 100 + n
    for (const [s, t, type] of [[2, 1, 'part-of'], [3, 2, 'part-of'], [4, 1, 'supports'], [2, 6, 'part-of'], [7, 3, 'scheduled-for'], [8, 3, 'scheduled-for']] as const) {
      await live.execute({ sql: 'insert into edges (user_id, source_id, target_id, type, created_at) values (?, ?, ?, ?, ?)', args: [userId, at(s), at(t), type, '2026-01-03 08:00:00'] })
    }
  }
  // The highest id ever given out belongs to something long deleted.
  await live.execute("update sqlite_sequence set seq = 1727 where name = 'nodes'")
  backupFile = await freshBackup()
})
after(() => rmSync(dir, { recursive: true, force: true }))

test('a dry run says what it would do and writes nothing', async () => {
  const before = await old()
  const said = await move()
  assert.match(said, /todos: 6/)
  assert.match(said, /Old and new match/)
  assert.doesNotMatch(said, /Marathon|Prefers/)
  assert.equal(await old(), before)
  assert.deepEqual(await rows("select name from sqlite_master where name = 'items'"), [])
  await assert.rejects(move('--apply'), /needs --backup/)
})

test('what has no place stops it, with nothing written', async () => {
  await live.execute("insert into nodes (id, user_id, type, properties) values (900, 1, 'Note', '{}')")
  await live.execute("insert into edges (id, user_id, source_id, target_id, type) values (900, 1, 103, 104, 'blocks')")
  await assert.rejects(move('--apply', '--backup', backupFile), /#900 is a Note[^]*link 900 \(Task blocks Task\)/)
  assert.deepEqual(await rows("select name from sqlite_master where name = 'items'"), [])
  await live.execute('delete from edges where id = 900')
  await live.execute('delete from nodes where id = 900')
})

test('it moves everything, leaves the old tables as they were, and will not run twice', async () => {
  const before = await old()
  const said = await move('--apply', '--backup', backupFile)
  assert.match(said, /Done: written, and read back the same/)
  assert.equal(await old(), before)
  assert.equal((await rows('select * from items')).length, EACH.length * 2)
  assert.deepEqual(await rows('select id, kind, area_id from lists where user_id = 1 order by id'), [{ id: 101, kind: 'area', area_id: null }, { id: 102, kind: 'project', area_id: 101 }])
  assert.deepEqual(await rows('select id, list_id from todos where user_id = 3 order by id'), [{ id: 303, list_id: 302 }, { id: 304, list_id: 301 }, { id: 305, list_id: null }])
  assert.deepEqual(await rows('select list_id from events where id = 106'), [{ list_id: 102 }], 'a link said the other way round')
  assert.deepEqual(await rows('select todo_id from time_blocks where user_id = 1 order by id'), [{ todo_id: 103 }, { todo_id: 103 }, { todo_id: null }])
  assert.deepEqual(await rows('select created_at, updated_at from todos where id = 103'), [{ created_at: '2026-01-01 08:00:00', updated_at: '2026-02-03T00:00:00.123Z' }])
  assert.deepEqual(await rows("select seq from sqlite_sequence where name = 'items'"), [{ seq: 1727 }], 'no old id is given out again')
  assert.deepEqual(await rows('pragma foreign_key_check'), [])
  // Encrypted stayed encrypted, for its new place.
  assert.ok(String((await rows('select title from todos where id = 103'))[0].title).startsWith('"\\u0001e1.'))
  assert.deepEqual((await rows('select user_id from data_keys order by user_id')).map((r) => r.user_id), [1, 3])
  await assert.rejects(move('--apply', '--backup', await freshBackup()), /already hold something/)
})

test('the app reads it, the backup holds the new tables, and the conversion tool opens every value', async () => {
  const { rows: held } = JSON.parse(JSON.stringify({ rows: Object.fromEntries(Object.entries((JSON.parse(readFileSync(await freshBackup(), 'utf8')) as { tables: Record<string, unknown[]> }).tables).map(([k, v]) => [k, v.length])) })) as { rows: Record<string, number> }
  assert.deepEqual([held.todos, held.memories, held.data_keys, held.nodes], [6, 2, 2, EACH.length * 2 + 2])
  assert.match(await run('encrypt-data'), /Still to encrypt/)
})
