import { and, eq, inArray, lt, sql } from 'drizzle-orm'
import { DELETE as deleteNode } from '@/app/api/nodes/[id]/route'
import { POST as restoreNode } from '@/app/api/nodes/restore/route'
import { PATCH as patchTodo } from '@/app/api/todos/[id]/route'
import { POST as convertList } from '@/app/api/todos/[id]/convert/route'
import { POST as keepLength } from '@/app/api/todos/[id]/length/route'
import { POST as skipTodo } from '@/app/api/todos/[id]/skip/route'
import { POST as addTodo } from '@/app/api/todos/route'
import { PATCH as patchEvent } from '@/app/api/events/[id]/route'
import { POST as resolveEvent } from '@/app/api/events/[id]/resolve/route'
import { POST as addEvent } from '@/app/api/events/route'
import { actAs, type CurrentUser } from '@/lib/auth/getCurrentUser'
import { getDb, inTransaction } from '@/lib/db'
import { nodes } from '@/lib/db/schema'
import { createNode } from '@/lib/graph/queries'
import { isLocal } from '@/lib/outbox'

/**
 * Applies changes a device kept in its outbox (src/lib/outbox.ts), each once.
 *
 * A change goes through the same route it always did. Its id and the answer
 * are written with it, in one transaction, as a `SyncOp` node, so when the
 * answer is lost and the device asks again it gets that answer and nothing is
 * done twice. Kept for a month: a device away longer than that may repeat one.
 */
export interface SentOp {
  id: string
  method: string
  path: string
  body?: Record<string, unknown>
  on: number[]
  /** The id the device gave what this makes. */
  local?: number
}
export interface OpResult { id: string; status: number; body: Record<string, unknown> }

type Handler = (request: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response | undefined>
const ROUTES: [string, RegExp, Handler][] = [
  ['POST', /^\/api\/todos$/, addTodo],
  ['PATCH', /^\/api\/todos\/(\d+)$/, patchTodo],
  ['POST', /^\/api\/todos\/(\d+)\/skip$/, skipTodo],
  ['POST', /^\/api\/todos\/(\d+)\/length$/, keepLength],
  ['POST', /^\/api\/todos\/(\d+)\/convert$/, convertList],
  ['POST', /^\/api\/events$/, addEvent],
  ['PATCH', /^\/api\/events\/(\d+)$/, patchEvent],
  ['POST', /^\/api\/events\/(\d+)\/resolve$/, resolveEvent],
  ['DELETE', /^\/api\/nodes\/(\d+)$/, deleteNode],
  ['POST', /^\/api\/nodes\/restore$/, restoreNode],
]

const field = (name: string) => sql<string>`json_extract(${nodes.properties}, ${`$.${name}`})`

async function recorded(userId: number, name: 'op' | 'local', values: (string | number)[]): Promise<OpResult[]> {
  if (!values.length) return []
  const rows = await getDb().select().from(nodes)
    .where(and(eq(nodes.userId, userId), eq(nodes.type, 'SyncOp'), inArray(field(name), values as string[]))).all()
  return rows.map((r) => { const p = r.properties as { op: string; status: number; body: Record<string, unknown> }; return { id: p.op, status: p.status, body: p.body } })
}

/** The answers already given to these, for a device that did not hear them. */
export const landedOps = (userId: number, ids: string[]) => recorded(userId, 'op', ids)

/** The change with every id the device made up replaced by the real one, or null when that thing is not here yet. */
async function withRealIds(userId: number, op: SentOp): Promise<SentOp | null> {
  const wanted = new Set<number>((op.path.match(/\d+/g) ?? []).map(Number).filter(isLocal))
  JSON.stringify(op.body ?? {}, (_, v) => { if (isLocal(v)) wanted.add(v); return v })
  let { path, body } = op
  for (const local of wanted) {
    const id = (await recorded(userId, 'local', [local]))[0]?.body.id
    if (typeof id !== 'number') return null
    path = path.replace(`/${local}`, `/${id}`)
    body = JSON.parse(JSON.stringify(body ?? {}, (_, v) => (v === local ? id : v))) as Record<string, unknown>
  }
  return { ...op, path, body }
}

async function applyOnce(user: CurrentUser, sent: SentOp): Promise<OpResult> {
  const [before] = await recorded(user.id, 'op', [sent.id])
  if (before) return before
  const op = await withRealIds(user.id, sent)
  if (!op) return { id: sent.id, status: 424, body: {} }

  // Undoing a delete: what was deleted is in the answer that delete was given.
  let body = op.body
  if (op.path === '/api/nodes/restore' && typeof body?.of === 'string') {
    const deleted = (await recorded(user.id, 'op', [body.of]))[0]?.body.deleted
    if (!deleted) return { id: op.id, status: 404, body: { error: 'It is no longer there to put back' } }
    body = { ...(deleted as object), previousId: body.previousId }
  }

  for (const [method, path, handler] of ROUTES) {
    const m = op.method === method ? path.exec(op.path) : null
    if (!m) continue
    const request = new Request(`http://acture${op.path}`, { method, ...(method === 'DELETE' ? {} : { body: JSON.stringify(body ?? {}) }) })
    const res = await actAs(user, () => handler(request, { params: Promise.resolve({ id: m[1] }) }))
    // The list it was put in is gone, the thing itself is not: it stays where it was, and the rest of the change counts.
    if (res?.status === 404 && /^(List|Area) not found$/.test(((await res.clone().json().catch(() => ({}))) as { error?: string }).error ?? '')) {
      const rest = { ...op.body }
      for (const k of ['listId', 'headingId', 'areaId']) delete rest[k]
      return applyOnce(user, { ...sent, body: rest })
    }
    // Thrown, so that nothing of it stays.
    if (!res || res.status >= 500) throw new Error(`${op.method} ${op.path} answered ${res?.status}`)
    const result = { id: op.id, status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> }
    if (res.ok) await createNode(user.id, 'SyncOp', { op: op.id, status: result.status, body: result.body, ...(sent.local ? { local: sent.local } : {}) })
    return result
  }
  return { id: op.id, status: 400, body: { error: 'Not a change Acture knows' } }
}

/** Applies them in order. One that fails holds back only those about the same thing. */
export async function applyOps(user: CurrentUser, ops: SentOp[]): Promise<OpResult[]> {
  const held = new Set<number>()
  const results: OpResult[] = []
  for (const op of ops) {
    let r: OpResult = { id: op.id, status: 424, body: {} }
    if (!op.on.some((x) => held.has(x))) {
      try {
        r = await inTransaction(() => applyOnce(user, op))
      } catch (e) {
        console.error('[outbox]', e)
        r = { id: op.id, status: 500, body: {} }
      }
    }
    if (r.status === 424 || r.status >= 500) for (const x of op.on) held.add(x)
    results.push(r)
  }
  // Tidying up must never cost the answers.
  await inTransaction(() => getDb().delete(nodes).where(and(eq(nodes.userId, user.id), eq(nodes.type, 'SyncOp'), lt(nodes.createdAt, sql`datetime('now', '-30 days')`))).run())
    .catch((e) => console.error('[outbox] tidying failed', e))
  return results
}
