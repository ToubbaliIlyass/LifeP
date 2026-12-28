import { isArchived } from '@/lib/archive'
import { addDays } from '@/lib/date'
import { getEdges, getNodes } from '@/lib/graph/queries'
import { skipTask } from '@/lib/skip-server'
import { writeNode } from '@/lib/tasks'
import { buildTodos, TODO_TYPES } from '@/lib/todos'
import { inDoneList, isPrayer, isToday } from '@/lib/todo-views'

export type ClearedToday =
  | { ok: false; error: string }
  | { ok: true; moved: string[]; skipped: string[]; stayed: string[] }

/**
 * "Just these today": every other open to-do on Today goes to tomorrow, or,
 * when it repeats, to its next time round. Prayers and events are left alone.
 *
 * Worked out here, not by the assistant one to-do at a time: it left some out,
 * and skipped others twice. Asked again, it finds nothing left to move.
 */
export async function clearToday(userId: number, keep: number[], today: string): Promise<ClearedToday> {
  const [all, edges] = await Promise.all([getNodes(userId, { types: TODO_TYPES }), getEdges(userId)])
  const nodes = all.filter((n) => !isArchived(n))
  const { todos, lists } = buildTodos({ date: today, nodes, edges })
  const onToday = todos.filter((t) => !t.done && !isPrayer(t) && !inDoneList(t, lists) && isToday(t, today, lists))
  // An id that is not on Today is a mistake, and the to-do that was meant would be moved.
  const wrong = keep.filter((id) => !onToday.some((t) => t.id === id))
  if (wrong.length) return { ok: false, error: `Not on Today: ${wrong.join(', ')}. Nothing was moved. "keep" takes ids listed under "On Today now".` }

  const out = { ok: true as const, moved: [] as string[], skipped: [] as string[], stayed: [] as string[] }
  for (const t of onToday) {
    if (keep.includes(t.id)) continue
    // Due today at the latest: another day would be too late, and Today would show it anyway.
    if (t.deadline && t.deadline <= today) { out.stayed.push(t.title); continue }
    if (t.repeats) {
      const r = await skipTask(userId, t.id, { today })
      out[r.ok ? 'skipped' : 'stayed'].push(t.title)
      continue
    }
    const node = nodes.find((n) => n.id === t.id)!
    await writeNode(userId, node, { ...(node.properties as Record<string, unknown>), dueDate: addDays(today, 1) }, today)
    out.moved.push(t.title)
  }
  return out
}
