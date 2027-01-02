'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { EventStatus } from '@/lib/event-status'
import type { DayEvent, Todo, TodoList, TodosPayload } from '@/lib/todos'
import { useUndo } from '@/components/undo/UndoProvider'
import { toastAsk, toastDismiss, toastNote, toastReminder, toastUndo, type Tone } from '@/lib/toast'
import { lengthChoices, lengthText } from '@/lib/how-long'
import { useDataChanged } from '@/lib/dataSignal'
import { outbox, startOutbox, useOutbox } from '@/lib/outbox-client'
import { readLists } from '@/lib/offline-lists'
import { counts } from '@/lib/todo-views'
import { applyOps, eventRows, localId, type Change, type Op } from '@/lib/outbox'
import { useLiveSync } from '@/lib/useLiveSync'
import { todayStr } from '@/lib/date'
import { clockZone, instantNow, wallNow } from '@/lib/wallclock'
import { dayFacts } from '@/lib/tuck/mood'
import { relDate, skipPreview } from '@/lib/todo-views'
import { safeGet, safeSet } from '@/lib/storage'
import { keepDraft, lostDrafts } from '@/lib/drafts'
import { useOnline } from '@/lib/tuck/useOnline'
import { parseEntry } from '@/lib/quick-entry'
import { SAY, TICKED } from '@/lib/tuck/events'
import { dueReminders, remindersIn, shift, SNOOZES, snoozeUntil, type Reminder, type ReminderPrefs } from '@/lib/reminders'
import { momentNow, pushIsOn, systemNotification } from '@/lib/push'

/** The to-do being typed, before it has a row of its own. */
export const DRAFT_ID = -999

type ListKind = 'project' | 'area'

interface TodosContextValue {
  ready: boolean
  date: string
  todos: Todo[]
  lists: TodoList[]
  events: DayEvent[]
  /** Changes a to-do: on screen at once, written a moment later. */
  patch: (id: number, changes: Partial<Todo>) => void
  toggle: (todo: Todo) => void
  /** Skips this time round of a repeating to-do; the series carries on. Undoable. */
  skip: (todo: Todo) => void
  /** Settles one day of an event: attended, cancelled or not gone to. Leaves the day's list; undoable. */
  resolveEvent: (event: DayEvent, status: EventStatus | null) => void
  /** Deletes to-dos, together: one toast, one Undo. */
  remove: (todos: Todo[]) => void
  /** Changes made for the user (a swipe, "Lighten today"), said in a toast with one Undo for all of them. */
  move: (moves: { todo: Todo; set: Partial<Todo> }[], title: string, detail: string) => void
  /** Opens a blank to-do with these fields already set. */
  startDraft: (defaults: Partial<Todo>) => void
  /** Saves the draft if it was given a title, and drops it if not. */
  endDraft: () => void
  patchList: (id: number, changes: Partial<TodoList>) => void
  createList: (kind: ListKind, areaId: number | null) => Promise<number | null>
  removeList: (list: TodoList) => void
  /** Finishes a project or area. With to-dos still open in it, asks first what becomes of them; `then` runs once it is done. */
  completeList: (list: TodoList, then?: () => void) => void
  /** Saves an event from its editor, in the words of the events route. */
  saveEvent: (event: DayEvent, body: EventBody) => void
  /** Deletes an event, every time it comes round. */
  removeEvent: (event: DayEvent) => void
  /** Turns a project into an area or an area into a project (src/lib/list-convert.ts), with Undo. */
  convertList: (list: TodoList, to: ListKind) => void
  /** The to-do being dragged, so a row or the sidebar can take it — the first, when several are. */
  dragId: () => number | null
  /** Everything being dragged: a multi-selection moves together. */
  dragIds: () => number[]
  setDragId: (id: number | null) => void
  setDragIds: (ids: number[]) => void
  /** The + itself is being dragged (Magic Plus): wherever it lands, a new to-do starts there. */
  plusDragging: () => boolean
  setPlusDragging: (on: boolean) => void
  /** Asks the next list that opens to open this to-do — how Quick Find takes you to one. */
  requestOpen: (id: number) => void
  takeOpenRequest: () => number | null
  reload: () => void
  /**
   * Whether the lists could not be read because the server is not answering.
   * (A to-do ticked is announced as a window event: see src/lib/tuck/events.ts.)
   */
  down: boolean
  /** What only this device has, by id: still to be sent, or refused by the server. */
  unsent: Map<number, 'waiting' | 'refused'>
  /** How many finished things are in the Logbook's archive (loaded on demand, not in `todos`). */
  archived: number
}

const TodosContext = createContext<TodosContextValue | null>(null)

export function useTodos(): TodosContextValue {
  const ctx = useContext(TodosContext)
  if (!ctx) throw new Error('useTodos must be used inside TodosProvider')
  return ctx
}

/** What the event editor sends (src/app/api/events/[id]/route.ts). */
export interface EventBody {
  name: string
  date: string
  time: string | null
  duration: number
  location: string
  frequency: string
  daysOfWeek: number[]
  until: string | null
  listId?: number | null
  reminder?: string | null
  remindBefore?: number | null
}

const nameOf = (t: { title: string }) => t.title.trim() || 'New to-do'
const listName = (l: TodoList) => l.title || (l.kind === 'area' ? 'Untitled area' : 'Untitled project')
const count = (n: number) => (n === 1 ? '1 to-do' : `${n} to-dos`)

/** The change that makes this to-do. What the route reads for a new one is in MADE_WITH. */
const makeTodo = (t: Todo): Change => ({
  method: 'POST', path: '/api/todos', on: [t.id], local: t.id, name: nameOf(t), typed: true,
  body: {
    title: nameOf(t), notes: t.notes, when: t.when, evening: t.evening, someday: t.someday, deadline: t.deadline,
    tags: t.tags, checklist: t.checklist, listId: t.listId, headingId: t.headingId, order: t.order, repeats: t.repeats,
    repeatDays: t.repeatDays ?? undefined, reminder: t.reminder, time: t.time, minutes: t.minutes, priority: t.priority,
  },
  show: [{ k: 'addTodo', todo: t }],
})
const MADE_WITH = new Set<string>(['title', 'notes', 'when', 'evening', 'someday', 'deadline', 'tags', 'checklist', 'listId', 'headingId', 'order', 'repeats', 'reminder', 'time', 'timePlanned', 'minutes', 'priority'] satisfies (keyof Todo)[])

const editTodo = (id: number, name: string, set: Partial<Todo>, extra?: Record<string, unknown>): Change => ({
  method: 'PATCH', path: `/api/todos/${id}`, on: [id], name, body: { ...set, ...extra }, show: [{ k: 'todo', id, set }],
})
/** Ticked or unticked. When, and in which zone, goes along: it may be sent much later, and when it was done is learned from (src/lib/availability.ts). */
const tick = (id: number, name: string, done: boolean, set: Partial<Todo> = {}): Change => {
  const at = instantNow().toISOString()
  return { ...editTodo(id, name, { ...set, done, doneAt: done ? at : null }), body: { ...set, done, at, tz: clockZone() } }
}
const editList = (l: TodoList, set: Partial<TodoList>): Change => ({
  method: 'PATCH', path: `/api/todos/${l.id}`, on: [l.id], name: listName(l), body: set as Record<string, unknown>,
  show: [{ k: 'list', id: l.id, set: 'done' in set ? { ...set, doneAt: set.done ? instantNow().toISOString() : null } : set }],
})
const deleteNode = (id: number, name: string, show: Change['show']): Change => ({ method: 'DELETE', path: `/api/nodes/${id}`, on: [id], name, show })
/** Puts back what `deleted` took, whole: the server still has it (src/lib/sync-ops.ts). */
const restoreNode = (deleted: Op, id: number, show: Change['show']): Change => ({
  method: 'POST', path: '/api/nodes/restore', on: [id], name: deleted.name, body: { of: deleted.id, previousId: id }, show,
})

const eventOf = (id: number, b: EventBody): Omit<DayEvent, 'date' | 'endTime'> => ({
  id, title: b.name, firstDate: b.date, time: b.time, minutes: b.duration, location: b.location.trim() || null, frequency: b.frequency, until: b.until,
  daysOfWeek: b.frequency === 'weekdays' ? [1, 2, 3, 4, 5] : b.frequency !== 'weekly' ? null : b.daysOfWeek.length ? b.daysOfWeek : [new Date(b.date + 'T00:00:00').getDay()],
  reminder: b.reminder ?? null, remindBefore: b.remindBefore ?? null, listId: b.listId ?? null,
})
/** The change that makes this event. */
const makeEvent = (id: number, today: string, body: EventBody): Change => ({
  method: 'POST', path: '/api/events', on: [id], local: id, name: body.name, body: { ...body },
  show: [{ k: 'putEvent', id, rows: eventRows(eventOf(id, body), today) }],
})

/** The way back for changes just made, newest first: taken out if they never left this device, undone after them if they did. Works once. */
function wayBack(made: { op: Op; back: () => Change[] }[]): () => void {
  let undone = false
  return () => {
    if (undone) return
    undone = true
    for (const { op, back } of [...made].reverse()) if (!outbox.cancel(op.id)) for (const c of back()) outbox.add(c)
  }
}

const blank = (defaults: Partial<Todo>): Todo => ({
  id: DRAFT_ID, type: 'Task', title: '', notes: '', when: null, evening: false, someday: false,
  deadline: null, time: null, timePlanned: false, minutes: null, tags: [], checklist: [], listId: null, headingId: null, done: false, doneAt: null,
  order: 0, repeats: null, repeatDays: null, reminder: null, priority: null, ...defaults,
})

/**
 * The lists, held once for the sidebar and whichever list is open.
 *
 * Every change goes into the outbox (src/lib/outbox.ts): on screen at once,
 * stored on the device, sent until the server has it. What is shown is the
 * server's lists with the changes still in there laid over them, so nothing
 * read from the server can put back what the user just changed.
 */
/** The day "how long did it take?" was last asked on this device: once a day at most. */
const ASKED_KEY = 'acture-how-long-asked'

export function TodosProvider({ children }: { children: React.ReactNode }) {
  const { data: served, ops, signedOut } = useOutbox()
  const data = useMemo(() => served && applyOps(served, ops), [served, ops])
  useEffect(startOutbox, [])
  useEffect(() => { void readLists().then((saved) => { if (saved) outbox.restore(saved, todayStr()) }) }, [])
  // The number on the installed app's icon: what the sidebar counts for Today.
  useEffect(() => {
    if (data) void navigator.setAppBadge?.(counts(data.todos, data.lists, todayStr()).today)?.catch(() => {})
  }, [data])
  const online = useOnline()
  const unsent = useMemo(() => {
    const m = new Map<number, 'waiting' | 'refused'>()
    // A change on its way is not worth a mark; one that has to wait is.
    for (const o of ops) if (!o.acked && (o.refused || o.failed || !online || signedOut)) m.set(o.on[0], o.refused ? 'refused' : 'waiting')
    return m
  }, [ops, online, signedOut])
  const [draft, setDraft] = useState<Todo | null>(null)
  const { record } = useUndo()
  const [down, setDown] = useState(false)
  /** The island after a skip or a tick: what happened, and the way back. */
  const setNote = useCallback((n: { title: string; detail: string; undo: (() => void) | null; tone?: Tone } | null) => {
    if (!n) { toastDismiss('acture-todo'); return }
    if (n.undo) toastUndo(n.title, n.detail, n.undo, 'acture-todo', n.tone)
    else toastNote(n.title, n.detail, 'acture-todo', n.tone ?? 'info')
  }, [])

  const draggingRef = useRef<number[]>([])
  const dragId = useCallback(() => draggingRef.current[0] ?? null, [])
  const dragIds = useCallback(() => draggingRef.current, [])
  const setDragId = useCallback((id: number | null) => { draggingRef.current = id === null ? [] : [id] }, [])
  const setDragIds = useCallback((ids: number[]) => { draggingRef.current = ids }, [])
  const plusRef = useRef(false)
  const plusDragging = useCallback(() => plusRef.current, [])
  const setPlusDragging = useCallback((on: boolean) => { plusRef.current = on }, [])
  const openRef = useRef<number | null>(null)
  const requestOpen = useCallback((id: number) => { openRef.current = id }, [])
  const takeOpenRequest = useCallback(() => { const id = openRef.current; openRef.current = null; return id }, [])

  /*
   * Reminders, while Acture is open: whatever src/lib/reminders.ts says is
   * due slides in as a card in the corner — Done, Snooze, or put away — and,
   * where push is not set up on this device, as a system notification too
   * (with push on, the server sends that one; see src/lib/push.ts). Each is
   * remembered on this device once shown, so a reload does not repeat it.
   * One missed while the app was closed still shows when it next opens, for
   * the rest of that day.
   */
  /** Rings one reminder in the island; set once the actions it offers exist, below. */
  const remindRef = useRef<(r: Reminder) => void>(() => {})
  const todosRef = useRef<Todo[]>([])
  useEffect(() => { todosRef.current = data?.todos ?? [] }, [data])
  const eventsRef = useRef<DayEvent[]>([])
  useEffect(() => { eventsRef.current = data?.events ?? [] }, [data])
  const prefsRef = useRef<ReminderPrefs | undefined>(undefined)
  useEffect(() => { prefsRef.current = data?.reminderPrefs }, [data])
  const listsRef = useRef<TodoList[]>([])
  useEffect(() => { listsRef.current = data?.lists ?? [] }, [data])
  const draftRef = useRef<Todo | null>(null)
  useEffect(() => { draftRef.current = draft }, [draft])
  useEffect(() => {
    /** Reminders rung in the island this session, by key: each stays up until put away, so it is taken down once it stops being true. */
    const rung = new Map<string, string>()
    const check = () => {
      const now = momentNow()
      const all = remindersIn({ todos: todosRef.current, events: eventsRef.current, lists: listsRef.current, date: now.slice(0, 10), prefs: prefsRef.current })
      // Yesterday's reminder (the app left open overnight), or one whose to-do was ticked, moved or deleted: gone.
      const live = new Set(all.map((r) => r.key))
      for (const [key, at] of rung) {
        if (at.slice(0, 10) < now.slice(0, 10) || !live.has(key)) { toastDismiss(`reminder-${key}`); rung.delete(key) }
      }
      const shown = (r: Reminder) => !!safeGet('local', `acture-reminded:${r.key}`)
      // Anything set by hand from earlier today counts: a missed reminder still says so.
      // An automatic one only near its moment, or opening the app at night would ring the whole day at once.
      const due = dueReminders(all, now, new Set(all.filter(shown).map((r) => r.key)), 24 * 60)
        .filter((r) => r.at.slice(0, 10) === now.slice(0, 10) && (!r.auto || r.kind === 'summary' || r.at > shift(now, -15)))
      for (const r of due) {
        safeSet('local', `acture-reminded:${r.key}`, '1')
        rung.set(r.key, r.at)
        remindRef.current(r)
        if (!pushIsOn()) systemNotification(r)
      }
    }
    check()
    const id = setInterval(check, 20_000)
    return () => clearInterval(id)
  }, [])
  const loadRef = useRef<() => void>(() => {})

  /** Puts the server's lists on screen and answers with their version. Throws when it could not, so it is asked for again (src/lib/live-sync.ts). */
  const load = useCallback(async (signal: AbortSignal) => {
    const since = outbox.loadBegins()
    // `ask`: did these land? Their answer was lost, and they must not show twice.
    const query = new URLSearchParams({ tz: clockZone() ?? '', ask: outbox.unsure().join() })
    let res: Response
    try {
      res = await fetch(`/api/todos?${query}`, { cache: 'no-store', signal })
    } catch (e) {
      // No answer at all is a server that is down, unless this device is simply offline (which has its own say, see TuckStatus).
      if (navigator.onLine) setDown(true)
      throw e
    }
    setDown(res.status >= 500)
    if (!res.ok) throw new Error(String(res.status))
    const d = (await res.json()) as TodosPayload
    signal.throwIfAborted()
    outbox.loaded(since, d)
    return d.v ?? ''
  }, [])
  // Whatever changed on another device, a moment later; and when asked.
  const reload = useLiveSync(load, outbox.session)
  useEffect(() => { loadRef.current = reload }, [reload])
  // The assistant, a plan, an approval elsewhere: whatever changed, redraw.
  useDataChanged(reload)

  // Today rolls over at midnight without anyone touching the page.
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === 'visible' && data && todayStr() !== data.date) loadRef.current()
    }, 60_000)
    return () => clearInterval(id)
  }, [data])

  const patch = useCallback((id: number, changes: Partial<Todo>) => {
    // The same rule the server applies: a day and "someday" clear each other.
    const full: Partial<Todo> = { ...changes }
    const cur = id === DRAFT_ID ? draftRef.current : todosRef.current.find((t) => t.id === id)
    if (changes.someday) { full.when = null; full.evening = false; full.time = null }
    // A time set by hand is a time agreed to; with no day yet, it is today's.
    if (typeof changes.time === 'string') {
      full.timePlanned = false
      // As the server has it: a time newly given to an overdue to-do is today's.
      if (!changes.when && cur?.when && cur.when < todayStr()) full.timeOn = todayStr()
      if (!changes.when && !cur?.when) { full.when = todayStr(); full.someday = false }
    }
    else if (changes.when) full.someday = false
    // "No time" takes today's slot; a new time or length makes its old end wrong.
    if (changes.time === null) full.timeOn = undefined
    if ('time' in changes || 'minutes' in changes) full.timeEnd = undefined
    // Today's slot on an overdue or undated to-do (timeOn) does not survive a move, as on the server.
    if (cur?.timeOn && typeof changes.time !== 'string' && (full.when !== undefined || changes.someday)) {
      full.timeOn = undefined
      if (changes.someday || full.when !== todayStr()) { full.time = null; full.timePlanned = false }
    }
    // A heading is part of one project: moving out of the project drops it.
    if ('listId' in changes && !('headingId' in changes)) full.headingId = null

    if (id === DRAFT_ID) { setDraft((d) => (d ? { ...d, ...full } : d)); return }
    const t = todosRef.current.find((x) => x.id === id)
    if (!t) return
    // Not sent yet, or refused: the to-do is simply made as it now is.
    const making = outbox.making(id)
    const first = making?.show[0]
    const next = { ...(first?.k === 'addTodo' ? first.todo : t), ...full }
    if (making && Object.keys(full).every((k) => MADE_WITH.has(k))) { outbox.replace(making, makeTodo('repeats' in full ? { ...next, repeatDays: null } : next)); return }
    // Words outlive the to-do they were typed into: deleted elsewhere meanwhile, it is offered again as a new one.
    const again = 'title' in full || 'notes' in full || 'checklist' in full ? makeTodo({ ...next, id: localId() }) : undefined
    outbox.add({ ...editTodo(id, nameOf(next), full), typed: true, again })
  }, [])


  /** "How long did that take?", just after it was ticked. An answer is kept; once answers agree, the next round plans with them. */
  const askLength = useCallback((todo: Todo, undo: () => void) => {
    safeSet('local', ASKED_KEY, todayStr())
    const name = todo.title.trim() || 'New to-do'
    const id = outbox.idOf(todo.id)
    const answer = (minutes: number) => outbox.add({ method: 'POST', path: `/api/todos/${id}/length`, body: { minutes }, show: [], on: [id], name }, ({ learned }) => {
      if (typeof learned === 'number') toastNote('Got it', `“${name}” gets ${lengthText(learned)} from now on.`, 'acture-how-long', 'success')
    })
    toastAsk(
      'acture-how-long',
      'How long did it take?',
      `“${name}”${todo.minutes ? `, planned for ${lengthText(todo.minutes)}` : ''}. So I can plan the next one right.`,
      lengthChoices(todo.minutes).map((m) => ({ label: lengthText(m), run: () => { answer(m) } })),
      { label: 'Undo', run: undo },
    )
  }, [])

  const toggle = useCallback((todo: Todo) => {
    if (todo.id === DRAFT_ID) return
    const done = !todo.done
    const name = nameOf(todo)
    // A repeating to-do whose real length is still to learn is asked about instead (src/lib/how-long.ts): on its own day,
    // when memory is fresh, and once a day at most, so the asking stays rare.
    const ask = done && !!todo.askLength && !todo.prayerKey && todo.when === todayStr() && safeGet('local', ASKED_KEY) !== todayStr()
    const made: { op: Op; back: () => Change[] }[] = []
    // Unticking also takes back the next round that ticking made (src/lib/tasks.ts).
    const undo = wayBack(made)
    // Otherwise Tuck has a word for a to-do ticked off, and needs the lists as they were before it. The word carries the way back.
    if (done && !todo.prayerKey && !ask) window.dispatchEvent(new CustomEvent(TICKED, { detail: { id: todo.id, undo } }))
    made.push({ op: outbox.add(tick(todo.id, name, done)), back: () => [tick(outbox.idOf(todo.id), name, !done)] })
    record(`${done ? 'Completed' : 'Unticked'} “${name}”`, undo)
    if (ask) askLength(todo, undo)
  }, [record, askLength])

  const resolveEvent = useCallback((event: DayEvent, status: EventStatus | null) => {
    const name = event.title.trim() || 'Event'
    const mark = (id: number, s: EventStatus | null): Change => ({
      method: 'POST', path: `/api/events/${id}/resolve`, body: { date: event.date, status: s }, on: [id], name,
      show: [{ k: 'event', id, date: event.date, set: { status: s } }],
    })
    // Everything for today settled by this one? Tuck has a word; worked out from the lists as they are now.
    if (status && event.date === (data?.date ?? todayStr()) && data) {
      const events = data.events.map((e) => (e.id === event.id && e.date === event.date ? { ...e, status } : e))
      const f = dayFacts({ now: wallNow(), todos: todosRef.current, lists: data.lists, events })
      if (f.open.length === 0 && f.openEvents === 0) window.dispatchEvent(new CustomEvent(SAY, { detail: { state: 'all-done', line: 'All clear. The garden is tidy.' } }))
    }
    const op = outbox.add(mark(event.id, status))
    // Putting it back needs no toast of its own.
    if (!status) return
    const undo = wayBack([{ op, back: () => [mark(outbox.idOf(event.id), null)] }])
    const word = status === 'attended' ? 'Marked as attended' : status === 'cancelled' ? 'Marked as cancelled' : 'Marked as not attended'
    record(`${word}: “${name}”`, undo)
    setNote({ title: word, detail: `“${name}”`, undo, tone: status === 'attended' ? 'success' : 'info' })
  }, [data, record, setNote])

  const skip = useCallback((todo: Todo) => {
    const today = data?.date ?? todayStr()
    const plan = skipPreview(todo, today)
    const name = todo.title.trim() || 'New to-do'
    if (!plan.ok) {
      if (plan.reason === 'last') setNote({ title: 'Nothing to skip to', detail: `“${name}” is on its last time round.`, undo: null, tone: 'warning' })
      return
    }
    const { from, to } = plan
    const send = (id: number, body: Record<string, unknown>, set: Partial<Todo>): Change =>
      ({ method: 'POST', path: `/api/todos/${id}/skip`, body, on: [id], name, show: [{ k: 'todo', id, set }] })
    // `date` is the day it was skipped on, so a second click or a second device cannot skip twice.
    const op = outbox.add(send(todo.id, { date: from, tz: clockZone() }, { when: to, time: null, timePlanned: false }))
    const undo = wayBack([{ op, back: () => [send(outbox.idOf(todo.id), { undo: true, date: from }, { when: from, time: todo.time, timePlanned: todo.timePlanned })] }])
    record(`Skipped “${name}”`, undo)
    setNote({ title: 'Skipped', detail: `“${name}”. Next: ${relDate(to, today)}.`, undo, tone: 'info' })
  }, [data?.date, record, setNote])

  const remove = useCallback((todos: Todo[]) => {
    if (todos.some((t) => t.id === DRAFT_ID)) { setDraft(null); return }
    const going = todos.filter((t) => !t.prayerKey)
    if (!going.length) return
    const made: { op: Op; back: () => Change[] }[] = []
    /** Never reached the server: gone from this device, and Undo makes them again. */
    const unmade: Todo[] = []
    for (const t of going) {
      const making = outbox.making(t.id)
      if (making && outbox.cancel(making.id)) { unmade.push(t); continue }
      const op = outbox.add(deleteNode(t.id, nameOf(t), [{ k: 'dropTodo', id: t.id }]))
      made.push({ op, back: () => { const id = outbox.idOf(t.id); return [restoreNode(op, id, [{ k: 'addTodo', todo: { ...t, id } }])] } })
    }
    const back = wayBack(made)
    const undo = () => { back(); for (const t of unmade.splice(0)) outbox.add(makeTodo(t)) }
    const title = going.length === 1 ? 'Deleted' : `Deleted ${count(going.length)}`
    const detail = `“${nameOf(going[0])}”${going.length > 1 ? ` and ${going.length - 1} more` : ''}`
    record(`${title}: ${detail}`, undo)
    toastUndo(title, detail, undo, 'acture-delete', 'warning', 'looking')
  }, [record])

  const move = useCallback((moves: { todo: Todo; set: Partial<Todo> }[], title: string, detail: string) => {
    const undo = wayBack(moves.map(({ todo, set }) => {
      const was = Object.fromEntries(Object.keys(set).map((k) => [k, todo[k as keyof Todo]])) as Partial<Todo>
      // A time the planner chose is not put back as one the user set; today's slot is not this day's time.
      if (todo.timePlanned || todo.timeOn) { delete was.time; delete was.timePlanned }
      return { op: outbox.add(editTodo(todo.id, nameOf(todo), set)), back: () => [editTodo(outbox.idOf(todo.id), nameOf(todo), was)] }
    }))
    record(title, undo)
    toastUndo(title, detail, undo, 'acture-todo', 'info')
  }, [record])

  /** What the draft started with: added anywhere else, it says where it went. */
  const startedWith = useRef<Todo | null>(null)
  const startDraft = useCallback((defaults: Partial<Todo>) => { startedWith.current = blank(defaults); setDraft(blank(defaults)) }, [])

  /** Saves what was typed as a to-do or an event. Says so, with Undo, when it is not where it was typed; `said` says it anyway. */
  const addDraft = useCallback((d: Todo, said?: string) => {
    if (!d.title.trim() && !d.notes.trim() && d.checklist.length === 0) return
    /*
     * Written the way it is said: "Dentist fri 3pm", or the whole line with
     * keywords (src/lib/quick-entry.ts). The editor showed what it would read
     * while it was typed, and offered to keep the words instead, so nothing
     * here is a surprise.
     */
    const e = d.literal ? null : parseEntry(d.title, todayStr())
    const asEvent = e?.kind ? e.kind === 'event' : d.asEvent === true
    const title = (e?.title ?? d.title).trim() || (asEvent ? 'New event' : 'New to-do')
    const when = e && (e.when || e.someday) ? (e.someday ? null : e.when) : d.when
    const time = e?.time ?? d.time
    const minutes = e?.minutes ?? d.minutes
    const repeats = e?.repeats ?? d.repeats
    // "/aui": the project or area whose name starts with it, else one containing it.
    const q = e?.list?.toLowerCase()
    const named = q ? (data?.lists.find((l) => !l.done && l.title.toLowerCase().startsWith(q)) ?? data?.lists.find((l) => !l.done && l.title.toLowerCase().includes(q))) : undefined

    const id = localId()
    const today = todayStr()
    /** "Added to Tomorrow, 19:00", when that is not the day it was typed on. */
    const say = (op: Op, day: string | null, someday: boolean, drop: Change['show']) => {
      const from = startedWith.current
      if (!said && from && day === from.when && someday === from.someday) return
      const place = someday ? 'Someday' : day ? `${relDate(day, today)}${time ? `, ${time}` : ''}` : 'Inbox'
      const undo = wayBack([{ op, back: () => { const now = outbox.idOf(id); return [deleteNode(now, title, drop.map((x) => ({ ...x, id: now }) as Change['show'][number]))] } }])
      record(`Added “${title}”`, undo)
      toastUndo(said ?? `Added to ${place}`, `“${title}”`, undo, 'acture-added')
    }

    if (asEvent) {
      const day = when ?? today
      const op = outbox.add(makeEvent(id, today, {
        name: title, date: day, time, duration: minutes ?? 60, location: e?.location ?? d.location ?? '',
        frequency: repeats ?? 'once', daysOfWeek: e?.repeatDays ?? [], until: e?.until ?? null,
        // Made inside a project or area (or named with "/list"): it belongs there.
        listId: named?.id ?? d.listId,
      }))
      say(op, day, false, [{ k: 'dropEvent', id }])
      return
    }
    const someday = e?.someday ?? d.someday
    const todo: Todo = {
      ...d, id, title, time, minutes, repeats, someday,
      // A time with no day is for today.
      when: when ?? (time && !someday ? today : null),
      repeatDays: e?.repeatDays ?? null,
      evening: e?.evening ?? d.evening,
      deadline: e?.deadline ?? d.deadline,
      reminder: e?.time ?? d.reminder,
      priority: e?.priority ?? d.priority,
      tags: [...new Set([...d.tags, ...(e?.tags ?? [])])],
      listId: named?.id ?? d.listId,
    }
    say(outbox.add({ ...makeTodo(todo), typed: false }), todo.when, someday, [{ k: 'dropTodo', id }])
  }, [data?.lists, record])

  const endDraft = useCallback(() => {
    if (!draft) return
    setDraft(null)
    addDraft(draft)
  }, [draft, addDraft])

  // What is being typed is stored as it is typed. A page that went away in the middle of it left it behind: it is added when the app is next open.
  const user = served?.user
  const addLost = useRef(addDraft)
  useEffect(() => { addLost.current = addDraft }, [addDraft])
  useEffect(() => {
    if (user !== undefined) void lostDrafts(user).then((found) => { for (const d of found) addLost.current(d, 'Kept what you were typing') })
  }, [user])
  useEffect(() => { if (user !== undefined) keepDraft(user, draft) }, [user, draft])

  const patchList = useCallback((id: number, changes: Partial<TodoList>) => {
    const l = listsRef.current.find((x) => x.id === id)
    if (l) outbox.add({ ...editList(l, changes), typed: true })
  }, [])

  const createList = useCallback((kind: ListKind, areaId: number | null) => {
    const id = localId()
    const order = instantNow().getTime()
    const list: TodoList = { id, kind, title: '', notes: '', headings: [], tags: [], areaId: kind === 'project' ? areaId : null, deadline: null, hideFromToday: false, done: false, doneAt: null, order }
    return new Promise<number | null>((resolve) => {
      outbox.add({ method: 'POST', path: '/api/todos', body: { kind, title: '', areaId, order }, show: [{ k: 'addList', list }], on: [id], local: id, name: listName(list) }, () => resolve(outbox.idOf(id)))
      // Offline, or slow: it opens under the id it has here.
      setTimeout(() => resolve(id), 1500)
    })
  }, [])

  const removeList = useCallback((list: TodoList) => {
    const name = listName(list)
    const inside = todosRef.current.filter((t) => t.listId === list.id)
    const projects = listsRef.current.filter((l) => l.areaId === list.id)
    const op = outbox.add(deleteNode(list.id, name, [{ k: 'dropList', id: list.id }]))
    const undo = wayBack([{ op, back: () => {
      const id = outbox.idOf(list.id)
      return [restoreNode(op, id, [
        { k: 'addList', list: { ...list, id } },
        ...projects.map((l) => ({ k: 'list' as const, id: l.id, set: { areaId: id } })),
        ...inside.map((t) => ({ k: 'todo' as const, id: t.id, set: { listId: id } })),
      ])]
    } }])
    record(`Deleted “${name}”. Its to-dos were kept.`, undo)
    toastUndo(list.kind === 'area' ? 'Area deleted' : 'Project deleted', `“${name}”. Its to-dos were kept.`, undo, 'acture-delete', 'warning', 'looking')
  }, [record])

  const completeList = useCallback((list: TodoList, then?: () => void) => {
    const name = listName(list)
    const kind = list.kind === 'area' ? 'Area' : 'Project'
    // An area's projects go on without it; only what sits in the list itself would be lost from sight.
    const open = todosRef.current.filter((t) => t.listId === list.id && !t.done && !t.prayerKey)
    const finish = (how: 'complete' | 'inbox') => {
      const made = open.map((t) => {
        const label = nameOf(t)
        if (how === 'inbox') return { op: outbox.add(editTodo(t.id, label, { listId: null, headingId: null })), back: () => [editTodo(outbox.idOf(t.id), label, { listId: t.listId, headingId: t.headingId })] }
        // Ticked for good: a repeating one would only leave its next round in the finished list.
        const stop = t.repeats ? { repeats: null } : {}
        const again = t.repeats ? { repeats: t.repeats, repeatDays: t.repeatDays } : {}
        return { op: outbox.add(tick(t.id, label, true, stop)), back: () => [tick(outbox.idOf(t.id), label, false, again)] }
      })
      made.push({ op: outbox.add(editList(list, { done: true })), back: () => [editList({ ...list, id: outbox.idOf(list.id) }, { done: false })] })
      const undo = wayBack(made)
      const rest = !open.length ? '' : how === 'complete' ? `, with ${count(open.length)}` : `. ${count(open.length)} moved to Inbox`
      record(`Completed “${name}”`, undo)
      toastUndo(`${kind} completed`, `“${name}”${rest}.`, undo, 'acture-list-done')
      then?.()
    }
    if (!open.length) { finish('complete'); return }
    toastAsk(
      'acture-list',
      `${kind === 'Area' ? 'Complete this area' : 'Complete this project'}?`,
      `“${name}” still has ${count(open.length)} open. Moved to Inbox, they keep their days.`,
      [{ label: open.length === 1 ? 'Complete it too' : 'Complete them too', run: () => finish('complete') }, { label: 'Move to Inbox', run: () => finish('inbox') }],
      { label: 'Cancel', run: () => {} },
    )
  }, [record])

  const saveEvent = useCallback((event: DayEvent, body: EventBody) => {
    const today = data?.date ?? todayStr()
    const was = eventsRef.current.filter((e) => e.id === event.id)
    const listId = body.listId === undefined ? event.listId : body.listId
    // Refused before: made again, as it now is.
    const making = outbox.making(event.id)
    if (making?.refused) outbox.replace(making, makeEvent(event.id, today, { ...body, listId }))
    outbox.add({
      method: 'PATCH', path: `/api/events/${event.id}`, body: { ...body }, on: [event.id], name: body.name,
      show: [{ k: 'putEvent', id: event.id, rows: eventRows({ ...eventOf(event.id, body), listId }, today, was) }],
      again: makeEvent(localId(), today, { ...body, listId }),
    })
  }, [data?.date])

  const removeEvent = useCallback((event: DayEvent) => {
    const rows = eventsRef.current.filter((e) => e.id === event.id)
    const name = event.title.trim() || 'Event'
    const op = outbox.add(deleteNode(event.id, name, [{ k: 'dropEvent', id: event.id }]))
    const undo = wayBack([{ op, back: () => { const id = outbox.idOf(event.id); return [restoreNode(op, id, [{ k: 'putEvent', id, rows: rows.map((e) => ({ ...e, id })) }])] } }])
    record(`Deleted “${name}”`, undo)
    toastUndo('Event deleted', event.frequency === 'once' ? `“${name}”` : `“${name}”, every time it comes round.`, undo, 'acture-delete', 'warning', 'looking')
  }, [record])

  const convertList = useCallback((list: TodoList, to: ListKind) => {
    if (list.kind === to || !data) return
    const name = list.title || (list.kind === 'area' ? 'Untitled area' : 'Untitled project')
    // What it was, for the way back: its headings and area, the projects that move out, the to-dos' headings.
    const before = {
      headings: list.headings,
      areaId: list.areaId,
      freed: to === 'project' ? data.lists.filter((l) => l.kind === 'project' && l.areaId === list.id).map((l) => l.id) : [],
      headed: to === 'area' ? data.todos.filter((t) => t.listId === list.id && t.headingId).map((t) => ({ id: t.id, headingId: t.headingId })) : [],
    }
    const send = (kind: ListKind): Change => ({
      method: 'POST', path: `/api/todos/${list.id}/convert`, body: { to: kind }, on: [list.id], name,
      show: [{ k: 'list', id: list.id, set: { kind, areaId: null, ...(kind === 'area' ? { headings: [] } : {}) } }],
    })
    const op = outbox.add({ ...send(to), show: [
      ...send(to).show,
      ...before.freed.map((id) => ({ k: 'list' as const, id, set: { areaId: null } })),
      ...before.headed.map((h) => ({ k: 'todo' as const, id: h.id, set: { headingId: null } })),
    ] })
    // Each waits for the list to be what it was: `on` names it.
    const undo = wayBack([{ op, back: () => [
      send(list.kind),
      ...(list.kind === 'project' ? [editList(list, { headings: before.headings, areaId: before.areaId })] : []),
      ...data.lists.filter((l) => before.freed.includes(l.id)).map((l) => ({ ...editList(l, { areaId: list.id }), on: [l.id, list.id] })),
      ...before.headed.map((h) => ({ ...editTodo(h.id, name, { headingId: h.headingId }), on: [h.id, list.id] })),
    ] }])
    const moved = before.freed.length
    const detail = `“${name}”.${moved ? ` Its ${moved === 1 ? 'project is' : `${moved} projects are`} on their own now.` : ''}`
    toastUndo(to === 'area' ? 'Now an area' : 'Now a project', detail, undo, 'acture-list')
    record(`Turned “${name}” into ${to === 'area' ? 'an area' : 'a project'}`, undo)
  }, [data, record])

  /** Puts a reminder off: it comes back at the moment chosen, from now. */
  const snooze = useCallback((r: Reminder, minutes: number | null) => {
    const until = snoozeUntil(momentNow(), minutes)
    if (r.kind === 'todo') { patch(r.id, { snoozedUntil: until }); return }
    outbox.add({ method: 'PATCH', path: `/api/events/${r.id}`, body: { snoozedUntil: until }, show: [], on: [r.id], name: r.title })
  }, [patch])

  // A reminder rings in the island: what it is, and the ways to answer it.
  useEffect(() => {
    remindRef.current = (r: Reminder) => {
      const todo = r.kind === 'todo' ? todosRef.current.find((t) => t.id === r.id) : undefined
      const today = data?.date ?? todayStr()
      const actions: { label: string; primary?: boolean; run: () => void }[] = []
      // The morning summary is a line to read, with nothing to tick or put off.
      if (r.kind === 'summary') { toastReminder(`reminder-${r.key}`, r.title, r.body, actions); return }
      if (todo && !todo.done) actions.push({ label: 'Done', primary: true, run: () => toggle(todo) })
      if (todo && skipPreview(todo, today).ok) actions.push({ label: 'Skip today', run: () => skip(todo) })
      for (const sn of SNOOZES) actions.push({ label: sn.minutes === null ? sn.label : `Snooze ${sn.label}`, run: () => snooze(r, sn.minutes) })
      toastReminder(`reminder-${r.key}`, r.title, r.body, actions)
    }
  }, [data?.date, toggle, skip, snooze])

  const value = useMemo<TodosContextValue>(() => ({
    ready: data !== null,
    date: data?.date ?? todayStr(),
    todos: draft ? [draft, ...(data?.todos ?? [])] : data?.todos ?? [],
    lists: data?.lists ?? [],
    events: data?.events ?? [],
    patch, toggle, skip, resolveEvent, remove, startDraft, endDraft, patchList, createList, removeList, completeList, convertList, move, saveEvent, removeEvent,
    dragId, dragIds, setDragId, setDragIds, plusDragging, setPlusDragging, requestOpen, takeOpenRequest, reload,
    down, unsent, archived: data?.archived ?? 0,
  }), [data, draft, down, unsent, patch, toggle, skip, resolveEvent, remove, startDraft, endDraft, patchList, createList, removeList, completeList, convertList, move, saveEvent, removeEvent,
    dragId, dragIds, setDragId, setDragIds, plusDragging, setPlusDragging, requestOpen, takeOpenRequest, reload])

  return (
    <TodosContext.Provider value={value}>
      {children}
    </TodosContext.Provider>
  )
}
