import { uuid } from '@/lib/uuid'
import { addDays, eventOccursOn } from '@/lib/date'
import { fromMinutes, toMinutes } from '@/lib/schedule'
import { UPCOMING_DAYS, type DayEvent, type Todo, type TodoList, type TodosPayload } from '@/lib/todos'

/**
 * Every change made on this device, kept until the server has it.
 *
 * A change goes in here first: it shows on screen at once, is stored on the
 * device, and is sent, again and again if need be. The server remembers the id
 * of each one it applied (src/lib/sync-ops.ts), so sending twice changes
 * nothing. What is on screen is always the server's lists with the changes
 * still here laid over them (applyOps), so a reload can never wipe one.
 *
 * Something made here has an id of its own (localId) until the server gives it a real one.
 */

/** What a change does to the screen. */
export type Show =
  | { k: 'todo'; id: number; set: Partial<Todo> }
  | { k: 'addTodo'; todo: Todo }
  | { k: 'dropTodo'; id: number }
  | { k: 'list'; id: number; set: Partial<TodoList> }
  | { k: 'addList'; list: TodoList }
  | { k: 'dropList'; id: number }
  /** One day of an event. */
  | { k: 'event'; id: number; date: string; set: Partial<DayEvent> }
  /** Every day an event is on: takes the place of the days it had. */
  | { k: 'putEvent'; id: number; rows: DayEvent[] }
  | { k: 'dropEvent'; id: number }

export interface Change {
  method: 'POST' | 'PATCH' | 'DELETE'
  path: string
  body?: Record<string, unknown>
  show: Show[]
  /** What it is about: changes to the same thing are sent in order. */
  on: number[]
  /** The thing's name, for telling the user about it. */
  name: string
  /** The id it has here, when this change makes something. */
  local?: number
  /** Typing: joins the change before it, and waits for a pause before it is sent. */
  typed?: boolean
  /** How to make it again from the user's words, if it turns out to be gone. */
  again?: Omit<Change, 'again'>
}

export interface Op extends Change {
  id: string
  at: number
  /** Not before this moment. */
  next: number
  /** Times it was sent: more than none, and the server may have it. */
  sent: number
  failed: number
  /** The server said no. Kept, with the user's words, until they change or delete it. */
  refused?: boolean
  /** Picked up from storage, where another tab may have left it or still be working on it. */
  adopted?: boolean
  /** When the server took it (Outbox.clock): laid over the lists until a load that began later. */
  acked?: number
}

const PAUSE_MS = 450
const JOIN_MS = 5_000
const SEND_MS = 20_000
/** Changes of another tab are left to it for this long. */
const ADOPT_MS = 30_000
const BATCH = 20
/** A page being closed may send 64 KB; the rest goes when the app is next open. */
const LAST_BYTES = 60_000

const backoff = (failed: number) => Math.min(60_000, 2_000 * 2 ** (failed - 1))
const overlap = (a: number[], b: Set<number>) => a.some((x) => b.has(x))
let lastLocal = 0
/** An id for something made here: far above any the database gives, and never the same twice, in any tab. */
export const localId = () => (lastLocal = Math.max(lastLocal + 1, Date.now() * 1000 + Math.floor(Math.random() * 1000)))
export const isLocal = (v: unknown): v is number => typeof v === 'number' && v > 1e15

/** What a change waits for: what it is about, and anything made here that it mentions. */
function waitsFor(c: Change): number[] {
  const on = new Set(c.on)
  JSON.stringify(c.body, (_, v) => { if (isLocal(v)) on.add(v); return v })
  return [...on]
}

/** The same change, about the real thing instead of the one with an id of this device. */
function rename(op: Op, from: number, to: number): Op {
  const o = JSON.parse(JSON.stringify(op), (_, v) => (v === from ? to : v)) as Op
  return { ...o, path: o.path.replace(`/${from}`, `/${to}`) }
}

/** The lists with every change laid over them, in the order they were made. */
export function applyOps(d: TodosPayload, ops: readonly Op[]): TodosPayload {
  if (!ops.length) return d
  let { todos, lists, events } = d
  for (const op of ops) for (const s of op.show) {
    switch (s.k) {
      case 'todo': todos = todos.map((t) => (t.id === s.id ? { ...t, ...s.set } : t)); break
      case 'addTodo': if (!todos.some((t) => t.id === s.todo.id)) todos = [...todos, s.todo]; break
      case 'dropTodo': todos = todos.filter((t) => t.id !== s.id); break
      case 'list': lists = lists.map((l) => (l.id === s.id ? { ...l, ...s.set } : l)); break
      case 'addList': if (!lists.some((l) => l.id === s.list.id)) lists = [...lists, s.list]; break
      case 'dropList':
        lists = lists.filter((l) => l.id !== s.id).map((l) => (l.areaId === s.id ? { ...l, areaId: null } : l))
        todos = todos.map((t) => (t.listId === s.id ? { ...t, listId: null } : t))
        break
      case 'event': events = events.map((e) => (e.id === s.id && e.date === s.date ? { ...e, ...s.set } : e)); break
      case 'putEvent': events = [...events.filter((e) => e.id !== s.id), ...s.rows].sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '99').localeCompare(b.time ?? '99')); break
      case 'dropEvent': events = events.filter((e) => e.id !== s.id); break
    }
  }
  return { ...d, todos, lists, events }
}

/** The days an event is on, as the server would list them (buildTodos in src/lib/todos.ts). `was` keeps how each day went. */
export function eventRows(e: Omit<DayEvent, 'date' | 'endTime'>, today: string, was: DayEvent[] = []): DayEvent[] {
  const row = (date: string): DayEvent => ({
    ...e, date,
    endTime: e.time ? fromMinutes(toMinutes(e.time) + e.minutes) : null,
    status: was.find((w) => w.date === date)?.status ?? null,
  })
  const days = Array.from({ length: UPCOMING_DAYS + 1 }, (_, i) => addDays(today, i))
  const rows = days.filter((day) => eventOccursOn({ date: e.firstDate, frequency: e.frequency, daysOfWeek: e.daysOfWeek, until: e.until ?? null }, day)).map(row)
  if (e.frequency === 'once' && e.firstDate && e.firstDate > days[days.length - 1]) rows.push(row(e.firstDate))
  return rows
}

export interface Store {
  keys: () => string[]
  get: (key: string) => string | null
  /** False when it could not be stored. */
  set: (key: string, value: string) => boolean
  remove: (key: string) => void
}

export interface Result { id: string; status: number; body?: Record<string, unknown> }

export interface OutboxDeps {
  store: Store
  send: (body: string, signal: AbortSignal, last: boolean) => Promise<Response>
  online: () => boolean
  /** The server said no. `kept`: the user's words are still in the lists, as something of this device. */
  refused: (op: Op, status: number, error: string | undefined, kept: boolean) => void
  /** Everything sent has landed, or the lists on screen are no longer this account's: load them again. */
  drained: () => void
  /** Keeps the lists on the device (src/lib/offline-lists.ts). */
  save?: (d: TodosPayload) => void
}

export interface Snapshot {
  /** Laid over the lists: waiting, refused, and landed since the last load. */
  ops: readonly Op[]
  /** The lists as the server last gave them. Kept with the changes, so both move in one step. */
  data: TodosPayload | null
  /** Not stored on the device: closing the page would lose them. */
  loose: boolean
  /** Signed out, or signed in as someone else: nothing is sent, everything is kept. */
  signedOut: boolean
}

/** Before anything is loaded, and on the server. */
export const NOTHING: Snapshot = { data: null, ops: [], loose: false, signedOut: false }

const PREFIX = 'acture-outbox-v1:'

export class Outbox {
  private snap: Snapshot = NOTHING
  private user: number | null = null
  /** Counts loads and landings, to know which came first. */
  private clock = 0
  private sending: { ctl: AbortController; ids: Set<string>; since: number } | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private listeners = new Set<() => void>()
  private answers = new Map<string, (body: Record<string, unknown>) => void>()
  /** What each id made here became. */
  private real = new Map<number, number>()
  private made = new Map<number, number>()

  constructor(private d: OutboxDeps) {}

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  snapshot = () => this.snap
  /** The id something has now, given one it had. */
  idOf = (id: number) => this.real.get(id) ?? id
  /** The id it had first, for a React key: a row being typed in must not be drawn anew when its real id arrives. */
  keyOf = (id: number) => this.made.get(id) ?? id

  private put(ops: readonly Op[], more: Partial<Snapshot> = {}) {
    this.snap = { ...this.snap, ...more, ops }
    for (const fn of this.listeners) fn()
  }
  private key = (id: string) => `${PREFIX}${this.user}:${id}`
  private keep(op: Op): Op {
    // Without an account yet there is no telling whose it is: stored by `open`.
    if (this.user !== null) this.snap = { ...this.snap, loose: !this.d.store.set(this.key(op.id), JSON.stringify(op)) || this.snap.loose }
    return op
  }
  private forget(op: Op) { this.d.store.remove(this.key(op.id)) }

  /** Whose lists these are: the queue is that account's alone. */
  open(user: number) {
    if (this.user === user) return
    const mine = this.user === null ? this.snap.ops : []
    this.user = user
    this.put(mine.map((o) => this.keep(o)), { data: null, signedOut: false })
    this.adopt(0)
    void this.flush()
  }

  /** Changes stored on this device that this page does not have: from before a reload, or a tab since closed. */
  private adopt(olderThan: number) {
    const known = new Set(this.snap.ops.map((o) => o.id))
    const found: Op[] = []
    for (const key of this.d.store.keys()) {
      if (!key.startsWith(`${PREFIX}${this.user}:`) || known.has(key.slice(key.lastIndexOf(':') + 1))) continue
      try {
        const op = JSON.parse(this.d.store.get(key) ?? '') as Op
        // It may have been on its way when that page went: never assume the server has not seen it.
        if (op.at <= Date.now() - olderThan) found.push({ ...op, sent: 1, next: 0, adopted: true })
      } catch { this.d.store.remove(key) }
    }
    if (found.length) this.put([...found, ...this.snap.ops].sort((a, b) => a.at - b.at))
  }

  add(c: Change, answer?: (body: Record<string, unknown>) => void): Op {
    const now = Date.now()
    const on = new Set(c.on)
    // Something done to a thing the server refused: it is wanted, so making it is tried again first.
    const ops = this.snap.ops.map((o) => (o.refused && o.local !== undefined && on.has(o.local) ? this.keep({ ...o, refused: undefined, next: 0 }) : o))
    const last = c.typed ? ops.findLast((o) => !o.acked && overlap(o.on, on)) : undefined
    if (last?.typed && last.path === c.path && this.untouched(last) && now - last.at < JOIN_MS) {
      const [a, b] = [last.show[0], c.show[0]]
      const show = a.k === b.k && 'set' in a && 'set' in b ? [{ ...a, set: { ...a.set, ...b.set } } as Show] : [...last.show, ...c.show]
      // A new id: another tab may already have picked up the old one, as it was.
      const joined: Op = { ...last, ...c, on: [...new Set([...last.on, ...waitsFor(c)])], id: uuid(), body: { ...last.body, ...c.body }, show, again: c.again ?? last.again, next: now + PAUSE_MS }
      this.forget(last)
      this.put(ops.map((o) => (o === last ? this.keep(joined) : o)))
      this.later()
      return joined
    }
    // Later than every one before it, whatever the clock says.
    const op: Op = { ...c, on: waitsFor(c), id: uuid(), at: Math.max(now, (ops[ops.length - 1]?.at ?? 0) + 1), next: c.typed ? now + PAUSE_MS : 0, sent: 0, failed: 0 }
    if (answer) this.answers.set(op.id, answer)
    this.put([...ops, this.keep(op)])
    if (c.typed) this.later()
    else void this.flush()
    return op
  }

  /** True while the server cannot have seen it. */
  private untouched = (op: Op) => !op.acked && op.sent === 0

  /** The change that makes this thing, while it can still be rewritten here. */
  making(id: number): Op | undefined {
    return this.snap.ops.find((o) => o.local === id && (o.refused || this.untouched(o)))
  }

  /** Puts another change in the place of one the server has not taken. */
  replace(op: Op, c: Change) {
    const next: Op = { ...op, ...c, on: waitsFor(c), id: uuid(), refused: undefined, next: Date.now() + PAUSE_MS, sent: 0, failed: 0 }
    this.forget(op)
    this.put(this.snap.ops.map((o) => (o === op ? this.keep(next) : o)))
    this.later()
  }

  /** Takes a change back before it was sent, with whatever was done to what it made. False: too late, it has to be undone instead. */
  cancel(id: string): boolean {
    const op = this.snap.ops.find((o) => o.id === id)
    if (!op || !(op.refused || this.untouched(op))) return false
    const gone = this.snap.ops.filter((o) => o === op || (op.local !== undefined && o.on.includes(op.local)))
    gone.forEach((o) => this.forget(o))
    this.put(this.snap.ops.filter((o) => !gone.includes(o)))
    return true
  }

  /** What may be sent now: in order, and nothing past a change to the same thing that has to wait. `next`: when to look again. */
  private due(last = false): { batch: Op[]; next: number } {
    const held = new Set<number>()
    const batch: Op[] = []
    let next = Infinity
    for (const o of this.snap.ops) {
      if (o.acked) continue
      const blocked = o.refused || overlap(o.on, held)
      const early = !last && o.next > Date.now()
      if (!blocked && !early && batch.length < BATCH) { batch.push(o); continue }
      if (!blocked) next = Math.min(next, o.next)
      o.on.forEach((x) => held.add(x))
    }
    return { batch, next }
  }

  private later() {
    clearTimeout(this.timer)
    const { batch, next } = this.due()
    const at = batch.length ? 0 : next
    if (at < Infinity) this.timer = setTimeout(() => void this.flush(), Math.max(50, at - Date.now()))
  }

  /** Sends what is due. `last`: the page is going away, so everything goes now, in a request that outlives it. */
  async flush(last = false): Promise<void> {
    if (this.user === null || this.snap.signedOut || !this.d.online() || (this.sending && !last)) return
    // Another tab took it back, changed it or landed it: then it is not ours to send.
    const ops = this.snap.ops.filter((o) => o.acked || !o.adopted || this.d.store.get(this.key(o.id)) !== null)
    if (ops.length < this.snap.ops.length) { this.put(ops); this.d.drained() }
    let { batch } = this.due(last)
    const pack = (ops: Op[]) => JSON.stringify({ user: this.user, ops: ops.map(({ id, method, path, body, on, local }) => ({ id, method, path, body, on, local })) })
    if (last) while (batch.length && new Blob([pack(batch)]).size > LAST_BYTES) batch = batch.slice(0, -1)
    if (!batch.length) { this.later(); return }

    const mine = { ctl: new AbortController(), ids: new Set(batch.map((o) => o.id)), since: Date.now() }
    if (!last) this.sending = mine
    const ids = mine.ids
    this.snap = { ...this.snap, ops: this.snap.ops.map((o) => (ids.has(o.id) ? { ...o, sent: o.sent + 1 } : o)) }
    const timer = setTimeout(() => mine.ctl.abort(), SEND_MS)
    try {
      const res = await this.d.send(pack(batch), mine.ctl.signal, last)
      // 409: signed in as someone else now. Their lists are loaded, and these wait for their owner.
      if (res.status === 401 || res.status === 409) { this.session(false); if (res.status === 409) this.d.drained(); return }
      if (!res.ok) throw new Error(String(res.status))
      const { results } = (await res.json()) as { results: Result[] }
      this.settle(results)
    } catch {
      this.miss(ids, mine.ctl.signal.reason === 'wake')
    } finally {
      clearTimeout(timer)
      if (this.sending === mine) this.sending = null
      if (!this.snap.signedOut) void this.flush()
    }
  }

  private miss(ids: Set<string>, now = false) {
    this.put(this.snap.ops.map((o) => (ids.has(o.id) && !o.acked ? { ...o, failed: o.failed + 1, next: now ? 0 : Date.now() + backoff(o.failed + 1) } : o)))
  }

  /** The server's answers, one for each change sent. */
  settle(results: Result[]) {
    if (!results.length) return
    const missed = new Set<string>()
    for (const r of results) {
      const op = this.snap.ops.find((o) => o.id === r.id && !o.acked)
      if (!op) continue
      const { status, body = {} } = r
      // Already gone, or already moved on (another tab, another device): what was wanted is true.
      if (status < 300 || status === 409 || (status === 404 && op.method === 'DELETE')) this.landed(op, body)
      else if (status >= 500 || status === 408 || status === 424 || status === 429) missed.add(op.id)
      else this.refuse(op, status, body.error as string | undefined)
    }
    if (missed.size) this.miss(missed)
    if (!this.snap.ops.some((o) => !o.acked && !o.refused)) this.d.drained()
  }

  private landed(op: Op, body: Record<string, unknown>) {
    this.forget(op)
    const id = typeof body.id === 'number' ? body.id : undefined
    const acked = ++this.clock
    let ops = this.snap.ops.map((o) => (o.id === op.id ? { ...o, acked } : o))
    if (op.local !== undefined && id !== undefined) {
      const from = op.local
      this.real.set(from, id)
      this.made.set(id, from)
      ops = ops.map((o) => {
        if (!o.on.includes(from)) return o
        const next = rename(o, from, id)
        return o.acked ? next : this.keep(next)
      })
    }
    this.put(ops)
    this.remember()
    this.answers.get(op.id)?.(body)
    this.answers.delete(op.id)
  }

  private refuse(op: Op, status: number, error?: string) {
    const again = status === 404 && op.again
    const kept: Op | null = op.local !== undefined ? { ...op, refused: true }
      : again ? { ...op, ...again, again: undefined, id: uuid(), refused: true }
      : null
    this.forget(op)
    if (kept) this.keep(kept)
    this.put(this.snap.ops.flatMap((o) => (o.id !== op.id ? [o] : kept ? [kept] : [])))
    this.d.refused(op, status, error, !!kept)
  }

  /** The app is back: try everything again now, and do not wait for a request the old connection took with it. */
  wake() {
    if (this.user === null) return
    this.adopt(ADOPT_MS)
    const now = Date.now()
    this.put(this.snap.ops.map((o) => (o.failed && !o.acked ? { ...o, next: 0 } : o)), { signedOut: false })
    if (this.sending && this.sending.since < now - 2_000) this.sending.ctl.abort('wake')
    else void this.flush()
  }

  /** Changes that make something and may have landed without us hearing: a load asks about them. */
  unsure = () => this.snap.ops.filter((o) => o.local !== undefined && o.sent > 0 && !o.acked && !o.refused).map((o) => o.id)

  loadBegins = () => ++this.clock

  /** A load that began at `since` arrived: what had landed by then is in it. */
  loaded(since: number, d: TodosPayload) {
    if (d.user !== undefined) this.open(d.user)
    this.settle(d.landed ?? [])
    this.put(this.snap.ops.flatMap((o) => (!o.acked || o.acked > since ? [o] : trimmed(o, d))), { data: d })
    this.remember()
  }

  /** The lists as the server has them, for opening without it. Waiting changes are stored on their own. */
  private remember() {
    const { data, ops } = this.snap
    if (data) this.d.save?.(applyOps(data, ops.filter((o) => o.acked)))
  }

  /** Lists saved by an earlier visit, shown until the server answers; never over ones that have. */
  restore(saved: TodosPayload, today: string) {
    if (!this.snap.data) this.loaded(0, { ...saved, date: today, landed: [] })
  }

  /** What the last request said about the session. */
  session = (signedIn: boolean) => {
    if (signedIn !== this.snap.signedOut) return
    this.put(this.snap.ops, { signedOut: !signedIn })
    if (signedIn) void this.flush()
  }
}

/** The server trims titles; the space just typed stays on screen, or the next word would join the last. Only the title: anything else is the server's now. */
function trimmed(op: Op, d: TodosPayload): Op[] {
  const s = op.show[0]
  if (!s || (s.k !== 'todo' && s.k !== 'list') || typeof s.set.title !== 'string') return []
  const now = (s.k === 'todo' ? d.todos : d.lists).find((x) => x.id === s.id)?.title
  return now !== s.set.title && now === s.set.title.trim() ? [{ ...op, show: [{ ...s, set: { title: s.set.title } } as Show] }] : []
}
