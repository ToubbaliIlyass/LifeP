import { applyReminderChanges } from '@/lib/reminders'
import { nowFor } from '@/lib/reminders-server'
import { getCurrentUser, unauthorized } from '@/lib/auth/getCurrentUser'
import { getNodeById, patchNode } from '@/lib/graph/queries'
import { relink } from '@/lib/graph/relink'
import { doneDatesOf, prayerKeyOf, withPrayerDone } from '@/lib/prayers'
import { blockStartFor, forgetDone, recordDone, seriesOf } from '@/lib/availability'
import { clockFor } from '@/lib/clock-server'
import { recurrenceFor } from '@/lib/todos'
import { setTaskStatus } from '@/lib/tasks'
import { hasSlotOn, moveTaskTime, setTaskTime } from '@/lib/task-time'
import { isAreaColor, isAreaIcon } from '@/lib/area-style'

const DATE = /^\d{4}-\d{2}-\d{2}$/
/** A date, null to clear it, or undefined when the field was not sent or is not one. */
const day = (v: unknown) => (v === null ? null : typeof v === 'string' && DATE.test(v) ? v : undefined)


function put(props: Record<string, unknown>, key: string, value: unknown) {
  if (value === null || value === '' || value === false) delete props[key]
  else props[key] = value
}

/**
 * Changes a to-do or a list, in the screen's words.
 *
 * The screen speaks of a title, a day, a deadline, a list; each node type
 * keeps those under its own field names (src/lib/todos.ts reads them out,
 * this writes them back). Only the fields sent are touched.
 *
 * Body, all optional: { title, notes, when, evening, someday, deadline,
 *   repeats, repeatDays, reminder, time, minutes, tags, checklist, sessions, order, listId, headingId,
 *   headings, areaId, done, at } — `at` is the moment it was ticked, when that is not now.
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getCurrentUser()
  if (!user) return unauthorized()
  const id = parseInt((await params).id, 10)
  if (isNaN(id)) return Response.json({ error: 'Invalid id' }, { status: 400 })

  const node = await getNodeById(user.id, id)
  if (!node || !['Task', 'Project', 'Goal'].includes(node.type)) {
    return Response.json({ error: 'Not found' }, { status: 404 })
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const props = { ...(node.properties as Record<string, unknown>) }
  // The user's day, not the server's: in UTC it is still yesterday for an hour after a Casablanca midnight.
  const clock = await clockFor(user.id, body.tz)
  // One of the five: ticked, noted and tagged like any to-do, but its day, its
  // time and its repeating are the app's to work out, not something to edit.
  const prayer = node.type === 'Task' ? prayerKeyOf(props) : null
  if (prayer) for (const k of ['title', 'when', 'evening', 'someday', 'deadline', 'repeats', 'repeatDays', 'time', 'minutes', 'checklist']) delete body[k]
  const dayBefore = typeof props.dueDate === 'string' ? props.dueDate : null
  const isList = node.type === 'Project' || node.type === 'Goal'

  if (typeof body.title === 'string') props.name = body.title.trim().slice(0, 300)
  if (typeof body.notes === 'string') put(props, isList ? 'description' : 'notes', body.notes)
  if (typeof body.order === 'number') props.order = body.order
  // Not an area: one that was a project keeps its tags stored, untouched.
  if (Array.isArray(body.tags) && node.type !== 'Goal') {
    const tags = body.tags.filter((t): t is string => typeof t === 'string' && !!t.trim())
    put(props, 'tags', tags.length ? tags : null)
  }

  // A to-do: when it reminds you. See src/lib/reminders.ts.
  if (node.type === 'Task') applyReminderChanges(props, body, await nowFor(user.id, body))

  if (isList) {
    // A project's headings, whole: the screen sends the list as it now stands.
    if (node.type === 'Project' && Array.isArray(body.headings)) {
      const headings = body.headings.flatMap((h) => {
        const item = (h ?? {}) as Record<string, unknown>
        if (typeof item.id !== 'string' || typeof item.title !== 'string') return []
        return [{ id: item.id, title: item.title.slice(0, 200), ...(typeof item.note === 'string' ? { note: item.note.slice(0, 5000) } : {}) }]
      })
      put(props, 'headings', headings.length ? headings : null)
    }
    const deadline = day(body.deadline)
    if (deadline !== undefined) put(props, node.type === 'Goal' ? 'targetDate' : 'dueDate', deadline)
    // Kept off Today: the list's own to-dos still show when it is opened.
    if (typeof body.hideFromToday === 'boolean') put(props, 'hideFromToday', body.hideFromToday)
    // An area's icon and colour: one of the fixed set, or null for the default.
    if (body.icon === null || isAreaIcon(body.icon)) put(props, 'icon', body.icon)
    if (body.color === null || isAreaColor(body.color)) put(props, 'color', body.color)
    if (typeof body.done === 'boolean') {
      props.status = body.done ? 'completed' : 'active'
      put(props, 'completedAt', body.done ? new Date().toISOString() : null)
    }
  } else if (node.type === 'Task') {
    // A day and "someday" are answers to the same question, so each clears
    // the other — and a to-do parked for someday is no longer the planner's.
    const when = day(body.when)
    if (when !== undefined) {
      put(props, 'dueDate', when)
      if (when) delete props.someday
    }
    if (body.someday === true) {
      props.someday = true
      delete props.dueDate
      delete props.evening
    } else if (body.someday === false) {
      delete props.someday
    }
    if (typeof body.evening === 'boolean') put(props, 'evening', body.evening)
    if ('priority' in body) props.priority = body.priority === 'high' || body.priority === 'low' ? body.priority : 'medium'
    const deadline = day(body.deadline)
    if (deadline !== undefined) put(props, 'deadline', deadline)
    if (Array.isArray(body.checklist)) put(props, 'checklist', body.checklist.length ? body.checklist : null)
    // A heading belongs to one project, so leaving the project leaves it too.
    if ('headingId' in body) put(props, 'headingId', typeof body.headingId === 'string' ? body.headingId : null)
    else if ('listId' in body) delete props.headingId
    // Read after `when`, so "every Thursday" follows the day just chosen.
    // A time is a time on a day: given one with no day yet, it is for today.
    const time = body.time === null ? null : typeof body.time === 'string' && /^\d{2}:\d{2}$/.test(body.time) ? body.time : undefined
    if (time && typeof props.dueDate !== 'string') { props.dueDate = clock.date; delete props.someday }
    if (typeof body.minutes === 'number' && body.minutes > 0) props.estimatedMinutes = Math.min(Math.round(body.minutes), 8 * 60)
    if ('repeats' in body) {
      put(props, 'recurrence', recurrenceFor(body.repeats, typeof props.dueDate === 'string' ? props.dueDate : clock.date, body.repeatDays))
    }
  }

  const written = await patchNode(user.id, node, props)

  // The clock, after the day is settled: a moved day takes its time along.
  if (node.type === 'Task') {
    const dayNow = typeof props.dueDate === 'string' ? props.dueDate : null
    const moved = day(body.when) !== undefined || body.someday === true
    if (moved) await moveTaskTime(user.id, id, dayBefore, dayNow, clock.date)
    const time = body.time === null ? null : typeof body.time === 'string' && /^\d{2}:\d{2}$/.test(body.time) ? body.time : undefined
    // The time on screen may be today's slot on an overdue or undated to-do: that is the one edited. A time
    // newly given to an overdue one is today's too, since on a day gone by it would never be seen or ring.
    const onToday = !moved && dayNow !== clock.date
      && ((!!time && !!dayNow && dayNow < clock.date) || await hasSlotOn(user.id, id, clock.date))
    const on = onToday ? clock.date : dayNow
    if (on && (time !== undefined || typeof body.minutes === 'number')) {
      await setTaskTime(user.id, id, on, { time, minutes: typeof body.minutes === 'number' ? body.minutes : (props.estimatedMinutes as number | undefined) ?? null })
    }
  }

  if ('listId' in body && !isList) {
    const ok = await relink(user.id, id, typeof body.listId === 'number' ? body.listId : null, ['Project', 'Goal'])
    if (!ok) return Response.json({ error: 'List not found' }, { status: 404 })
  }
  if ('areaId' in body && node.type === 'Project') {
    const ok = await relink(user.id, id, typeof body.areaId === 'number' ? body.areaId : null, ['Goal'])
    if (!ok) return Response.json({ error: 'Area not found' }, { status: 404 })
  }

  // Done goes last and through the one place that knows what it entails: the
  // timestamp, and a repeating to-do handing off to its next occurrence.
  // A prayer is the exception: it never finishes, it is prayed on a day.
  let spawned: { id: number } | null = null
  if (node.type === 'Task' && typeof body.done === 'boolean') {
    let wasDone: boolean
    // Ticked offline, it may arrive much later: it was done when it was ticked.
    const at = typeof body.at === 'string' ? Date.parse(body.at) : NaN
    const then = at <= Date.now() && at > Date.now() - 30 * 86_400_000 ? new Date(at) : new Date()
    const ticked = await clockFor(user.id, body.tz, then)
    if (prayer) {
      wasDone = doneDatesOf(props).includes(ticked.date)
      props.doneDates = withPrayerDone(props, ticked.date, body.done)
      await patchNode(user.id, written, props)
    } else {
      const change = await setTaskStatus(user.id, id, body.done ? 'done' : 'todo', clock.date)
      spawned = change?.spawned ?? null
      if (change && body.done && change.previous !== 'done') await patchNode(user.id, change.task, { ...(change.task.properties as Record<string, unknown>), completedAt: then.toISOString() })
      wasDone = change?.previous === 'done'
      if (!change) wasDone = body.done
    }
    // When it actually got done is what the planner learns from, and what
    // the to-do's rhythm shows — see recordDone.
    if (body.done !== wasDone) {
      const tick = { itemType: 'Task', itemId: seriesOf(node), sourceId: id, date: ticked.date }
      if (body.done) {
        await recordDone(user.id, {
          ...tick,
          name: typeof props.name === 'string' ? props.name : `Task #${id}`,
          minute: ticked.minutes,
          // Today's slot if it had one, else its own day's.
          plannedMinute: prayer ? null : await blockStartFor(user.id, id, ticked.date)
            ?? (typeof props.dueDate === 'string' ? await blockStartFor(user.id, id, props.dueDate) : null),
        })
      } else {
        await forgetDone(user.id, tick)
      }
    }
  }

  return Response.json({ ok: true, spawned })
}
