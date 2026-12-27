import { test, before, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { Client } from '@libsql/client'

/*
 * Encryption against a real throwaway database: what is stored, what is read
 * back, the three stages of the rollout, converting and converting back,
 * backup and restore, and a raw search of the file for anything left readable.
 */
const dir = mkdtempSync(join(tmpdir(), 'acture-crypt-'))
const url = `file:${join(dir, 'test.db')}`
process.env.TURSO_DATABASE_URL = url
process.env.TURSO_AUTH_TOKEN = ''
process.env.DEV_TEST_LOGIN = '1'

const KEY_A = randomBytes(32).toString('base64')
const KEY_B = randomBytes(32).toString('base64')
type Stage = 'none' | 'read' | 'write'
function stage(s: Stage, key = KEY_A, previous?: string) {
  for (const k of ['ACTURE_MASTER_KEY', 'ACTURE_MASTER_KEY_PREVIOUS', 'ACTURE_ENCRYPT_WRITES']) delete process.env[k]
  if (s === 'none') return
  process.env.ACTURE_MASTER_KEY = key
  if (previous) process.env.ACTURE_MASTER_KEY_PREVIOUS = previous
  if (s === 'write') process.env.ACTURE_ENCRYPT_WRITES = '1'
}

let client: Client
let q: typeof import('@/lib/graph/queries')
let users: typeof import('@/lib/db/users')
let conv: typeof import('@/lib/db/convert')
let bak: typeof import('@/lib/db/backup')
let crypt: typeof import('@/lib/crypt')
let tables: typeof import('@/lib/db/tables')
let devUser = 0

async function migrated(at: string) {
  const { createClient } = await import('@libsql/client')
  const { drizzle } = await import('drizzle-orm/libsql')
  const { migrate } = await import('drizzle-orm/libsql/migrator')
  const c = createClient({ url: at })
  await migrate(drizzle(c), { migrationsFolder: join(process.cwd(), 'drizzle') })
  return c
}

before(async () => {
  stage('none')
  client = await migrated(url)
  q = await import('@/lib/graph/queries')
  users = await import('@/lib/db/users')
  conv = await import('@/lib/db/convert')
  bak = await import('@/lib/db/backup')
  crypt = await import('@/lib/crypt')
  tables = await import('@/lib/db/tables')
  devUser = (await (await import('@/lib/auth/getCurrentUser')).getCurrentUser())!.id
})
beforeEach(() => stage('write'))
after(() => rmSync(dir, { recursive: true, force: true }))

let people = 0
const newUser = async () => (await users.createUser({ name: `Person ${++people}`, authId: `auth-${people}`, email: `p${people}@example.com` })).id
const raw = async (table: string, column: string, id: number) =>
  String((await client.execute({ sql: `select ${column} as v from ${table} where id = ?`, args: [id] })).rows[0].v)
const specOf = async (id: number) => tables.ofKind(await raw('items', 'kind', id))
/** A thing's properties as they are stored, not opened. */
async function rawProps(id: number): Promise<Record<string, unknown>> {
  const x = await specOf(id)
  const row = (await client.execute({ sql: `select * from ${x.name} where id = ?`, args: [id] })).rows[0]
  return tables.toProps(x, Object.fromEntries(Object.entries(x.columns).map(([key, c]) => [key, row[c.name]])))
}
/** Written over them, behind the app's back. */
async function setProps(id: number, props: Record<string, unknown>) {
  const x = await specOf(id)
  const set = Object.entries(tables.toRow(x, props))
  await client.execute({ sql: `update ${x.name} set ${set.map(([key]) => `${x.columns[key].name} = ?`).join(', ')} where id = ?`, args: [...set.map(([, v]) => v as string | null), id] })
}
const propsOf = async (userId: number, id: number) => (await q.getNodeById(userId, id))!.properties as Record<string, unknown>
const keyRows = async (userId: number) => (await client.execute({ sql: 'select 1 from data_keys where user_id = ?', args: [userId] })).rows.length
const wrappedOf = async (userId: number) => String((await client.execute({ sql: 'select wrapped from data_keys where user_id = ?', args: [userId] })).rows[0].wrapped)
const named = async (userId: number, name: string) => (await q.getNodes(userId)).filter((n) => (n.properties as { name?: string }).name === name)
const sealedText = (v: unknown) => typeof v === 'string' && v.startsWith('\u0001e1.')

test('every field is stored encrypted and read back with its type, except the listed ones', async () => {
  const u = await newUser()
  const props = { name: 'Secret title', count: 3, tags: ['a'], nested: { x: true }, nothing: null, archivedAt: '2026-01-01', hash: 'a field of my own', somethingNew: 'unknown field' }
  const n = await q.createNode(u, 'Task', props)
  assert.deepEqual(n.properties, props)
  assert.deepEqual(await propsOf(u, n.id), props)
  const stored = await rawProps(n.id)
  for (const k of Object.keys(props)) assert.equal(sealedText(stored[k]), k !== 'archivedAt', k)
  assert.ok(sealedText(await raw('users', 'name', u)) && sealedText(await raw('users', 'email', u)))

  const token = await q.createNode(u, 'ApiToken', { name: 'laptop', hash: 'abc', prefix: 'acture_x' })
  assert.equal((await rawProps(token.id)).hash, 'abc')
  assert.ok(sealedText((await rawProps(token.id)).name))
  for (const [type, fact] of [['Memory', { text: 'Prefers mornings', category: 'preference', source: 'chat' }], ['AvailabilityRule', { kind: 'busy', days: [1], start: '09:00', end: '17:00' }], ['ActivitySignal', { kind: 'done', itemId: n.id, name: 'Gym' }]] as const) {
    const kept = await q.createNode(u, type, fact)
    assert.deepEqual(await propsOf(u, kept.id), fact)
    assert.ok(Object.values(await rawProps(kept.id)).every(sealedText), type)
  }
})

test('text that looks encrypted comes back as it was, in every stage', async () => {
  for (const s of ['none', 'read', 'write'] as const) {
    stage(s)
    const u = devUser
    const looks = { name: '\u0001e1.abcd.n.AAAA.BBBB', notes: '\u0001p.x' }
    // Stage none with data already sealed for this user would be refused, which is another test.
    const n = await q.createNode(u, 'Task', looks)
    assert.deepEqual(await propsOf(u, n.id), looks, s)
    await q.deleteNode(u, n.id)
  }
})

test('a value moved to another field, row or user does not open, and nothing is written over it', async () => {
  const [a, b] = [await newUser(), await newUser()]
  const one = await q.createNode(a, 'Task', { name: 'One', notes: 'n' })
  const two = await q.createNode(a, 'Task', { name: 'Two' })
  const theirs = await q.createNode(b, 'Task', { name: 'Theirs' })
  await q.patchNode(a, two, { name: 'Two bound' })
  const [s1, s2, st] = [await rawProps(one.id), await rawProps(two.id), await rawProps(theirs.id)]

  for (const [id, props, why] of [
    [one.id, { ...s1, notes: s1.name }, 'another field'],
    [one.id, { ...s1, name: st.name }, 'another user'],
    [one.id, { ...s1, name: s2.name }, 'a value bound to another row'],
    [one.id, { ...s1, name: '\u0001e1.zz' }, 'damaged'],
  ] as const) {
    await setProps(id, props)
    await assert.rejects(q.getNodes(a), crypt.CryptError, why)
    await assert.rejects(q.getNodeById(a, id), crypt.CryptError, why)
    await assert.rejects(q.updateNode(a, id, { name: 'over' }), crypt.CryptError, why)
    assert.deepEqual(await rawProps(id), props, `${why}: left as it was`)
  }
  await setProps(one.id, s1)
  assert.equal((await propsOf(a, one.id)).name, 'One')
})

test('a wrong or missing key stops reads and writes', async () => {
  const u = await newUser()
  const n = await q.createNode(u, 'Task', { name: 'Kept' })
  const before = await rawProps(n.id)
  for (const [s, key] of [['write', KEY_B], ['read', KEY_B], ['none', KEY_A]] as const) {
    stage(s, key)
    await assert.rejects(q.getNodes(u), crypt.CryptError)
    await assert.rejects(q.getNodeById(u, n.id), crypt.CryptError)
    await assert.rejects(q.updateNode(u, n.id, { name: 'over' }), crypt.CryptError)
    await assert.rejects(users.getUserById(u), crypt.CryptError)
  }
  // With no key even something new is refused: it would sit in plain text beside what is encrypted.
  stage('none')
  await assert.rejects(q.createNode(u, 'Task', { name: 'new' }), /ACTURE_MASTER_KEY is not set/)
  for (const s of ['write', 'read'] as const) {
    stage(s, KEY_B)
    await assert.rejects(q.createNode(u, 'Task', { name: 'new' }), crypt.CryptError, s)
  }
  assert.equal((await client.execute({ sql: "select count(*) as n from todos where user_id = ?", args: [u] })).rows[0].n, 1)
  assert.deepEqual(await rawProps(n.id), before)
})

test('with no key and nothing encrypted it is all plain, as before', async () => {
  stage('none')
  const u = await newUser()
  const n = await q.createNode(u, 'Task', { name: 'Plain', n: 1 })
  assert.deepEqual(await rawProps(n.id), { name: 'Plain', n: 1 })
  assert.equal(await keyRows(u), 0)
})

test('two first writes at once end with one data key that opens both', async () => {
  stage('none')
  const u = await newUser()
  stage('write')
  const made = await Promise.all(Array.from({ length: 8 }, (_, i) => q.createNode(u, 'Task', { name: `t${i}` })))
  assert.equal(await keyRows(u), 1)
  assert.equal((await q.getNodes(u)).length, made.length)
})

test('first writes that start at different moments never fail and end with one key each', async () => {
  for (let person = 0; person < 12; person++) {
    stage('none')
    const u = await newUser()
    stage('write')
    const wait = (turns: number) => new Promise<void>((done) => { const tick = (n: number) => (n ? setImmediate(tick, n - 1) : done()); tick(turns) })
    const made = await Promise.all(Array.from({ length: 6 }, (_, i) => wait(i * person).then(() => q.createNode(u, 'Task', { name: `t${i}` }))))
    assert.equal(await keyRows(u), 1)
    assert.equal((await q.getNodes(u)).length, made.length)
  }
})

test('a data key from a transaction that was rolled back is never used again', async () => {
  stage('none')
  const u = await newUser()
  stage('write')
  const { inTransaction } = await import('@/lib/db')
  await assert.rejects(inTransaction(async () => { await q.createNode(u, 'Task', { name: 'gone' }); throw new Error('no') }), /no/)
  assert.equal(await keyRows(u), 0)
  const n = await q.createNode(u, 'Task', { name: 'stays' })
  const key = crypt.unwrapKey(u, await wrappedOf(u))
  assert.equal(crypt.unseal(key, { userId: u, table: 'todos', field: 'name' }, String((await rawProps(n.id)).name)), 'stays')
})

test('the key record is never listed, found, changed or deleted, and survives Start over', async () => {
  const u = await newUser()
  await q.createNode(u, 'Task', { name: 'x' })
  const before = await wrappedOf(u)
  assert.deepEqual((await q.getNodes(u)).map((n) => n.type), ['Task'])
  assert.deepEqual(await q.getNodes(u, { type: 'DataKey' }), [])
  await assert.rejects(q.createNode(u, 'DataKey', {}))
  await q.clearGraph(u, [])
  assert.equal((await q.getNodes(u)).length, 0)
  assert.equal(await wrappedOf(u), before)
})

test('patches of different fields from one read both land, and unchanged fields are not rewritten', async () => {
  const u = await newUser()
  const n = await q.createNode(u, 'Task', { name: 'Shared', notes: 'old', tags: ['a'] })
  const stored = await rawProps(n.id)
  await Promise.all([q.patchNode(u, n, { name: 'Shared', notes: 'phone', tags: ['a'] }), q.patchNode(u, n, { name: 'Renamed', notes: 'old', tags: ['a'] })])
  assert.deepEqual(await propsOf(u, n.id), { name: 'Renamed', notes: 'phone', tags: ['a'] })
  assert.equal((await rawProps(n.id)).tags, stored.tags)
})

test('rows partly plain and partly encrypted read the same, stage by stage and back', async () => {
  stage('none')
  const u = await newUser()
  const n = await q.createNode(u, 'Task', { name: 'Mixed', notes: 'plain' })
  stage('write')
  await q.patchNode(u, (await q.getNodeById(u, n.id))!, { name: 'Mixed', notes: 'now encrypted' })
  assert.equal((await rawProps(n.id)).name, 'Mixed')
  assert.ok(sealedText((await rawProps(n.id)).notes))
  assert.deepEqual(await propsOf(u, n.id), { name: 'Mixed', notes: 'now encrypted' })
  // Writes switched off again: what is encrypted still reads, new writes are plain.
  stage('read')
  await q.patchNode(u, (await q.getNodeById(u, n.id))!, { name: 'Changed', notes: 'now encrypted' })
  assert.equal((await rawProps(n.id)).name, 'Changed')
  assert.deepEqual(await propsOf(u, n.id), { name: 'Changed', notes: 'now encrypted' })
})

test('the outbox, delete and restore, settings, archive, push retry, tokens and proposals work encrypted', async () => {
  const u = devUser
  const user = { id: u, name: 'Test', email: null }
  const { applyOps } = await import('@/lib/sync-ops')
  const op = { id: 'op-1', method: 'POST', path: '/api/todos', body: { title: 'Sent twice', when: 'today' }, on: [] as number[], local: -5 }
  const [first] = await applyOps(user, [op])
  const [again] = await applyOps(user, [op])
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.deepEqual(again.body, first.body)
  const todo = (await q.getNodes(u, { type: 'Task' })).filter((n) => (n.properties as { name?: string }).name === 'Sent twice')
  assert.equal(todo.length, 1)
  const receipt = (await q.findByField(u, 'SyncOp', 'op', ['op-1']))[0]
  const storedReceipt = await rawProps(receipt.id)
  assert.equal(storedReceipt.op, 'op-1')
  assert.ok(sealedText(storedReceipt.body))

  // Delete, then undo it through the outbox: what was deleted waits, encrypted, in the receipt.
  await applyOps(user, [{ id: 'op-2', method: 'DELETE', path: `/api/nodes/${todo[0].id}`, on: [] }])
  assert.equal(await q.getNodeById(u, todo[0].id), undefined)
  const [back] = await applyOps(user, [{ id: 'op-3', method: 'POST', path: '/api/nodes/restore', body: { of: 'op-2', previousId: todo[0].id }, on: [] }])
  assert.equal(back.status, 200, JSON.stringify(back.body))
  assert.equal((await propsOf(u, todo[0].id)).name, 'Sent twice')

  const { writeSettings, readSettings } = await import('@/lib/settings')
  await Promise.all([writeSettings(u, { theme: 'sea' }), writeSettings(u, { timeZone: 'Africa/Casablanca' })])
  const s = await readSettings(u)
  assert.deepEqual([s.theme, s.timeZone, s.defaultTab], ['sea', 'Africa/Casablanca', 'today'])
  const settingsId = (await q.getNodes(u, { type: 'Settings' }))[0].id
  assert.ok(sealedText((await rawProps(settingsId)).theme))
  assert.ok(await q.claimField(u, 'Settings', 'remindSummarySentOn', '2026-12-23'))
  assert.ok(!await q.claimField(u, 'Settings', 'remindSummarySentOn', '2026-12-23'))
  assert.equal((await readSettings(u)).remindSummarySentOn, '2026-12-23')

  await q.markArchived(u, [todo[0].id], '2026-12-23T00:00:00Z')
  assert.equal((await propsOf(u, todo[0].id)).archivedAt, '2026-12-23T00:00:00Z')
  await q.markRestored(u, [todo[0].id])
  assert.deepEqual([(await propsOf(u, todo[0].id)).archiveKeep, (await propsOf(u, todo[0].id)).name], [true, 'Sent twice'])

  const device = await q.createNode(u, 'PushDevice', { endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } })
  await q.appendToList(u, device.id, 'PushDevice', 'retry', { payload: { title: 'Call Sam' }, until: 1 })
  await q.appendToList(u, device.id, 'PushDevice', 'retry', { payload: { title: 'Call Ann' }, until: 2 })
  const storedDevice = await rawProps(device.id)
  assert.equal(storedDevice.endpoint, 'https://push.example/1')
  assert.ok((storedDevice.retry as unknown[]).length === 2 && (storedDevice.retry as unknown[]).every(sealedText))
  assert.deepEqual(((await propsOf(u, device.id)).retry as { payload: { title: string } }[]).map((r) => r.payload.title), ['Call Sam', 'Call Ann'])

  const tokens = await import('@/lib/auth/api-tokens')
  const t = tokens.newToken()
  const node = await q.createNode(u, tokens.TOKEN_TYPE, { name: 'Claude', hash: t.hash, prefix: t.prefix })
  assert.equal((await tokens.userForToken(t.raw))?.id, u)
  assert.equal((await tokens.userForToken(t.raw))?.name, 'Test')
  assert.equal((await propsOf(u, node.id)).name, 'Claude')
  assert.ok((await propsOf(u, node.id)).lastUsedAt)

  const props = await import('@/lib/db/proposals')
  const proposal = await props.createProposal(u, 'Add the dentist', [{ kind: 'createNode', type: 'Task', properties: { name: 'Dentist', status: 'todo' } }])
  assert.equal(proposal.summary, 'Add the dentist')
  assert.ok(sealedText(await raw('proposals', 'summary', proposal.id)))
  assert.ok((await raw('proposals', 'operations', proposal.id)).startsWith('"\\u0001e1.'))
  assert.equal((await props.getPendingProposals(u))[0].summary, 'Add the dentist')
  const route = await import('@/app/api/proposals/[id]/route')
  const undo = await import('@/app/api/proposals/[id]/undo/route')
  const ctx = { params: Promise.resolve({ id: String(proposal.id) }) }
  const ok = await route.PATCH(new Request('http://a', { method: 'PATCH', body: JSON.stringify({ action: 'approve' }) }), ctx)
  assert.equal(ok.status, 200)
  const dentist = () => q.getNodes(u, { type: 'Task' }).then((all) => all.filter((n) => (n.properties as { name?: string }).name === 'Dentist').length)
  assert.equal(await dentist(), 1)
  assert.equal((await undo.POST(new Request('http://a', { method: 'POST', body: '{}' }), ctx)).status, 200)
  assert.equal(await dentist(), 0)
  const second = await props.createProposal(u, 'No', [])
  await props.rejectProposal(second.id, u, 'not today')
  assert.equal((await props.getRecentRejections(u))[0].rejectionReason, 'not today')
  assert.ok(sealedText(await raw('proposals', 'rejection_reason', second.id)))
})

test('export is readable, and old and new exports import', async () => {
  const u = devUser
  await q.createNode(u, 'Memory', { text: 'Exported words' })
  const exported = await (await (await import('@/app/api/export/route')).GET()).text()
  assert.ok(exported.includes('Exported words'))
  assert.ok(!exported.includes('\\u0001') && !exported.includes('DataKey') && !exported.includes('wrapped'))
  const { POST } = await import('@/app/api/import/route')
  const send = (body: unknown) => POST(new Request('http://a', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }))
  const before = (await q.getNodes(u)).length
  assert.equal((await send(exported)).status, 200)
  // All but the settings: the ones here are in use.
  assert.equal((await q.getNodes(u)).length, before + (JSON.parse(exported) as { nodes: { type: string }[] }).nodes.filter((n) => n.type !== 'Settings').length)
  const old = { version: 1, nodes: [{ id: 1, type: 'Task', properties: { name: 'From an old export' } }, { id: 2, type: 'DataKey', properties: { wrapped: 'x' } }, { id: 3, type: 'Note', properties: { title: 'n' } }, { id: 4, type: 'Goal', properties: { name: 'Old area' } }, { id: 5, type: 'Project', properties: { name: 'Old project' } }], edges: [{ sourceId: 1, targetId: 4, type: 'supports' }, { sourceId: 1, targetId: 5, type: 'part-of' }, { sourceId: 3, targetId: 1, type: 'about' }], nodeTypes: [] }
  assert.deepEqual((await (await send(old)).json()).skipped, { DataKey: 1, Note: 1 })
  assert.equal(await keyRows(u), 1)
  const [imported] = await named(u, 'From an old export')
  assert.ok(sealedText((await rawProps(imported.id)).name))
  const [project] = await named(u, 'Old project')
  assert.deepEqual((await q.getEdges(u, { sourceId: imported.id })).map((e) => e.targetId), [project.id], 'in both a project and an area: the project')
})

test('the master key can be rotated and the old one dropped', async () => {
  const u = await newUser()
  const n = await q.createNode(u, 'Task', { name: 'Before rotation' })
  const stored = await rawProps(n.id)
  stage('write', KEY_B, KEY_A)
  assert.equal((await propsOf(u, n.id)).name, 'Before rotation')
  assert.ok(await conv.rewrap(client) > 0)
  assert.equal(await conv.rewrap(client), 0)
  stage('write', KEY_B)
  assert.equal((await propsOf(u, n.id)).name, 'Before rotation')
  assert.deepEqual(await rawProps(n.id), stored, 'the values themselves do not change')
  // The old key alone no longer opens the stored data key (a running process keeps what it already opened until restarted).
  const wrapped = await wrappedOf(u)
  stage('write', KEY_A)
  assert.throws(() => crypt.unwrapKey(u, wrapped), crypt.CryptError)
  stage('write', KEY_A, KEY_B)
  await conv.rewrap(client)
})

/** Everything in the database as the app sees it. */
async function everything() {
  const out: Record<string, unknown> = {}
  const props = await import('@/lib/db/proposals')
  for (const row of (await client.execute('select id from users order by id')).rows) {
    const u = Number(row.id)
    const ids = (await client.execute({ sql: 'select id from proposals where user_id = ? order by id', args: [u] })).rows
    out[u] = {
      user: await users.getUserById(u),
      nodes: await q.getNodes(u),
      edges: await q.getEdges(u),
      proposals: await Promise.all(ids.map((p) => props.getProposalById(Number(p.id), u))),
    }
  }
  return out
}
const left = async (mode: 'encrypt' | 'decrypt') => Object.values(await conv.survey(client, mode)).reduce((a, c) => a + c.values, 0)

/** A title in every place content is kept, to look for in the file afterwards. */
const MARKERS = ['zqTitle', 'zqMemory', 'zqSummary', 'zqOperation', 'zqRejection', 'zqResult', 'zqReceipt', 'zqRetry', 'zqAbout', 'zqTokenName', 'zqPerson', 'zqExtra', 'zqMail']
const onDisk = () => {
  const bytes = Buffer.concat(readdirSync(dir).filter((f) => f.startsWith('test.db')).map((f) => readFileSync(join(dir, f))))
  return MARKERS.filter((m) => bytes.includes(m))
}

async function plant() {
  stage('none')
  const u = (await users.createUser({ name: 'zqPerson', authId: `auth-planted-${++people}`, email: 'zqMail@example.com' })).id
  const a = await q.createNode(u, 'Task', { name: 'zqTitle', notes: null, n: 1 })
  const b = await q.createNode(u, 'Goal', { name: 'b' })
  await q.createEdge(u, a.id, b.id)
  await q.createNode(u, 'Memory', { text: 'zqMemory', category: 'fact', source: 'chat', aFieldOfItsOwn: 'zqExtra' })
  const props = await import('@/lib/db/proposals')
  const p = await props.createProposal(u, 'zqSummary', [{ kind: 'createNode', type: 'Task', properties: { name: 'zqOperation' } }])
  await props.rejectProposal(p.id, u, 'zqRejection')
  const p2 = await props.createProposal(u, 's', [])
  await props.claimProposal(p2.id, u)
  await props.finishProposal(p2.id, u, { note: 'zqResult' })
  await q.createNode(u, 'SyncOp', { op: 'planted', status: 200, body: { deleted: { properties: { name: 'zqReceipt' } } } })
  const device = await q.createNode(u, 'PushDevice', { endpoint: 'https://push.example/planted', keys: { p256dh: 'p', auth: 'a' } })
  await q.appendToList(u, device.id, 'PushDevice', 'retry', { payload: { title: 'zqRetry' }, until: 1 })
  await (await import('@/lib/settings')).writeSettings(u, { profile: { name: '', about: 'zqAbout', tone: 'gentle' } })
  await q.createNode(u, 'ApiToken', { name: 'zqTokenName', hash: `h-planted-${u}`, prefix: 'acture_' })
  return u
}

test('a backup restores into an empty database exactly, and is checked before a change', async () => {
  await plant()
  stage('write')
  const out = mkdtempSync(join(tmpdir(), 'acture-backup-'))
  try {
    await assert.rejects(bak.backup(client, url, join(process.cwd(), 'backups')), /outside the project/)
    const { file, rows } = await bak.backup(client, url, out)
    bak.verifyFresh(file, url)
    assert.throws(() => bak.verifyFresh(file, 'libsql://another'), /another database/)
    assert.throws(() => bak.verifyFresh(file, url, Date.now() + bak.FRESH_MS + 1), /more than an hour/)
    const copy = join(out, 'damaged.json')
    writeFileSync(copy, readFileSync(file, 'utf8').replace('zqTitle', 'zqTitlf'))
    assert.throws(() => bak.verifyFresh(copy, url), /damaged/)
    await assert.rejects(bak.restore(client, file), /not empty/)
    const fresh = await migrated(`file:${join(out, 'restored.db')}`)
    assert.deepEqual(await bak.restore(fresh, file), rows)
    for (const t of ['users', 'proposals', 'data_keys', 'items', ...tables.TABLE_SPECS.map((x) => x.name)]) {
      const all = async (c: Client) => JSON.stringify((await c.execute(`select * from ${t} order by 1`)).rows)
      assert.equal(await all(fresh), await all(client), t)
    }
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test('converting: stopped halfway and resumed, edited while it runs, nothing lost, and no time changes', async () => {
  stage('write')
  const u = await plant()
  stage('none', KEY_A)
  stage('write')
  const before = await everything()
  const stamps = async () => JSON.stringify((await client.execute(tables.TABLE_SPECS.map((x) => `select id, updated_at from ${x.name}`).join(' union all ') + ' order by id')).rows)
  const at = await stamps()
  const waiting = await left('encrypt')
  assert.ok(waiting > 20)
  assert.ok(onDisk().length === MARKERS.length, 'the search does find plain text')

  let seen = 0
  await assert.rejects(conv.convert(client, 'encrypt', { size: 2, between: async () => { if (++seen === 9) throw new Error('stopped') } }), /stopped/)
  const halfway = await left('encrypt')
  assert.ok(halfway > 0 && halfway < waiting)
  assert.deepEqual(await everything(), before, 'half converted reads the same')
  assert.equal(await stamps(), at)

  // Edit each of this user's to-dos at the worst moment: after it is read, before it is written.
  const task = (await q.getNodes(u, { type: 'Task' }))[0]
  await setProps(task.id, { name: 'zqTitle', notes: null, n: 1 })
  let edited = false
  const counts = await conv.convert(client, 'encrypt', {
    size: 2,
    between: async (table, id) => {
      if (table !== 'todos' || id !== task.id || edited) return
      edited = true
      await q.patchNode(u, (await q.getNodeById(u, id))!, { name: 'zqTitle', notes: 'edited during conversion', n: 1 })
    },
  })
  assert.ok(edited && counts.todos.retried === 1)
  assert.equal(await left('encrypt'), 0)
  assert.equal((await propsOf(u, task.id)).notes, 'edited during conversion')
  assert.deepEqual(await conv.convert(client, 'encrypt'), Object.fromEntries(Object.keys(counts).map((k) => [k, { rows: 0, values: 0, retried: 0 }])))

  const sealed = await everything()
  await client.execute('VACUUM')
  await client.execute('PRAGMA wal_checkpoint(TRUNCATE)')
  assert.deepEqual(onDisk(), [], 'nothing readable is left in the database files')

  // And all the way back, with no key afterwards.
  stage('read')
  await conv.convert(client, 'decrypt')
  assert.equal(await left('decrypt'), 0)
  assert.deepEqual(await everything(), sealed)
  stage('none')
  assert.deepEqual(await everything(), sealed)
})

test('a damaged value stops a conversion, which writes nothing over it', async () => {
  const u = await newUser()
  const n = await q.createNode(u, 'Task', { name: 'x' })
  const good = await rawProps(n.id)
  const bad = { name: String(good.name).replace(/.{6}$/, 'AAAAAA') }
  await setProps(n.id, bad)
  await assert.rejects(conv.survey(client, 'decrypt'), crypt.CryptError)
  await assert.rejects(conv.convert(client, 'decrypt'), crypt.CryptError)
  assert.deepEqual(await rawProps(n.id), bad)
  await setProps(n.id, good)
})

// Last: it unlinks every user.
test('the first sign-in claims the old row, name kept and email stored encrypted', async () => {
  stage('write')
  await client.execute('update users set auth_id = null')
  const claimed = await users.claimFirstUser('first-sign-in', 'owner@example.com')
  assert.equal(claimed!.email, 'owner@example.com')
  assert.ok(sealedText(await raw('users', 'email', claimed!.id)))
  assert.equal((await users.getUserByAuthId('first-sign-in'))!.name, claimed!.name)
  assert.equal(await users.claimFirstUser('second', 'b@example.com'), undefined)
})
