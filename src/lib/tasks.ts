import { inTransaction } from '@/lib/db'
import { createEdge, createNode, getEdges, getNodeById, getNodes, updateNode } from '@/lib/graph/queries'
import { firmnessOf } from '@/lib/sessions'
import { nextRoundOn } from '@/lib/skip'
import { deleteTask, moveTaskTime } from '@/lib/task-time'
import { prayerKeyOf, withPrayerDone } from '@/lib/prayers'
import type { Node } from '@/lib/db/schema'

interface Recurrence { frequency: 'daily' | 'weekly' | 'weekdays'; daysOfWeek?: number[] }
type Props = Record<string, unknown>
const propsOf = (n: Node) => n.properties as Props

export interface StatusChange {
  task: Node
  previous: string
  /** The next occurrence, when this very change created one. */
  spawned: { id: number } | null
}

/**
 * Changes a task's status, with everything that has to come with it.
 *
 * Shared by the task list and by the assistant logging "I finished X": two
 * ways of saying the same thing have to do the same thing. In particular a
 * recurring task must hand off to its next occurrence however it was
 * completed — done from chat and it would otherwise quietly stop recurring.
 *
 * `today` is the user's (src/lib/clock-server.ts), never the server's: it
 * decides which day the next round falls on.
 *
 * Learning signals are the caller's business, because only the caller knows
 * whether this was a click or a report, and when it really happened.
 */
export async function setTaskStatus(userId: number, taskId: number, status: string, today: string): Promise<StatusChange | null> {
  // The tick and the round it hands off to are written together or not at all.
  return inTransaction(async () => {
    const task = await getNodeById(userId, taskId)
    if (!task || task.type !== 'Task') return null

    const props = { ...propsOf(task) }
    const previous = typeof props.status === 'string' ? props.status : 'todo'
    const finishing = status === 'done' && previous !== 'done'

    // Track transition timestamp for archive logic
    if (finishing) props.completedAt = new Date().toISOString()
    else if (status !== 'done') delete props.completedAt
    props.status = status

    const madeOn = props.nextRoundOn
    if (status !== 'done') delete props.nextRoundOn

    const spawned = finishing ? await handOff(userId, task, props, today) : null
    if (spawned) props.nextRoundOn = spawned.on
    const updated = (await updateNode(userId, taskId, props)) ?? task

    if (previous === 'done' && status !== 'done' && typeof madeOn === 'string') await takeBack(userId, task, madeOn)
    return { task: updated, previous, spawned: spawned && { id: spawned.id } }
  })
}

/**
 * A write of raw properties (the assistant, an approved proposal, a capture)
 * that may tick or move a to-do. The fields are written as given, but a status
 * goes through setTaskStatus, or a repeating to-do would quietly stop, and a
 * new day takes the slot on the clock with it.
 */
export async function writeNode(userId: number, node: Node, next: Props, today: string): Promise<Node | undefined> {
  if (node.type !== 'Task') return updateNode(userId, node.id, next)
  const before = propsOf(node)
  const props = { ...next }
  const status = props.status === 'completed' ? 'done' : props.status
  props.status = before.status
  if (before.completedAt === undefined) delete props.completedAt
  else props.completedAt = before.completedAt
  const prayer = prayerKeyOf(before)
  // A prayer never finishes: it is prayed on a day.
  if (prayer && status !== before.status) props.doneDates = withPrayerDone(before, today, status === 'done')
  return inTransaction(async () => {
    let updated = await updateNode(userId, node.id, props)
    const day = (p: Props) => (p.someday !== true && typeof p.dueDate === 'string' ? p.dueDate : null)
    if (!prayer && day(before) !== day(props)) await moveTaskTime(userId, node.id, day(before), day(props), today)
    if (!prayer && typeof status === 'string' && status !== (before.status ?? 'todo')) {
      updated = (await setTaskStatus(userId, node.id, status, today))?.task ?? updated
    }
    return updated
  })
}

const seriesOf = (n: Node) => (typeof propsOf(n).seriesId === 'number' ? (propsOf(n).seriesId as number) : n.id)
const roundsOf = async (userId: number, task: Node) =>
  (await getNodes(userId, { type: 'Task' })).filter((n) => n.id !== task.id && seriesOf(n) === seriesOf(task))

/**
 * A recurring task completing shouldn't just vanish — it hands off to its
 * next occurrence: the first day its rule has from today on. Days missed are
 * gone, not queued up to be ticked one by one. Null when nothing was made:
 * not recurring, past its deadline, or the next round is already there.
 */
async function handOff(userId: number, task: Node, props: Props, today: string): Promise<{ id: number; on: string } | null> {
  const recurrence = props.recurrence as Recurrence | undefined
  if (!recurrence?.frequency) return null
  const from = typeof props.dueDate === 'string' ? props.dueDate : today
  const rounds = await roundsOf(userId, task)
  // One round is waiting at a time, wherever it was moved to.
  if (rounds.some((n) => propsOf(n).status !== 'done' && String(propsOf(n).dueDate ?? '') > from)) return null

  // An older round ticked after today's was already done does not bring today back.
  const finished = new Set(rounds.map((n) => propsOf(n).dueDate))
  let next = nextRoundOn(from, today, recurrence.frequency, recurrence.daysOfWeek ?? null)
  while (finished.has(next)) next = nextRoundOn(next, today, recurrence.frequency, recurrence.daysOfWeek ?? null)

  // A deadline is where a repeating to-do stops: "review every day, due
  // Wednesday" means every day up to Wednesday, and nothing after it.
  if (typeof props.deadline === 'string' && next > props.deadline) return null

  const created = await createNode(userId, 'Task', {
    ...props,
    status: 'todo',
    dueDate: next,
    // One history for every time round — see seriesOf in src/lib/availability.ts.
    seriesId: seriesOf(task),
    completedAt: undefined,
    // Skips belong to the occurrence they were made on (src/lib/skip.ts).
    skipped: undefined,
    // So do a snooze, a reminder at one moment, and what has already rung.
    snoozedUntil: undefined,
    remindAt: undefined,
    remindersSent: undefined,
    // Old focus-timer data (the timer is gone) stays with the round it was recorded on.
    focus: undefined,
    // So does how long that round took (src/lib/how-long.ts).
    took: undefined,
    tookAt: undefined,
    // Each occurrence starts with its checklist unticked.
    ...(Array.isArray(props.checklist)
      ? { checklist: (props.checklist as Props[]).map((c) => ({ ...c, done: false })) }
      : {}),
  })
  await carryLists(userId, task.id, created.id)
  await carryTime(userId, task.id, created.id, from, today, next)
  return { id: created.id, on: next }
}

/** The project or area it sits in is where its next round sits too. */
async function carryLists(userId: number, from: number, to: number) {
  const lists = new Set((await getNodes(userId, { types: ['Project', 'Goal'] })).map((n) => n.id))
  for (const e of await getEdges(userId)) {
    if (e.type === 'scheduled-for') continue
    const edge = (e.properties ?? {}) as Props
    if (e.sourceId === from && lists.has(e.targetId)) await createEdge(userId, to, e.targetId, e.type, edge)
    else if (e.targetId === from && lists.has(e.sourceId)) await createEdge(userId, e.sourceId, to, e.type, edge)
  }
}

/**
 * A time set by hand is part of the routine and comes along, with its length.
 * One the planner chose was for that day only, and a block written down after
 * the fact ("I did it at 9") is a record, not a plan.
 */
async function carryTime(userId: number, from: number, to: number, day: string, today: string, next: string) {
  const ids = new Set((await getEdges(userId, { targetId: from, type: 'scheduled-for' })).map((e) => e.sourceId))
  if (!ids.size) return
  const set = (await getNodes(userId, { type: 'TimeBlock' })).map(withId).filter(({ id, p }) =>
    ids.has(id) && firmnessOf(p) === 'hard' && p.happened !== true && (p.frequency === undefined || p.frequency === 'once'))
  // Its own day's, else the one it was given today, being late.
  const usual = set.find(({ p }) => p.date === day) ?? set.find(({ p }) => p.date === today)
  if (!usual) return
  const block = await createNode(userId, 'TimeBlock', { date: next, startTime: usual.p.startTime, endTime: usual.p.endTime, firmness: 'hard', autoScheduled: false })
  await createEdge(userId, block.id, to, 'scheduled-for')
}
const withId = (n: Node) => ({ id: n.id, p: propsOf(n) })

/** What a user writes into a to-do. A round that differs here has been worked on, and is not ours to delete. */
const written = (p: Props) => JSON.stringify([
  p.name, p.notes ?? '', p.tags ?? [],
  Array.isArray(p.checklist) ? (p.checklist as Props[]).map((c) => c.text) : [],
])

/** Un-ticked: the round that tick made goes, with any slot it was given, unless something was written in it since. */
async function takeBack(userId: number, task: Node, on: string) {
  const round = (await roundsOf(userId, task)).find((n) => propsOf(n).dueDate === on && propsOf(n).status !== 'done')
  if (!round || written(propsOf(round)) !== written(propsOf(task))) return
  if (Array.isArray(propsOf(round).checklist) && (propsOf(round).checklist as Props[]).some((c) => c.done === true)) return
  await deleteTask(userId, round.id)
}
