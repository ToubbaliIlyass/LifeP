import webpush, { type PushSubscription } from 'web-push'
import { and, eq, sql } from 'drizzle-orm'
import { db, getDb } from '@/lib/db'
import { nodes, users } from '@/lib/db/schema'
import type { Node } from '@/lib/db/schema'
import { deleteNode, getEdges, getNodes, updateNode } from '@/lib/graph/queries'
import { readSettings, writeSettings } from '@/lib/settings'
import { momentIn, zoneFor } from '@/lib/clock'
import { buildTodos, TODO_TYPES } from '@/lib/todos'
import { dueReminders, markSent, reminderPrefs, remindersIn, sentOn, shift, type Reminder } from '@/lib/reminders'

/**
 * Reminders that arrive with Acture closed.
 *
 * Each device that turned notifications on is a PushDevice node — its push
 * endpoint and keys — private to the user and never shown to the assistant.
 * Once a minute a scheduled job calls /api/reminders/dispatch, which runs
 * dispatchAll(): for everyone with a device, work out what src/lib/reminders.ts
 * says is due on their own wall clock, send it to each of their devices, and
 * write it down on the item so it is never sent twice.
 *
 * A send that fails for the moment (no answer, 429, a 5xx) is kept on the
 * device it was for and tried again the next minute, there only: the devices
 * that got it are not asked again. It is dropped once it is too old to be
 * useful, or the thing it is about is done, moved or gone.
 */

export const PUSH_TYPE = 'PushDevice'

/** What the service worker (public/sw.js) receives. */
export interface PushPayload {
  title: string
  body: string
  tag: string
  url: string
  /** Enough for the notification's Done and Snooze buttons to act on. */
  kind?: 'todo' | 'event'
  id?: number
  itemType?: string
}

let configured = false
function configure(): boolean {
  if (configured) return true
  const pub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY
  if (!pub || !priv) return false
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'https://app.acture.co', pub, priv)
  configured = true
  return true
}

function asSubscription(p: Record<string, unknown>): PushSubscription | null {
  const keys = p.keys as { p256dh?: unknown; auth?: unknown } | undefined
  if (typeof p.endpoint !== 'string' || typeof keys?.p256dh !== 'string' || typeof keys?.auth !== 'string') return null
  return { endpoint: p.endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }
}

/**
 * Remembers a device; the same endpoint twice is one device. Called on every
 * load of the app (src/lib/push.ts), so a device already known is not
 * written: that would look like a change to every other device.
 */
export async function saveDevice(userId: number, sub: PushSubscription, label: string) {
  const existing = (await getNodes(userId, { type: PUSH_TYPE })).find((n) => (n.properties as Record<string, unknown>).endpoint === sub.endpoint)
  const props = { endpoint: sub.endpoint, keys: sub.keys, label: label.slice(0, 120), savedAt: new Date().toISOString() }
  const had = existing && asSubscription(existing.properties as Record<string, unknown>)
  if (had && had.keys.p256dh === sub.keys.p256dh && had.keys.auth === sub.keys.auth) return
  if (existing) await updateNode(userId, existing.id, props)
  // Decided by the database: two tabs opening at once would each make one, and every reminder would come twice.
  else await getDb().run(sql`insert into nodes (user_id, type, properties)
    select ${userId}, ${PUSH_TYPE}, ${JSON.stringify(props)}
    where not exists (select 1 from nodes where user_id = ${userId} and type = ${PUSH_TYPE} and json_extract(properties, '$.endpoint') = ${sub.endpoint})`)
}

/** The user's devices, each once even if it was written down twice. */
async function devicesOf(userId: number): Promise<Node[]> {
  const endpoint = (n: Node) => (n.properties as Record<string, unknown>).endpoint
  const all = await getNodes(userId, { type: PUSH_TYPE })
  return all.filter((n, i) => all.findIndex((m) => endpoint(m) === endpoint(n)) === i)
}

/** Forgets a device — turned off, or gone. */
export async function removeDevice(userId: number, endpoint: string) {
  for (const n of await getNodes(userId, { type: PUSH_TYPE })) {
    if ((n.properties as Record<string, unknown>).endpoint === endpoint) await deleteNode(userId, n.id)
  }
}

/** Hands one payload to a push service. Replaced in tests. */
export type Send = (sub: PushSubscription, payload: string, ttlSeconds: number) => Promise<unknown>
const viaWebPush: Send = (sub, payload, TTL) => webpush.sendNotification(sub, payload, { TTL, urgency: 'high', timeout: 10_000 })

type Outcome = 'sent' | 'gone' | 'later' | 'refused'

async function deliver(userId: number, device: Node, payload: PushPayload, ttlSeconds: number, send: Send): Promise<Outcome> {
  const sub = asSubscription(device.properties as Record<string, unknown>)
  if (!sub) return 'refused'
  try {
    await send(sub, JSON.stringify(payload), ttlSeconds)
    return 'sent'
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode
    if (status === 404 || status === 410) { await deleteNode(userId, device.id); return 'gone' }
    // No status at all is no answer: the network, or the push service down.
    if (status === undefined || status === 408 || status === 429 || status >= 500) return 'later'
    console.error('[push] refused', status)
    return 'refused'
  }
}

/** Sends to every device the user has; drops the ones the push service says are gone. */
export async function sendToUser(userId: number, payload: PushPayload): Promise<{ sent: number; gone: number }> {
  if (!configure()) return { sent: 0, gone: 0 }
  const outcomes = await Promise.all((await devicesOf(userId)).map((d) => deliver(userId, d, payload, 15 * 60, viaWebPush)))
  return { sent: outcomes.filter((o) => o === 'sent').length, gone: outcomes.filter((o) => o === 'gone').length }
}

function payloadFor(r: Reminder): PushPayload {
  // A summary is about no one item: no kind, so the notification carries no Done or Snooze (public/sw.js).
  if (r.kind === 'summary') return { title: r.title, body: r.body, tag: r.key, url: '/app' }
  return { title: r.title, body: r.body, tag: r.key, url: '/app', kind: r.kind, id: r.id, itemType: r.itemType }
}

/**
 * How long a reminder is worth delivering to a phone that was off or asleep.
 * One tied to a moment ("in 10 minutes", "ended") soon stops being true; one
 * set by hand, or the morning's summary, is still wanted hours later.
 */
function lastsSeconds(r: Reminder): number {
  return r.kind === 'event' || (r.auto && r.kind !== 'summary') || r.body.startsWith('In ') ? 60 * 60 : 4 * 60 * 60
}

/** A reminder still owed to one device: kept on its node, as `retry`. */
interface Owed { payload: PushPayload; until: number }
const owedOn = (d: Node): Owed[] => {
  const v = (d.properties as Record<string, unknown>).retry
  return Array.isArray(v) ? (v as Owed[]).filter((o) => typeof o?.until === 'number' && typeof o.payload?.tag === 'string') : []
}

/**
 * Writes a node only if nobody has since it was read. That is what makes a
 * claim: of two runs that overlap one gets it, and a tick made meanwhile is
 * never written over.
 */
async function writeIfUnchanged(node: Node, properties: Record<string, unknown>): Promise<boolean> {
  const done = await getDb().update(nodes).set({ properties, updatedAt: new Date().toISOString() })
    .where(and(eq(nodes.id, node.id), eq(nodes.userId, node.userId), eq(nodes.updatedAt, node.updatedAt)))
    .returning({ id: nodes.id }).all()
  return done.length > 0
}

/** The summary belongs to no to-do, so its "sent" is kept in settings; true for the one run that gets it. */
async function claimSummary(userId: number, date: string): Promise<boolean> {
  await writeSettings(userId, {}) // makes the node when there is none
  const done = await getDb().update(nodes)
    .set({ properties: sql`json_set(${nodes.properties}, '$.remindSummarySentOn', ${date})` })
    .where(and(eq(nodes.userId, userId), eq(nodes.type, 'Settings'), sql`coalesce(json_extract(${nodes.properties}, '$.remindSummarySentOn'), '') <> ${date}`))
    .returning({ id: nodes.id }).all()
  return done.length > 0
}

/** Sends one user's due reminders, and what an earlier minute could not; returns how many came due. */
export async function dispatchFor(userId: number, at: Date = new Date(), send: Send = viaWebPush): Promise<number> {
  // Nothing can be sent, so nothing is marked as sent.
  if (send === viaWebPush && !configure()) return 0
  const all = await getNodes(userId, { types: TODO_TYPES })
  const settings = await readSettings(userId)
  const zone = zoneFor(null, settings.timeZone, settings.timeZoneOverride)
  const now = momentIn(zone, at)
  const edges = await getEdges(userId)
  const date = now.slice(0, 10)
  const payload = buildTodos({ date, nodes: all, edges })
  const byId = new Map(all.map((n) => [n.id, n]))
  const sent = new Set(all.flatMap((n) => sentOn(n.properties as Record<string, unknown>)))
  if (settings.remindSummarySentOn === date) sent.add(`summary:${date}`)
  const prefs = reminderPrefs(settings as unknown as Record<string, unknown>)
  const reminders = remindersIn({ ...payload, date, prefs })
  // An hour back, so a scheduled job that stopped for a while catches up; an
  // automatic one only near its moment, as in the app (TodosProvider).
  const due = dueReminders(reminders, now, sent, 60).filter((r) => !r.auto || r.kind === 'summary' || r.at > shift(now, -15))

  // Written down first, on the condition that nothing changed since it was
  // read: two runs that overlap send it once, not twice. One that loses to an
  // edit comes round again next minute.
  const claimed: Reminder[] = []
  const byNode = new Map<number, Reminder[]>()
  for (const r of due) {
    if (r.kind === 'summary') { if (await claimSummary(userId, date)) claimed.push(r) }
    else byNode.set(r.id, [...(byNode.get(r.id) ?? []), r])
  }
  for (const [id, rs] of byNode) {
    const node = byId.get(id)
    if (!node) continue
    const p = { ...(node.properties as Record<string, unknown>) }
    markSent(p, rs.map((r) => r.key))
    if (await writeIfUnchanged(node, p)) claimed.push(...rs)
  }

  const live = new Set(reminders.map((r) => r.key))
  const fresh: Owed[] = claimed.map((r) => ({ payload: payloadFor(r), until: at.getTime() + lastsSeconds(r) * 1000 }))
  await Promise.all((await devicesOf(userId)).map(async (device) => {
    let owed = owedOn(device)
    if (owed.length) {
      // Taken off before it is sent, for the same reason.
      const p = { ...(device.properties as Record<string, unknown>) }
      delete p.retry
      if (await writeIfUnchanged(device, p)) owed = owed.filter((o) => o.until > at.getTime() && live.has(o.payload.tag))
      else owed = []
    }
    const later: Owed[] = []
    for (const o of [...owed, ...fresh]) {
      const outcome = await deliver(userId, device, o.payload, Math.max(60, Math.round((o.until - at.getTime()) / 1000)), send)
      if (outcome === 'gone') return
      if (outcome === 'later') later.push(o)
    }
    // Added in the database, so what another run has put there stays.
    for (const o of later) {
      await getDb().update(nodes)
        .set({ properties: sql`json_set(json_insert(${nodes.properties}, '$.retry', json('[]')), '$.retry[#]', json(${JSON.stringify(o)}))`, updatedAt: new Date().toISOString() })
        .where(eq(nodes.id, device.id)).run()
    }
  }))
  return claimed.length
}

/** Everyone with a device, once. Called every minute by the scheduled job. */
export async function dispatchAll(): Promise<{ users: number; reminders: number }> {
  const withDevices = await db.selectDistinct({ id: users.id }).from(users)
    .innerJoin(nodes, and(eq(nodes.userId, users.id), eq(nodes.type, PUSH_TYPE))).all()
  let reminders = 0
  for (const u of withDevices) reminders += await dispatchFor(u.id).catch((e) => { console.error('[push] dispatch failed for a user', e); return 0 })
  return { users: withDevices.length, reminders }
}
