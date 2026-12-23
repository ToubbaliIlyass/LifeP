import type { Node, Edge } from '@/lib/db/schema'
import { addDays, eventOccursOn } from '@/lib/date'
import { answersOf, worthAsking } from '@/lib/how-long'
import { blockOccursOn, firmnessOf } from '@/lib/sessions'
import { statusOn, type EventStatus } from '@/lib/event-status'
import { displayName } from '@/lib/graph/naming'
import { minutesToTime, toMinutes } from '@/lib/schedule'
import { doneDatesOf, prayerKeyOf, type PrayerTime } from '@/lib/prayers'
import { leadsOf, type ReminderPrefs } from '@/lib/reminders'

/**
 * Everything is something to be done.
 *
 * The graph holds Tasks, Projects, Goals and Events, each with its own fields
 * and its own idea of "done". The screen
 * holds one thing: a list of to-dos, sorted into Inbox, Today, Upcoming,
 * Anytime and Someday, some of them inside a project. This file is the one
 * place that translates between the two, so no list has to know what kind of
 * node a row came from.
 *
 *   Task     a to-do. `dueDate` is the day it is *for* (the planner has always
 *            read it that way), `deadline` is the day it must be done by.
 *            The five prayers are Tasks too (src/lib/prayers.ts): repeating
 *            daily, with a time that is worked out for each day.
 *   Project  a list of to-dos that can be finished. Goal: an area holding
 *            projects and to-dos, which never is.
 *   Event    not a to-do: it happens whether or not anything is ticked, so it
 *            is shown beside the day's list rather than in it.
 */

export interface ChecklistItem {
  id: string
  text: string
  done: boolean
}

export interface Todo {
  /** The node's id. */
  id: number
  type: 'Task'
  title: string
  notes: string
  /** The day it is for, YYYY-MM-DD. A prayer's is always today. */
  when: string | null
  evening: boolean
  someday: boolean
  deadline: string | null
  /** HH:MM, when it has a place on the clock: today's, or else its own day's. */
  time: string | null
  /** The day `time` is on, set only when that is not `when`: today's slot for an overdue or undated to-do. Read it through timeDay. */
  timeOn?: string
  /** When the slot holding `time` ends, so a planner's slot that has passed can be planned again. */
  timeEnd?: string
  /** True when the planner chose that time and nobody has confirmed it. */
  timePlanned: boolean
  /** How long it takes, in minutes, when known. */
  minutes: number | null
  /** Ticking it asks how long it took: the planner still has its length to learn (src/lib/how-long.ts). */
  askLength?: boolean
  tags: string[]
  checklist: ChecklistItem[]
  /** The project or area it sits in. */
  listId: number | null
  /** The heading it sits under, inside a project. */
  headingId: string | null
  done: boolean
  /** ISO timestamp. */
  doneAt: string | null
  order: number
  /** "daily", "weekdays", "weekly" — for anything that comes back. */
  repeats: string | null
  /** The weekdays it comes back on, 0=Sun; null for every day. So Upcoming can show what is coming round. */
  repeatDays: number[] | null
  /** HH:MM on its day, to be reminded at. */
  reminder: string | null
  /** Minutes before its time on its day — "10 minutes before", as many as are set. See src/lib/reminders.ts. */
  remindBefore?: number[]
  /** Kept out of the automatic reminders from Settings. */
  noAutoRemind?: boolean
  /** A moment on any day, YYYY-MM-DDTHH:MM in the user's zone. */
  remindAt?: string | null
  /** Snoozed: reminds again at this moment, YYYY-MM-DDTHH:MM. */
  snoozedUntil?: string | null
  /** Marked as mattering more — or less — than the rest. */
  priority: 'high' | 'low' | null
  /** Set on the five prayers only: which one. They repeat daily, at a time worked out each day. */
  prayerKey?: string
  /** On a draft only: becomes an Event (something you show up to) when saved, not a to-do. */
  asEvent?: boolean
  /** On a draft event: where. */
  location?: string
  /** On a draft: the day and time typed into its title are kept as words, not read. */
  literal?: boolean
}

/** A named stretch of a project: "Preparation", "Facilities". Holds to-dos, means nothing on its own. */
export interface Heading {
  id: string
  title: string
  /** A few lines under the heading, when it has some. */
  note?: string
}

export interface TodoList {
  id: number
  kind: 'area' | 'project'
  title: string
  notes: string
  /** A project's headings, in order. Kept on the project, so one can be empty, renamed or reordered. */
  headings: Heading[]
  /** A project's tags, which apply to everything in it (src/lib/tags.ts). Always empty on an area; a converted project's are still stored. */
  tags: string[]
  /** The area a project belongs to. */
  areaId: number | null
  deadline: string | null
  /** Kept off Today: what is in it shows when the list is opened, and stays out of the day. An area hides its projects too. */
  hideFromToday: boolean
  /** An area's icon and colour, picked from its menu (src/lib/area-style.ts); unset, it is drawn with defaults. */
  icon?: string | null
  color?: string | null
  done: boolean
  doneAt: string | null
  order: number
}

/** The day a to-do's `time` is on. Showing today's slot never changes the day the to-do is for. */
export const timeDay = (t: Pick<Todo, 'when' | 'timeOn'>) => t.timeOn ?? t.when

export interface DayEvent {
  id: number
  date: string
  title: string
  time: string | null
  endTime: string | null
  location: string | null
  /** How long, in minutes. */
  minutes: number
  /** 'once' | 'daily' | 'weekdays' | 'weekly'. */
  frequency: string
  daysOfWeek: number[] | null
  /** The day it was first on — what an edit changes, for a repeating one. */
  firstDate: string | null
  /** The last day a repeating one is on. */
  until?: string | null
  /** HH:MM on each day it is on, to be reminded at. */
  reminder?: string | null
  /** Minutes before it starts. */
  remindBefore?: number | null
  /** Snoozed: reminds again at this moment. */
  snoozedUntil?: string | null
  /** How this day's showing up went; null while it is still on the list. See src/lib/event-status.ts. */
  status?: EventStatus | null
  /** The project or area it belongs to, when it does. */
  listId?: number | null
}

export interface TodosPayload {
  /** The version of the data this was built from (src/lib/sync-version.ts). */
  v?: string
  /** Whose lists these are. */
  user?: number
  /** Changes the device asked about because it never heard whether they landed (src/lib/sync-ops.ts). */
  landed?: { id: string; status: number; body: Record<string, unknown> }[]
  date: string
  todos: Todo[]
  lists: TodoList[]
  events: DayEvent[]
  /** How many finished things are in the Logbook's archive: left out of the lists above, loaded on demand (src/lib/archive.ts). */
  archived?: number
  /** The automatic reminders, from Settings, so the app rings what the server pushes. */
  reminderPrefs?: ReminderPrefs
}

/** Finished to-dos kept for the Logbook; older ones stay in the database. */
const LOGBOOK_LIMIT = 300
/** How far ahead Upcoming lists each day by name. */
export const UPCOMING_DAYS = 7

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null)
const props = (n: Node) => n.properties as Record<string, unknown>

const HHMM = /^\d{2}:\d{2}$/
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/
/** The reminder fields a node may carry, each read only if well formed. See src/lib/reminders.ts. */
export function reminderFields(p: Record<string, unknown>) {
  return {
    reminder: HHMM.test(String(p.reminder ?? '')) ? String(p.reminder) : null,
    remindBefore: leadsOf(p.remindBefore),
    remindAt: MOMENT.test(String(p.remindAt ?? '')) ? String(p.remindAt) : null,
    snoozedUntil: MOMENT.test(String(p.snoozedUntil ?? '')) ? String(p.snoozedUntil) : null,
    ...(p.noAutoRemind === true ? { noAutoRemind: true } : {}),
  }
}

function checklistOf(v: unknown): ChecklistItem[] {
  if (!Array.isArray(v)) return []
  return v.flatMap((c, i) => {
    if (!c || typeof c !== 'object') return []
    const item = c as Record<string, unknown>
    if (typeof item.text !== 'string') return []
    return [{ id: typeof item.id === 'string' ? item.id : `c${i}`, text: item.text, done: item.done === true }]
  })
}

function headingsOf(v: unknown): Heading[] {
  if (!Array.isArray(v)) return []
  return v.flatMap((h) => {
    const item = (h ?? {}) as Record<string, unknown>
    if (typeof item.id !== 'string' || typeof item.title !== 'string') return []
    return [{ id: item.id, title: item.title, ...(typeof item.note === 'string' ? { note: item.note } : {}) }]
  })
}

/** "daily" | "weekdays" | "weekly" as the recurrence a node stores; weekly repeats on `day`'s weekday. */
export function recurrenceFor(repeats: unknown, day: string, days?: unknown): { frequency: string; daysOfWeek?: number[] } | null {
  // "every tue and thu": the days said, rather than the one the to-do starts on.
  const said = Array.isArray(days) ? days.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6) : []
  if (repeats === 'weekly' && said.length) return { frequency: 'weekly', daysOfWeek: said }
  if (repeats === 'daily') return { frequency: 'daily' }
  if (repeats === 'weekdays') return { frequency: 'weekdays', daysOfWeek: [1, 2, 3, 4, 5] }
  if (repeats === 'weekly') return { frequency: 'weekly', daysOfWeek: [new Date(day + 'T00:00:00').getDay()] }
  return null
}

/** The weekdays a rule comes back on, in the same terms as isDueOn (src/lib/date.ts). */
function daysFor(frequency: unknown, daysOfWeek: unknown): number[] | null {
  const days = Array.isArray(daysOfWeek) ? daysOfWeek.filter((d): d is number => typeof d === 'number') : []
  if (frequency === 'weekdays') return days.length ? days : [1, 2, 3, 4, 5]
  if (frequency === 'weekly') return days
  return null
}

const tagsOf = (v: unknown) => (Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string' && !!t.trim()) : [])

/** The list a node sits in: a project if it is linked to one, else an area. */
export function containerOf(nodeId: number, edges: Edge[], kindById: Map<number, 'area' | 'project'>): number | null {
  let area: number | null = null
  for (const e of edges) {
    if (e.type === 'scheduled-for') continue
    const other = e.sourceId === nodeId ? e.targetId : e.targetId === nodeId ? e.sourceId : null
    if (other === null) continue
    const kind = kindById.get(other)
    if (kind === 'project') return other
    if (kind === 'area' && area === null) area = other
  }
  return area
}

/** The node types buildTodos reads: what its callers load, so the rest (learning records above all) stays unread. */
export const TODO_TYPES = ['Task', 'Project', 'Goal', 'Event', 'TimeBlock']

export function buildTodos({
  date,
  nodes,
  edges,
  prayers,
}: {
  /** The user's today — see src/lib/clock.ts. */
  date: string
  nodes: Node[]
  edges: Edge[]
  /** Today's five times, when the feature is on and a location is known. Without them the five are not shown. */
  prayers?: PrayerTime[]
}): TodosPayload {

  const kindById = new Map<number, 'area' | 'project'>()
  for (const n of nodes) {
    if (n.type === 'Goal') kindById.set(n.id, 'area')
    else if (n.type === 'Project') kindById.set(n.id, 'project')
  }

  const lists: TodoList[] = nodes
    .filter((n) => kindById.has(n.id))
    .map((n) => {
      const p = props(n)
      const kind = kindById.get(n.id)!
      const done = p.status === 'completed' || p.status === 'done'
      let areaId: number | null = null
      if (kind === 'project') {
        for (const e of edges) {
          const other = e.sourceId === n.id ? e.targetId : e.targetId === n.id ? e.sourceId : null
          if (other !== null && kindById.get(other) === 'area') { areaId = other; break }
        }
      }
      return {
        id: n.id,
        kind,
        title: displayName(n.type, p),
        notes: str(p.description) ?? '',
        headings: kind === 'project' ? headingsOf(p.headings) : [],
        tags: kind === 'project' ? tagsOf(p.tags) : [],
        areaId,
        deadline: str(kind === 'area' ? p.targetDate : p.dueDate),
        hideFromToday: p.hideFromToday === true,
        icon: str(p.icon),
        color: str(p.color),
        done,
        doneAt: done ? str(p.completedAt) ?? n.updatedAt : null,
        order: typeof p.order === 'number' ? p.order : n.id,
      }
    })

  // Where each thing sits on the clock of its own day, from the blocks for it.
  const blockById = new Map(nodes.filter((n) => n.type === 'TimeBlock').map((b) => [b.id, b]))
  const blocksOf = new Map<number, Node[]>()
  for (const e of edges) {
    if (e.type !== 'scheduled-for') continue
    const block = blockById.get(e.sourceId)
    if (block) blocksOf.set(e.targetId, [...(blocksOf.get(e.targetId) ?? []), block])
  }
  // A time the user set wins over the planner's, then the earlier one.
  const rank = (b: Node) => `${firmnessOf(props(b)) === 'hard' ? 0 : 1}${String(props(b).startTime)}`
  const slotOn = (blocks: Node[], day: string) => blocks.filter((b) => blockOccursOn(b, day)).sort((a, b) => rank(a).localeCompare(rank(b)))[0]
  const clockOn = (id: number, day: string | null): Pick<Todo, 'time' | 'timePlanned' | 'timeOn' | 'timeEnd'> => {
    const all = blocksOf.get(id) ?? []
    // Today's slot, whatever day the to-do is for. A routine is left to its own day, or it would pull the to-do onto Today every time round.
    let best = day === date ? undefined : slotOn(all.filter((b) => (props(b).frequency ?? 'once') === 'once'), date)
    const today = !!best
    if (!best && day) {
      best = slotOn(all, day)
      // Where the plan put it on a day now gone says nothing about today.
      if (best && day < date && firmnessOf(props(best)) === 'tentative') best = undefined
    }
    const time = best ? str(props(best).startTime) : null
    if (!best || !time) return { time: null, timePlanned: false }
    const end = str(props(best).endTime)
    return { time, timePlanned: firmnessOf(props(best)) === 'tentative', ...(today ? { timeOn: date } : {}), ...(end ? { timeEnd: end } : {}) }
  }

  const prayerTime = new Map((prayers ?? []).map((t) => [t.key, t.time]))
  // What each repeating to-do's finished rounds said they took (src/lib/how-long.ts).
  const finishedRounds = new Map<number, Node[]>()
  for (const n of nodes) {
    const p = props(n)
    if (n.type !== 'Task' || p.status !== 'done' || typeof p.took !== 'number') continue
    const series = typeof p.seriesId === 'number' ? p.seriesId : n.id
    finishedRounds.set(series, [...(finishedRounds.get(series) ?? []), n])
  }
  const todos: Todo[] = []

  for (const n of nodes) {
    const p = props(n)
    if (n.type === 'Task') {
      const prayer = prayerKeyOf(p)
      if (prayer) {
        // Shown only while prayers are on and the day's time is known.
        const time = prayerTime.get(prayer)
        if (!time) continue
        todos.push({
          id: n.id,
          type: 'Task',
          title: str(p.name) ?? '',
          notes: str(p.notes) ?? '',
          when: date,
          evening: false,
          someday: false,
          deadline: null,
          time,
          timePlanned: false,
          minutes: null,
          tags: tagsOf(p.tags),
          checklist: [],
          listId: containerOf(n.id, edges, kindById),
          headingId: null,
          done: doneDatesOf(p).includes(date),
          doneAt: null,
          order: typeof p.order === 'number' ? p.order : n.id,
          repeats: 'daily',
          repeatDays: null,
          ...reminderFields(p),
          priority: null,
          prayerKey: prayer,
        })
        continue
      }
      const done = p.status === 'done'
      const recurrence = p.recurrence as { frequency?: unknown } | undefined
      const clock = done || p.someday === true ? { time: null, timePlanned: false } : clockOn(n.id, str(p.dueDate))
      todos.push({
        id: n.id,
        type: 'Task',
        title: str(p.name) ?? str(p.title) ?? '',
        notes: str(p.notes) ?? '',
        when: p.someday === true ? null : str(p.dueDate),
        evening: p.evening === true,
        someday: p.someday === true,
        deadline: str(p.deadline),
        ...clock,
        minutes: typeof p.estimatedMinutes === 'number' && p.estimatedMinutes > 0 ? p.estimatedMinutes : null,
        tags: tagsOf(p.tags),
        checklist: checklistOf(p.checklist),
        listId: containerOf(n.id, edges, kindById),
        headingId: str(p.headingId),
        done,
        doneAt: done ? str(p.completedAt) ?? n.updatedAt : null,
        order: typeof p.order === 'number' ? p.order : n.id,
        repeats: typeof recurrence?.frequency === 'string' ? recurrence.frequency : null,
        repeatDays: daysFor(recurrence?.frequency, (recurrence as { daysOfWeek?: unknown } | undefined)?.daysOfWeek),
        ...(worthAsking(
          { repeats: typeof recurrence?.frequency === 'string', prayer: false, done, minutes: typeof p.estimatedMinutes === 'number' && p.estimatedMinutes > 0 ? p.estimatedMinutes : null },
          answersOf(finishedRounds.get(typeof p.seriesId === 'number' ? p.seriesId : n.id) ?? []),
        ) ? { askLength: true } : {}),
        ...reminderFields(p),
        priority: p.priority === 'high' || p.priority === 'low' ? p.priority : null,
      })
    }
  }

  // The Logbook's tail is cut; everything still open is always sent.
  const finished = todos.filter((t) => !t.prayerKey && t.done).sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''))
  const dropped = new Set(finished.slice(LOGBOOK_LIMIT).map((t) => t.id))

  // Events: each day of the coming week by its occurrences, then one-offs
  // further out. A weekly class is not listed for every week of the year.
  const events: DayEvent[] = []
  const eventNodes = nodes.filter((n) => n.type === 'Event')
  const row = (n: Node, day: string): DayEvent => {
    const p = props(n)
    const time = str(p.time)
    const minutes = typeof p.duration === 'number' ? p.duration : 60
    return {
      id: n.id,
      date: day,
      title: displayName('Event', p),
      time,
      endTime: time ? minutesToTime(toMinutes(time) + minutes) : null,
      location: str(p.location),
      minutes,
      frequency: str(p.frequency) === 'none' ? 'once' : str(p.frequency) ?? 'once',
      daysOfWeek: Array.isArray(p.daysOfWeek) ? (p.daysOfWeek as number[]) : null,
      firstDate: str(p.date),
      until: str(p.until),
      reminder: reminderFields(p).reminder,
      remindBefore: reminderFields(p).remindBefore[0] ?? null,
      snoozedUntil: reminderFields(p).snoozedUntil,
      status: statusOn(p, day),
      listId: containerOf(n.id, edges, kindById),
    }
  }
  for (let i = 0; i <= UPCOMING_DAYS; i++) {
    const day = addDays(date, i)
    for (const n of eventNodes) {
      const p = props(n)
      const occurs = eventOccursOn({
        date: str(p.date),
        frequency: str(p.frequency),
        daysOfWeek: Array.isArray(p.daysOfWeek) ? (p.daysOfWeek as number[]) : null,
        until: str(p.until),
      }, day)
      if (occurs) events.push(row(n, day))
    }
  }
  const horizon = addDays(date, UPCOMING_DAYS)
  for (const n of eventNodes) {
    const p = props(n)
    const frequency = str(p.frequency) ?? 'once'
    const day = str(p.date)
    if (day && day > horizon && (frequency === 'once' || frequency === 'none')) events.push(row(n, day))
  }
  events.sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '99').localeCompare(b.time ?? '99'))

  return { date, todos: todos.filter((t) => !dropped.has(t.id)), lists, events }
}

