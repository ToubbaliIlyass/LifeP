import { getCurrentUser, unauthorized } from '@/lib/auth/getCurrentUser'
import { createEdge, createNode, getEdges, getNodeById, getNodes } from '@/lib/graph/queries'
import { clockIn, zoneFor } from '@/lib/clock'
import { readSettings, writeSettings } from '@/lib/settings'
import { reminderPrefs } from '@/lib/reminders'
import { archivedOf, isArchived, planArchive } from '@/lib/archive'
import { markArchived } from '@/lib/archive-server'
import { prayerTimesFor } from '@/lib/prayers'
import { ensurePrayerTasks } from '@/lib/prayers-server'
import { DEFAULT_TASK_MINUTES } from '@/lib/schedule'
import { buildTodos, recurrenceFor, TODO_TYPES } from '@/lib/todos'
import { clockFor } from '@/lib/clock-server'
import { setTaskTime } from '@/lib/task-time'
import { landedOps } from '@/lib/sync-ops'
import { versionOf } from '@/lib/sync-version'

const DATE = /^\d{4}-\d{2}-\d{2}$/
const day = (v: unknown) => (typeof v === 'string' && DATE.test(v) ? v : null)


/**
 * Every list the app shows, from one read of the graph.
 *
 * The screen sorts these into Inbox, Today, Upcoming and the rest for itself
 * (src/lib/todo-views.ts): moving a to-do between lists is then instant, and
 * the sidebar's counts cannot disagree with the list beside them.
 *
 * `tz` is the browser's zone — "today" is the user's, not the server's, and
 * prayer times are local solar times (see src/lib/clock.ts). `ask` names changes
 * the device sent without hearing back; those that landed come back in `landed`.
 */
export async function GET(request: Request) {
  const user = await getCurrentUser()
  if (!user) return unauthorized()

  // Before anything is read: see versionOf.
  const v = await versionOf(user.id)
  const query = new URL(request.url).searchParams
  const landed = await landedOps(user.id, query.get('ask')?.split(',').filter(Boolean).slice(0, 50) ?? [])
  const settings = await readSettings(user.id)
  const zone = zoneFor(query.get('tz'), settings.timeZone, settings.timeZoneOverride)
  const date = clockIn(zone).date

  const read = await Promise.all([getNodes(user.id, { types: TODO_TYPES }), getEdges(user.id)])
  const edges = read[1]

  // The five are to-dos with a time worked out for the day; the to-dos
  // themselves are made the first time they are wanted.
  const prayers = prayerTimesFor(settings, date, zone)
  let nodes = prayers.length ? await ensurePrayerTasks(user.id, read[0]) : read[0]

  // Once a day, what was finished over a month ago goes to the Archive (src/lib/archive.ts).
  // A failed sweep must never cost anyone their lists, so it is only logged.
  // Only forward: two devices a day apart would otherwise write it in turn, each making the other load again.
  if (!settings.archiveSweepDay || settings.archiveSweepDay < date) {
    try {
      const ids = planArchive({ nodes, edges, today: date, zone })
      if (ids.length) {
        const at = new Date().toISOString()
        await markArchived(user.id, ids, at)
        const gone = new Set(ids)
        nodes = nodes.map((n) => (gone.has(n.id) ? { ...n, properties: { ...(n.properties as Record<string, unknown>), archivedAt: at } } : n))
      }
      await writeSettings(user.id, { archiveSweepDay: date })
    } catch (e) {
      console.error('[archive] sweep failed', e)
    }
  }

  // The archive is left out of the lists and only counted: it is loaded when it is opened.
  const live = nodes.filter((n) => !isArchived(n))
  return Response.json({ v, user: user.id, landed, ...buildTodos({ date, nodes: live, edges, prayers }), archived: archivedOf(nodes).length, reminderPrefs: reminderPrefs(settings as unknown as Record<string, unknown>) })
}

/**
 * A new to-do, project or area, made by hand.
 *
 * Never queued for approval: that check is for what the assistant infers, and
 * here the user typed it themselves.
 *
 * Body: { kind?: 'todo' | 'project' | 'area', title, when?, evening?,
 *         someday?, deadline?, repeats?, tags?, order?, listId?, headingId?,
 *         areaId? }
 */
export async function POST(request: Request) {
  const user = await getCurrentUser()
  if (!user) return unauthorized()

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 300) : ''
  const kind = typeof body.kind === 'string' ? body.kind : 'todo'
  const order = typeof body.order === 'number' ? { order: body.order } : {}

  const tags = Array.isArray(body.tags) ? body.tags.filter((t): t is string => typeof t === 'string') : []

  if (kind === 'area') {
    const node = await createNode(user.id, 'Goal', { name: title, status: 'active', ...order })
    return Response.json({ ok: true, id: node.id })
  }

  if (kind === 'project') {
    const node = await createNode(user.id, 'Project', { name: title, status: 'active', ...(tags.length ? { tags } : {}), ...order })
    const area = typeof body.areaId === 'number' ? await getNodeById(user.id, body.areaId) : undefined
    if (area?.type === 'Goal') await createEdge(user.id, node.id, area.id, 'part-of')
    return Response.json({ ok: true, id: node.id })
  }

  if (!title) return Response.json({ error: 'A to-do needs a title' }, { status: 400 })

  // The user's day, not the server's (UTC), for a to-do given no day of its own.
  const today = (await clockFor(user.id, body.tz)).date
  const recurrence = recurrenceFor(body.repeats, day(body.when) ?? today, body.repeatDays)
  const node = await createNode(user.id, 'Task', {
        name: title,
        status: 'todo',
        priority: body.priority === 'high' || body.priority === 'low' ? body.priority : 'medium',
        estimatedMinutes: typeof body.minutes === 'number' && body.minutes > 0 ? Math.round(body.minutes) : DEFAULT_TASK_MINUTES,
        ...(typeof body.notes === 'string' && body.notes.trim() ? { notes: body.notes } : {}),
        ...(body.someday === true ? { someday: true } : day(body.when) ? { dueDate: day(body.when) } : {}),
        ...(body.evening === true ? { evening: true } : {}),
        ...(day(body.deadline) ? { deadline: day(body.deadline) } : {}),
        ...(tags.length ? { tags } : {}),
        ...(recurrence ? { recurrence } : {}),
        ...(typeof body.reminder === 'string' && /^\d{2}:\d{2}$/.test(body.reminder) ? { reminder: body.reminder } : {}),
        ...(typeof body.headingId === 'string' && body.headingId ? { headingId: body.headingId } : {}),
        ...(Array.isArray(body.checklist) && body.checklist.length ? { checklist: body.checklist } : {}),
        ...order,
      })

  // A time given while typing it in: placed on its day (today, if it had none).
  if (kind !== 'routine' && typeof body.time === 'string' && /^\d{2}:\d{2}$/.test(body.time) && body.someday !== true) {
    await setTaskTime(user.id, node.id, day(body.when) ?? today, { time: body.time, minutes: typeof body.minutes === 'number' ? body.minutes : null })
  }

  const list = typeof body.listId === 'number' ? await getNodeById(user.id, body.listId) : undefined
  if (list && (list.type === 'Project' || list.type === 'Goal')) {
    await createEdge(user.id, node.id, list.id, 'part-of')
  }

  return Response.json({ ok: true, id: node.id })
}
