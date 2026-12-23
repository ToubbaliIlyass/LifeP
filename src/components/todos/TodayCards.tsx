'use client'

import { useEffect, useRef, useState } from 'react'
import { CatchUp } from '@/components/todos/CatchUp'
import { CheckIn } from '@/components/todos/CheckIn'
import { WeekReflection } from '@/components/todos/WeekReflection'
import { NowLine } from '@/components/todos/NowLine'
import { useTodos } from '@/components/todos/TodosProvider'
import { HelpCard } from '@/components/tuck/HelpCard'
import { startListening } from '@/components/today/TodayAssistant'
import { toastTip } from '@/lib/toast'
import { EMPTY_TIP_STATE, chooseTip, type TipState } from '@/lib/tips'
import { safeGet, safeSet } from '@/lib/storage'
import { awayKey, pickTodayCard } from '@/lib/today-card'
import { dayFacts } from '@/lib/tuck/mood'
import { wallNow } from '@/lib/wallclock'
import { byDay, inDoneList, isToday } from '@/lib/todo-views'
import type { NowItem } from '@/lib/now-line'
import type { Todo } from '@/lib/todos'

/** Brings a thing on today's list to the middle of the screen, and tints its row for a moment. */
function showInList({ kind, id }: NowItem) {
  const row = document.querySelector<HTMLElement>(`[data-${kind}-id="${id}"]`)
  if (!row) return
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  row.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' })
  // The browser's own animation, not a class: the row's classes are React's to write.
  const tint = 'color-mix(in oklab, var(--primary) 28%, transparent)'
  row.animate([{ backgroundColor: tint }, { backgroundColor: tint, offset: 0.6 }, {}], { duration: 1600 })
}

/**
 * The top of Today is one slot: a message from Tuck (src/lib/today-card.ts
 * picks which) when there is one, otherwise the now line: the time, what is on
 * and what is next. Never a stack, so the list is in view on the first phone
 * screen. The timetable has that line itself, so there it is not repeated.
 */
export function TodayCards({ date, timetable = false, shows = () => true }: {
  date: string
  timetable?: boolean
  /** Whether the list below shows a to-do, when it is filtered by a tag: the now line names nothing that is not there. */
  shows?: (t: Todo) => boolean
}) {
  const { ready, todos, lists, events, date: listDate } = useTodos()
  const [now, setNow] = useState(() => wallNow())
  // Put-away is remembered on this device, so it is read after mount, once
  // the server and the first client render agree.
  const [mounted, setMounted] = useState(false)
  const [, bump] = useState(0)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read after mount, so server and first client render agree
    setMounted(true)
    // Looked at often, and when the app comes back to the screen, so the time shown is never
    // a minute behind; drawn again only when the minute changes.
    const tick = () => setNow((was) => {
      const is = wallNow()
      return Math.floor(is.getTime() / 60_000) === Math.floor(was.getTime() / 60_000) ? was : is
    })
    const id = setInterval(tick, 5_000)
    document.addEventListener('visibilitychange', tick)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', tick) }
  }, [])

  const away = (key: string) => safeGet('local', key) === '1'
  const putAway = (key: string) => { safeSet('local', key, '1'); bump((n) => n + 1) }

  const card = mounted && ready
    ? pickTodayCard({ now, todos, lists, events, date, away })
    : null

  // One visit to Today is counted once, when the data is in. A tip may show, rarely, as a toast (src/lib/tips.ts).
  const counted = useRef(false)
  useEffect(() => {
    if (!mounted || !ready || counted.current) return
    counted.current = true
    let prev: TipState = EMPTY_TIP_STATE
    try { prev = { ...EMPTY_TIP_STATE, ...JSON.parse(safeGet('local', 'acture-tips') ?? '{}') } } catch { /* a fresh count */ }
    const touch = window.matchMedia('(pointer: coarse)').matches
    const installed = window.matchMedia('(display-mode: standalone)').matches
    const next = chooseTip(prev, { todos, lists, events: events.length, touch, installed }, Math.random, !card)
    safeSet('local', 'acture-tips', JSON.stringify(next.state))
    const tip = next.tip
    if (tip) {
      const a = tip.action
      toastTip(tip, a && { label: a.label, run: () => { if (a.kind === 'listen') startListening(); else window.location.hash = a.to } })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per visit, with what the data was when it arrived
  }, [mounted, ready])

  // One slot: Tuck, when there is something to say; otherwise where the day is. Never stacked.
  return (
    <>
      {card?.kind === 'catch-up' && <CatchUp date={date} onAway={() => putAway(awayKey.catchUp(date))} />}
      {card?.kind === 'week' && <WeekReflection date={date} onAway={() => putAway(awayKey.week(card.sunday))} />}
      {card?.kind === 'check-in' && <CheckIn date={date} onAway={() => putAway(awayKey.checkIn(date))} />}
      {card?.kind === 'help' && (
        <HelpCard mood={card.mood} level={dayFacts({ now, todos, lists, events }).level} onAway={() => putAway(awayKey.help(date, card.mood.key))} />
      )}
      {mounted && !card && !timetable && (
        <NowLine
          now={now.getHours() * 60 + now.getMinutes()}
          todos={todos.filter((t) => shows(t) && !inDoneList(t, lists) && isToday(t, listDate, lists)).sort(byDay)}
          events={events.filter((e) => e.date === listDate)}
          onTap={showInList}
          title="Show it in the list"
          className="mb-2"
        />
      )}
    </>
  )
}
