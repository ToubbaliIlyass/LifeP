import { getNodes, getEdges, createNode, createEdge, deleteNode } from '@/lib/graph/queries'
import { inTransaction } from '@/lib/db'
import { eventOccursOn } from '@/lib/date'
import { buildTodos, TODO_TYPES } from '@/lib/todos'
import { hiddenFromToday, inDoneList } from '@/lib/todo-views'
import { hasSlotOn } from '@/lib/task-time'
import { statusOn } from '@/lib/event-status'
import { clockIn, type UserClock } from '@/lib/clock'
import {
  planSchedule,
  mergeIntervals,
  toMinutes,
  DEFAULT_TASK_MINUTES,
  type BusyInterval,
  type Placement,
  type PlanResult,
  type Unplaced,
  DEFAULT_DAY,
  type SchedulableTask,
} from '@/lib/schedule'
import { blockOccursOn, firmnessOf, isDone, tasksByBlock } from '@/lib/sessions'
import { loadAvailability, seriesOf } from '@/lib/availability'
import { readSettings } from '@/lib/settings'
import { workTypes } from '@/lib/modules'
import { prayerKeyOf, prayerTimesFor, PRAYER_MINUTES } from '@/lib/prayers'

/**
 * Reads a day out of the database and works out what could be scheduled into
 * it. Shared by the suggestion endpoint and the apply endpoint so the plan a
 * user approves is the plan that gets written.
 */
/**
 * Undated tasks offered to one day's spare time, at most. A task with no due
 * date used to be planned never — it sat in a list nobody opened — but the
 * whole backlog poured into one free afternoon would bury the day instead.
 */
const UNDATED_PER_DAY = 3
const PRIORITY_ORDER: Record<string, number> = { high: 0, medium: 1, low: 2 }

export async function planDay(
  userId: number,
  date: string,
  workingHours: { start: string; end: string },
  options: {
    /** The user's own date and time — see src/lib/clock.ts. */
    clock?: UserClock
    /**
     * Blocks to plan as though they were already gone. "Plan my day" replaces
     * the day's tentative blocks; planning around them first and deleting
     * only once the new plan exists means a failure half way leaves the old
     * plan standing instead of an empty day.
     */
    ignoreBlockIds?: ReadonlySet<number>
    /**
     * Items put off with "Later": id → the earliest minute they may now go.
     * Without it, a task pushed off the current slot came straight back to
     * the same slot, that being the first free one.
     */
    notBefore?: ReadonlyMap<number, number>
  } = {},
): Promise<PlanResult> {
  const clock = options.clock ?? clockIn()
  const ignored = options.ignoreBlockIds ?? new Set<number>()
  const everything = await getNodes(userId, { types: TODO_TYPES })
  // Only what the screen would show on Today: a slot for something in a finished or hidden list is one nobody sees.
  const screen = buildTodos({ date, nodes: everything, edges: await getEdges(userId) })
  const unseen = new Set(screen.todos.filter((t) => inDoneList(t, screen.lists) || hiddenFromToday(t, screen.lists)).map((t) => t.id))
  // An overdue one still showing a time the user set keeps it: a slot of the planner's would take its place on screen.
  // Only when planning today: seen from tomorrow, today's own times would pass for overdue ones.
  const theirs = date !== clock.date ? [] : screen.todos.filter((t) => !unseen.has(t.id) && !t.prayerKey && t.time && !t.timePlanned && !t.timeOn && t.when && t.when < date)
  for (const t of theirs) unseen.add(t.id)
  const tasks = everything.filter((n) => n.type === 'Task' && !prayerKeyOf(n.properties as Record<string, unknown>) && !unseen.has(n.id))
  const settings = await readSettings(userId)
  const dow = new Date(date + 'T00:00:00').getDay()
  // What has been learned and told about when this person can do things.
  const availability = await loadAvailability(userId)

  const scheduledForEdges = await getEdges(userId, { type: 'scheduled-for' })
  const timeBlocks = (await getNodes(userId, { type: 'TimeBlock' })).filter((b) => !ignored.has(b.id))
  const blockById = new Map(timeBlocks.map((b) => [b.id, b]))

  /*
   * Already on the calendar, from today on, is left alone — re-placing
   * something the user has already dealt with would be the opposite of help.
   *
   * From today on, not ever. This used to count a block on any date, so a
   * task planned for Monday and not done on Monday was "scheduled" for good:
   * no later plan would touch it, and it fell out of the day it was most
   * overdue on. A slot that has passed without the work being done is a
   * missed slot, and the work is back to needing one.
   */
  const alreadyScheduled = new Set(
    scheduledForEdges
      .filter((e) => {
        const block = blockById.get(e.sourceId)
        if (!block) return false
        const bp = block.properties as Record<string, unknown>
        if (typeof bp.frequency === 'string' && bp.frequency !== 'once') return true
        return typeof bp.date !== 'string' || bp.date >= clock.date
      })
      .map((e) => e.targetId),
  )

  const taskRows = tasks
    .map((t) => {
      const p = t.properties as Record<string, unknown>
      return {
        id: t.id,
        series: seriesOf(t),
        repeating: !!(p.recurrence as { frequency?: unknown } | undefined)?.frequency,
        props: p,
        createdAt: t.createdAt,
        name:
          typeof p.name === 'string' ? p.name
            : typeof p.title === 'string' ? p.title
            : `Task #${t.id}`,
        status: typeof p.status === 'string' ? p.status : 'todo',
        dueDate: typeof p.dueDate === 'string' ? p.dueDate : null,
        deadline: typeof p.deadline === 'string' ? p.deadline : null,
        priority: typeof p.priority === 'string' ? p.priority : 'medium',
        minutes:
          typeof p.estimatedMinutes === 'number' && p.estimatedMinutes > 0
            ? p.estimatedMinutes
            : DEFAULT_TASK_MINUTES,
      }
    })
    // Done, or parked for someday on purpose: neither is the planner's to place.
    .filter((t) => t.status !== 'done' && t.props.someday !== true)
  // On Today for this day already: it is for then or earlier, or it has to be done by then.
  const due = (t: (typeof taskRows)[number]) => (t.dueDate !== null && t.dueDate <= date) || (t.deadline !== null && t.deadline <= date)
  const undated = taskRows.filter((t) => t.dueDate === null && !due(t))
  const candidates: SchedulableTask[] = taskRows
    // Due by this day or already late. A later day's to-do stays on the day it was given.
    .filter(due)
    .filter((t) => !alreadyScheduled.has(t.id))
    // And a few with no date at all, most important and oldest first — they
    // too only ever get what room is left.
    .concat(
      undated
        .filter((t) => !alreadyScheduled.has(t.id))
        .sort((a, b) => (PRIORITY_ORDER[a.priority] ?? 1) - (PRIORITY_ORDER[b.priority] ?? 1) || a.createdAt.localeCompare(b.createdAt))
        .slice(0, UNDATED_PER_DAY),
    )
    .map((t) => {
      const { id, series, repeating, name, dueDate, priority, minutes } = t
      const optional = !due(t)
      return {
      id, name, dueDate, priority, minutes, kind: 'task' as const,
      optional,
      // A one-off task has no history of its own to learn from, so only a
      // stated preference ("I study in the mornings") can pin it. A repeating
      // one does — every time round is one series — and follows its usual time.
      // Filler has no claim on a usual slot ahead of what is due today.
      preferredStart: optional ? null
        : repeating || availability.rules.some((r) => r.kind === 'prefer') ? availability.usualStart(series, name, dow) : null,
      }
    })

  /*
   * Work owned by the enabled modules — an assignment due Thursday, a piece
   * going out on Friday. It needs hours like anything else, and until now
   * the planner could not see it: a student's actual week was invisible to
   * the one thing meant to lay their week out.
   *
   * Something with a time of its own is not planned but avoided. An exam at
   * 10:00 is an appointment; offering it a "good slot" would be nonsense,
   * while ignoring it would plan straight over it.
   */
  const moduleTypes = workTypes(settings)
  const fixedModuleTimes: BusyInterval[] = []
  if (moduleTypes.size > 0) {
    for (const node of await getNodes(userId)) {
      if (!moduleTypes.has(node.type)) continue
      const p = node.properties as Record<string, unknown>
      const status = typeof p.status === 'string' ? p.status : null
      const stage = typeof p.stage === 'string' ? p.stage : null
      if (status === 'submitted' || status === 'graded' || status === 'taken' || status === 'done') continue
      if (stage === 'published') continue

      const when =
        typeof p.dueDate === 'string' ? p.dueDate
          : typeof p.date === 'string' ? p.date
          : typeof p.publishDate === 'string' ? p.publishDate
          : null
      if (!when) continue

      const time = typeof p.time === 'string' ? p.time : typeof p.publishTime === 'string' ? p.publishTime : null
      if (time) {
        if (when === date) {
          const start = toMinutes(time)
          fixedModuleTimes.push({ start, end: start + (typeof p.duration === 'number' ? p.duration : 60) })
        }
        continue
      }

      if (when > date) continue
      if (alreadyScheduled.has(node.id)) continue

      const name = typeof p.name === 'string' ? p.name : typeof p.title === 'string' ? p.title : `${node.type} #${node.id}`
      candidates.push({
        id: node.id,
        name,
        dueDate: when,
        // Due work outranks work that merely could be done today.
        priority: 'high',
        minutes:
          typeof p.estimatedMinutes === 'number' && p.estimatedMinutes > 0 ? p.estimatedMinutes : DEFAULT_TASK_MINUTES,
        kind: 'task',
        preferredStart: null,
      })
    }
  }

  if (candidates.length === 0) return { placements: [], unplaced: [] }
  const isFiller = (c: SchedulableTask) => c.optional === true

  const busy: BusyInterval[] = []
  // What is already ticked holds no more hours, though its slot is kept as a record of the day.
  const byId = new Map(everything.map((n) => [n.id, n]))
  const targets = tasksByBlock(scheduledForEdges)
  for (const block of timeBlocks) {
    const inIt = targets.get(block.id) ?? []
    if (inIt.length && inIt.every((id) => { const n = byId.get(id); return !!n && isDone(n, date) })) continue
    const p = block.properties as Record<string, unknown>
    // Asked, not compared. A routine occurs on many days while carrying one
    // date of its own, so a date comparison left every morning after the
    // first looking free and let work be planned straight over it.
    if (!blockOccursOn(block, date)) continue
    if (typeof p.startTime === 'string' && typeof p.endTime === 'string') {
      busy.push({ start: toMinutes(p.startTime), end: toMinutes(p.endTime) })
    }
  }
  for (const event of await getNodes(userId, { type: 'Event' })) {
    const p = event.properties as Record<string, unknown>
    if (typeof p.time !== 'string') continue
    const occurs = eventOccursOn(
      {
        date: typeof p.date === 'string' ? p.date : null,
        frequency: typeof p.frequency === 'string' ? p.frequency : null,
        daysOfWeek: Array.isArray(p.daysOfWeek) ? (p.daysOfWeek as number[]) : null,
        until: typeof p.until === 'string' ? p.until : null,
      },
      date,
    )
    if (!occurs) continue
    // Cancelled, or not gone to: the time is free again. Attended already took its place in the day.
    const settled = statusOn(p, date)
    if (settled === 'cancelled' || settled === 'missed') continue
    const start = toMinutes(p.time)
    busy.push({ start, end: start + (typeof p.duration === 'number' ? p.duration : 60) })
  }
  // Time the user said they are not available (work, class, commute) is as
  // off-limits as an appointment.
  busy.push(...availability.unavailable(date))
  busy.push(...theirs.map((t) => ({ start: toMinutes(t.time!), end: toMinutes(t.time!) + (t.minutes ?? DEFAULT_TASK_MINUTES) })))
  // And anything from a module that happens at a fixed time today.
  busy.push(...fixedModuleTimes)
  // And prayer, when it is on: the Now queue lists the five as things to do,
  // so the plan must not put a task on top of one.
  for (const p of prayerTimesFor(settings, date, clock.zone ?? settings.timeZone ?? null)) {
    const start = toMinutes(p.time)
    busy.push({ start, end: start + PRAYER_MINUTES })
  }

  // On today itself — the user's today — hours that have already gone are
  // not available.
  const earliestMinutes = date === clock.date ? Math.ceil(clock.minutes / 15) * 15 : undefined

  /*
   * Spread rather than packed. Everything placed back to back from the start
   * of the day is how eight routines ended up in one unreadable stack; sharing
   * the day's spare minutes between them gives each one room and makes the
   * plan look like a day someone would actually live. Capped so a nearly
   * empty day does not fling two items twelve hours apart.
   */
  const required = candidates.filter((c) => !isFiller(c))
  const needed = required.reduce((sum, c) => sum + c.minutes, 0)
  const windowStart = Math.max(toMinutes(workingHours.start), earliestMinutes ?? 0)
  const windowEnd = toMinutes(workingHours.end)
  // Busy time counted once where it overlaps — a class inside a shift is not
  // two hours of the day gone.
  const busyInDay = mergeIntervals(
    busy.map((b) => ({ start: Math.max(b.start, windowStart), end: Math.min(b.end, windowEnd) })),
  ).reduce((sum, b) => sum + (b.end - b.start), 0)
  const spare = windowEnd - windowStart - busyInDay - needed
  const gapMinutes =
    required.length > 1 ? Math.max(0, Math.min(60, Math.floor(spare / required.length))) : 0

  // Put off with "Later": only from the given minute on, never at a usual
  // slot that is earlier, and still inside its own part of the day.
  const deferred = options.notBefore ?? new Map<number, number>()
  const planned = candidates.map((c) => {
    const from = deferred.get(c.id)
    if (from === undefined) return c
    const end = c.window?.end ?? toMinutes(workingHours.end)
    const start = Math.max(from, c.window?.start ?? 0)
    return { ...c, preferredStart: null, window: { start, end }, windowName: c.windowName ?? 'later today' }
  })

  return planSchedule({
    tasks: planned,
    busy,
    workingHours,
    earliestMinutes,
    gapMinutes,
    preferredWindows: availability.preferredWindows(date),
  })
}

export interface ReplanResult {
  date: string
  /** Tentative blocks the new plan replaced. */
  cleared: number
  placements: Placement[]
  unplaced: Unplaced[]
  /** How many to-dos got a time: what the screen can show. */
  scheduled: number
  /** The slots this run made, and the ones it took away: all that Undo needs (undoPlan). */
  added: number[]
  removed: Slot[]
}

export interface Slot { startTime: string; endTime: string; taskIds: number[] }

/**
 * "Plan my day", written: the day's tentative layout replaced by a fresh one.
 *
 * The Plan button and the assistant both come through here, so a day planned
 * by talking is planned exactly as one planned by pressing a button.
 *
 * The calendar holds two kinds of thing. A commitment — a class, a shift, an
 * appointment, a time the user agreed to — is a promise and is never moved.
 * A tentative block is only where the planner last put something, and is
 * fair game: it is thrown away and the day laid out again from what is known
 * now. On today, the hours already gone are left exactly as they were —
 * they are a record of the day, and the evidence the planner learns from.
 *
 * Planned first, as though the old tentative blocks were already gone, and
 * only then written: a failure in between leaves the old plan standing
 * rather than an emptied day.
 */
export async function replanDay(
  userId: number,
  date: string,
  clock: UserClock,
  /** See `notBefore` on planDay. */
  notBefore?: ReadonlyMap<number, number>,
): Promise<ReplanResult> {
  /*
   * A day runs midnight to midnight; there is no "working day" to set. The
   * planner still keeps to waking hours when it has nothing better to go on
   * (DEFAULT_DAY), and what it learns about when things really happen
   * (src/lib/availability.ts) decides where in them.
   */
  const hours = DEFAULT_DAY

  const allNodes = await getNodes(userId)
  const byId = new Map(allNodes.map((n) => [n.id, n]))
  const blockById = new Map(allNodes.filter((n) => n.type === 'TimeBlock').map((b) => [b.id, b]))
  const scheduledEdges = await getEdges(userId, { type: 'scheduled-for' })

  const contents = new Map<number, number[]>()
  for (const edge of scheduledEdges) {
    if (!blockById.has(edge.sourceId)) continue
    contents.set(edge.sourceId, [...(contents.get(edge.sourceId) ?? []), edge.targetId])
  }

  const startedFloor = date === clock.date ? clock.minutes : -1
  const replaced = new Set<number>()
  // Over without being done: free to plan again, but kept unless its to-do does get a new time.
  const missed = new Set<number>()
  for (const [blockId, targets] of contents) {
    const p = blockById.get(blockId)!.properties as Record<string, unknown>
    if (p.date !== date) continue
    if (firmnessOf(p) !== 'tentative') continue
    // A routine reaches far beyond this one day; clearing it here would wipe
    // every other occurrence with it.
    if (typeof p.frequency === 'string' && p.frequency !== 'once') continue
    const started = typeof p.startTime === 'string' && toMinutes(p.startTime) <= startedFloor
    // In progress: left where it is.
    if (started && !(typeof p.endTime === 'string' && toMinutes(p.endTime) <= startedFloor)) continue
    // Something already ticked off is a record of the day, not a plan for it.
    const done = targets.every((id) => {
      const node = byId.get(id)
      return node ? isDone(node, date) : false
    })
    if (targets.length > 0 && done) continue
    if (started) missed.add(blockId)
    else replaced.add(blockId)
  }

  const { placements, unplaced } = await planDay(userId, date, hours, { clock, ignoreBlockIds: new Set([...replaced, ...missed]), notBefore })
  const placed = new Set(placements.map((p) => p.taskId))
  for (const id of missed) if (contents.get(id)!.some((t) => placed.has(t))) replaced.add(id)

  const removed: Slot[] = [...replaced].map((id) => {
    const p = blockById.get(id)!.properties as Record<string, unknown>
    return { startTime: String(p.startTime), endTime: String(p.endTime), taskIds: contents.get(id)! }
  })
  const added = await inTransaction(async () => {
    // The edge goes with the block, so the item returns to the unplanned rail.
    for (const id of replaced) await deleteNode(userId, id)
    const made: number[] = []
    for (const p of placements) made.push(await placeSlot(userId, date, p, [p.taskId]))
    return made
  })

  const scheduled = placements.filter((p) => byId.get(p.taskId)?.type === 'Task').length
  return { date, cleared: replaced.size, placements, unplaced, scheduled, added, removed }
}

/** A slot the planner chose: nobody has agreed to it yet. */
async function placeSlot(userId: number, date: string, at: { startTime: string; endTime: string }, taskIds: number[]): Promise<number> {
  const block = await createNode(userId, 'TimeBlock', {
    date, startTime: at.startTime, endTime: at.endTime, autoScheduled: true, firmness: 'tentative',
  })
  for (const id of taskIds) await createEdge(userId, block.id, id, 'scheduled-for', {})
  return block.id
}

/**
 * Takes a Plan run back: its slots go and the ones it replaced return. A slot
 * the user has since given a time of their own is theirs now, and stays.
 */
export async function undoPlan(userId: number, date: string, run: { added: number[]; removed: Slot[] }): Promise<void> {
  await inTransaction(async () => {
    const made = new Set(run.added)
    for (const b of await getNodes(userId, { type: 'TimeBlock' })) {
      const p = b.properties as Record<string, unknown>
      if (made.has(b.id) && p.date === date && firmnessOf(p) === 'tentative') await deleteNode(userId, b.id)
    }
    const open = new Set((await getNodes(userId, { type: 'Task' }))
      .filter((n) => (n.properties as Record<string, unknown>).status !== 'done').map((n) => n.id))
    for (const slot of run.removed) {
      const back: number[] = []
      for (const id of slot.taskIds) if (open.has(id) && !(await hasSlotOn(userId, id, date))) back.push(id)
      if (back.length) await placeSlot(userId, date, slot, back)
    }
  })
}
