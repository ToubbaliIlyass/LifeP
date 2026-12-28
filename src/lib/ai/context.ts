import { getNodes, getEdges } from '@/lib/graph/queries'
import { isArchived } from '@/lib/archive'
import { addDays } from '@/lib/date'
import { prayerTimesFor } from '@/lib/prayers'
import { readSettings } from '@/lib/settings'
import { buildTodos, TODO_TYPES, UPCOMING_DAYS, type Todo } from '@/lib/todos'
import { byDay, inDoneList, isPrayer, isToday } from '@/lib/todo-views'
import type { UserClock } from '@/lib/clock'

/*
 * What the assistant is shown of the app in every message: Today exactly as it
 * is on screen, the week ahead by date, every list, and the names of the rest
 * that is open. What it is not shown it adds again, so whatever is left out
 * here is said to be left out.
 */

// shortcut: names past this many are only counted, and found with searchNodes; raise it if long lists still get doubles.
const MAX_OTHERS = 200
const NOTE_CHARS = 90

const weekday = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long' })
const oneLine = (s: string, max: number) => {
  const flat = s.replace(/\s+/g, ' ').trim()
  return flat.length > max ? flat.slice(0, max) + '…' : flat
}

export async function buildContextSnapshot(userId: number, clock: UserClock, zone: string | null): Promise<string> {
  const [settings, all, edges] = await Promise.all([readSettings(userId), getNodes(userId, { types: TODO_TYPES }), getEdges(userId)])
  const today = clock.date
  const { todos, lists, events } = buildTodos({ date: today, nodes: all.filter((n) => !isArchived(n)), edges, prayers: prayerTimesFor(settings, today, zone) })
  const open = todos.filter((t) => !t.done && !inDoneList(t, lists))
  const title = new Map(lists.map((l) => [l.id, oneLine(l.title, 80)]))

  const row = (t: Todo, notes = false) => {
    const facts = [
      t.time ?? (t.evening ? 'this evening' : null),
      t.listId !== null ? `in ${title.get(t.listId)}` : null,
      t.repeats ? `repeats ${t.repeats}` : null,
      t.when && t.when < today ? `since ${t.when}` : null,
      t.deadline ? `deadline ${t.deadline}` : null,
    ].filter(Boolean)
    return `  ${t.id} · ${oneLine(t.title, 120)}${facts.length ? ` (${facts.join(', ')})` : ''}${notes && t.notes ? ` -- ${oneLine(t.notes, NOTE_CHARS)}` : ''}`
  }
  const eventRow = (e: (typeof events)[number]) =>
    `  ${e.id} · ${e.time ?? 'all day'} ${oneLine(e.title, 120)} (Event${e.frequency !== 'once' ? `, repeats ${e.frequency}` : ''}${e.status ? `, ${e.status}` : ''})`

  const onToday = open.filter((t) => isToday(t, today, lists)).sort(byDay)
  const mine = onToday.filter((t) => !isPrayer(t))
  const prayers = onToday.filter(isPrayer)
  const doneToday = todos.filter((t) => t.done && !isPrayer(t) && t.when === today)
  const shown = new Set(onToday.map((t) => t.id))

  const lines = ['## Graph snapshot', `**On Today now (${weekday(today)} ${today}): ${mine.length} to-dos**`]
  lines.push(...events.filter((e) => e.date === today).map(eventRow), ...mine.map((t) => row(t, true)))
  if (prayers.length) lines.push(`  Prayers still to pray (timed by Settings; never move or skip one): ${prayers.map((t) => `${t.id} · ${t.title} ${t.time}`).join(', ')}`)
  if (doneToday.length) lines.push(`  Already done today: ${doneToday.map((t) => `${t.id} · ${oneLine(t.title, 80)}`).join(', ')}`)

  lines.push('', '**The next days**')
  for (let i = 1; i <= UPCOMING_DAYS; i++) {
    const day = addDays(today, i)
    const due = open.filter((t) => !shown.has(t.id) && !t.someday && (t.when ?? t.deadline) === day).sort(byDay)
    for (const t of due) shown.add(t.id)
    const rows = [...events.filter((e) => e.date === day).map(eventRow), ...due.map((t) => row(t))]
    // Every day is named, empty or not: the model gets "Thursday" wrong when it works out the date itself.
    lines.push(`${i === 1 ? 'Tomorrow, ' : ''}${weekday(day)} ${day}:${rows.length ? '' : ' nothing dated'}`, ...rows)
  }

  const live = lists.filter((l) => !l.done)
  if (live.length) {
    lines.push('', '**Lists** (area = Goal, project = Project)')
    for (const l of live) lines.push(`  ${l.id} · ${title.get(l.id)} (${l.kind}${l.areaId !== null ? ` in ${title.get(l.areaId)}` : ''}${l.deadline ? `, due ${l.deadline}` : ''})`)
  }

  const later = events.filter((e) => e.date > addDays(today, UPCOMING_DAYS))
  // Newest first, so that what is cut is what was left longest; then by list, which is said once.
  const rest = open.filter((t) => !shown.has(t.id) && !isPrayer(t)).sort((a, b) => b.id - a.id)
  if (rest.length || later.length) lines.push('', '**Everything else that is open**')
  const byList = new Map<number | null, Todo[]>()
  for (const t of rest.slice(0, MAX_OTHERS)) byList.set(t.listId, [...(byList.get(t.listId) ?? []), t])
  for (const [listId, ts] of byList) {
    lines.push(`${listId === null ? 'In no list' : title.get(listId)}: ` + ts.map((t) => {
      const day = t.someday ? 'someday' : t.when ?? (t.deadline ? `deadline ${t.deadline}` : null)
      return `${t.id} · ${oneLine(t.title, 80)}${day ? ` (${day})` : ''}`
    }).join(' | '))
  }
  if (later.length) lines.push(`Events later on: ${later.slice(0, 20).map((e) => `${e.id} · ${oneLine(e.title, 80)} (${e.date})`).join(' | ')}`)
  if (rest.length > MAX_OTHERS) lines.push(`_Not shown: ${rest.length - MAX_OTHERS} more open to-dos. Use searchNodes before adding something that may be among them._`)

  return '\n\n' + lines.join('\n')
}
