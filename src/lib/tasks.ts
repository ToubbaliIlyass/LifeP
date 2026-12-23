import { createNode, getNodeById, getNodes, updateNode } from '@/lib/graph/queries'
import { nextDueDate, todayStr } from '@/lib/date'
import type { Node } from '@/lib/db/schema'

interface Recurrence { frequency: 'daily' | 'weekly' | 'weekdays'; daysOfWeek?: number[] }

export interface StatusChange {
  task: Node
  previous: string
  /** The next occurrence, when completing a recurring task created one. */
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
 * Learning signals are the caller's business, because only the caller knows
 * whether this was a click or a report, and when it really happened.
 */
export async function setTaskStatus(userId: number, taskId: number, status: string, today = todayStr()): Promise<StatusChange | null> {
  const task = await getNodeById(userId, taskId)
  if (!task || task.type !== 'Task') return null

  const props = { ...(task.properties as Record<string, unknown>) }
  const previous = typeof props.status === 'string' ? props.status : 'todo'

  // Track transition timestamp for archive logic
  if (status === 'done' && previous !== 'done') {
    props.completedAt = new Date().toISOString()
  } else if (status !== 'done') {
    delete props.completedAt
  }
  props.status = status

  const updated = (await updateNode(userId, taskId, props)) ?? task

  // A recurring Task completing shouldn't just vanish — it should hand off
  // to its next occurrence. Only on the todo/in-progress -> done transition; and
  // ticked, unticked and ticked again, it finds the round it already made rather than making another.
  const recurrence = props.recurrence as Recurrence | undefined
  let spawned: { id: number } | null = null
  if (status === 'done' && previous !== 'done' && recurrence?.frequency) {
    const baseDate = typeof props.dueDate === 'string' ? props.dueDate : today
    const next = nextDueDate(baseDate, recurrence.frequency, recurrence.daysOfWeek ?? null)
    // A deadline is where a repeating to-do stops: "review every day, due
    // Wednesday" means every day up to Wednesday, and nothing after it.
    const deadline = typeof props.deadline === 'string' ? props.deadline : null
    const series = typeof props.seriesId === 'number' ? props.seriesId : taskId
    const made = (await getNodes(userId, { type: 'Task' })).find((n) => {
      const p = n.properties as Record<string, unknown>
      return n.id !== taskId && p.seriesId === series && p.dueDate === next && p.status !== 'done'
    })
    if (made) spawned = { id: made.id }
    else if (!deadline || next <= deadline) {
      const created = await createNode(userId, 'Task', {
        ...props,
        status: 'todo',
        dueDate: next,
        // One history for every time round — see seriesOf in src/lib/availability.ts.
        seriesId: typeof props.seriesId === 'number' ? props.seriesId : taskId,
        completedAt: undefined,
        // Skips belong to the occurrence they were made on (src/lib/skip.ts).
        skipped: undefined,
        // Old focus-timer data (the timer is gone) stays with the round it was recorded on.
        focus: undefined,
        // So does how long that round took (src/lib/how-long.ts).
        took: undefined,
        tookAt: undefined,
        // Each occurrence starts with its checklist unticked.
        ...(Array.isArray(props.checklist)
          ? { checklist: (props.checklist as Record<string, unknown>[]).map((c) => ({ ...c, done: false })) }
          : {}),
      })
      spawned = { id: created.id }
    }
  }

  return { task: updated, previous, spawned }
}
