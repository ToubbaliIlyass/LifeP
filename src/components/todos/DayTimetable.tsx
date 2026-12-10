'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, MapPin, Moon } from 'lucide-react'
import type { DayEvent, Todo } from '@/lib/todos'
import { DEFAULT_MINUTES, SNAP, hoursFor, layout, timeAt, toClock } from '@/lib/timetable'
import { toMinutes } from '@/lib/schedule'
import { wallNow } from '@/lib/wallclock'
import { TodoCheck } from './parts'

/**
 * Today as a day on the clock: events, timed to-dos and the prayers as blocks
 * on an hour grid, and what has no time yet in a tray above it.
 *
 * A to-do gets a time by being put on the grid: dragged there with a mouse,
 * or, on a phone, tapped in the tray and then tapped on the hour. Dragged
 * back to the tray it loses its time. Events and prayers stay where they are:
 * a prayer's time is worked out each day, and an event's is changed in its
 * editor, where a repeating one changes every time it comes round.
 *
 * The geometry is src/lib/timetable.ts; this file draws it and handles the hands.
 */

/** How tall an hour is drawn. */
const HOUR_PX = 64
/** The shortest a block is drawn, in pixels, so a five-minute thing can still be read and tapped. */
const MIN_PX = 26
const MIN_SPAN = (MIN_PX / HOUR_PX) * 60
/** How long a prayer is drawn when it has no length of its own. */
const PRAYER_MINUTES = 15
/** The longest a to-do can be stretched to (as the route keeps it) and the shortest. */
const MAX_MINUTES = 8 * 60
const MIN_MINUTES = SNAP
/** The mouse has to move this far before a press becomes a drag, so a click stays a click. */
const DRAG_PX = 5

type Block =
  | { kind: 'todo'; key: string; todo: Todo; start: number; end: number }
  | { kind: 'event'; key: string; event: DayEvent; start: number; end: number }

interface Drag {
  todo: Todo
  /** Where the pointer is, and where on the thing it was grabbed. */
  x: number
  y: number
  offX: number
  offY: number
  w: number
  /** What it is over: the grid at a time, the tray, or nothing. */
  time: string | null
  tray: boolean
}

interface Props {
  todos: Todo[]
  events: DayEvent[]
  ready: boolean
  sel: number | null
  openId: number | null
  /** The open to-do's editor, as the list draws it. */
  renderOpen: (t: Todo) => ReactNode
  onOpen: (t: Todo) => void
  onOpenEvent: (e: DayEvent, rect: DOMRect) => void
  onAttended: (e: DayEvent) => void
  /** A new to-do started at a time, from a tap on an empty part of the hours. */
  onAdd: (time: string) => void
  /** A cancelled event put back on the day. */
  onRestore: (e: DayEvent) => void
  onToggle: (t: Todo) => void
  onPlace: (t: Todo, time: string | null) => void
  /** A block stretched from its top or bottom edge: its new start and length. */
  onResize: (t: Todo, time: string, minutes: number) => void
}

const STATUS = { attended: 'went', cancelled: 'cancelled', missed: 'didn’t go' } as const

/** While an edge is held, the whole page shows the resize cursor and selects no text; null lets go. */
function holdPage(cursor: string | null) {
  document.body.style.userSelect = cursor ? 'none' : ''
  document.body.style.cursor = cursor ?? ''
}

/** A block's top or bottom edge, which stretches it (DayTimetable's `grab`). The bottom one has a grip. */
function Edge({ edge, held = false, onGrab }: { edge: 'start' | 'end'; held?: boolean; onGrab: (e: React.PointerEvent<HTMLElement>) => void }) {
  return (
    <div
      data-resize={edge}
      aria-hidden
      onPointerDown={onGrab}
      onClick={(e) => e.stopPropagation()}
      className={`absolute left-0 right-0 z-10 flex cursor-ns-resize touch-none justify-center ${edge === 'start' ? 'top-0 h-[7px]' : 'bottom-0 h-[9px] max-md:h-3.5 items-end pb-[2px]'}`}
    >
      {edge === 'end' && <span className={`h-[3px] w-6 rounded-full bg-foreground/40 transition-opacity md:opacity-0 md:group-hover/blk:opacity-100 ${held ? 'md:opacity-100' : ''}`} />}
    </div>
  )
}

/** The nearest ancestor that scrolls, so a drag near the edge can move the page. */
function scrollerOf(el: HTMLElement | null): HTMLElement | null {
  for (let n = el?.parentElement; n; n = n.parentElement) {
    const o = getComputedStyle(n).overflowY
    if ((o === 'auto' || o === 'scroll') && n.scrollHeight > n.clientHeight) return n
  }
  return null
}

/** The pane the page scrolls in (scrolling now or not): the room around the column is measured against it. */
function paneOf(el: HTMLElement | null): HTMLElement | null {
  for (let n = el?.parentElement; n; n = n.parentElement) {
    const o = getComputedStyle(n).overflowY
    if (o === 'auto' || o === 'scroll') return n
  }
  return null
}

/** The least room left of the column for the tray to move out beside the hours, and its widest. */
const SIDE_MIN = 250, SIDE_MAX = 300, SIDE_GAP = 32
/** A timetable at least this wide (the panel stretched) keeps the tray beside the hours, inside it. */
const INSIDE_MIN = 860
/** The least the hours shrink to: below this the panel scrolls instead. */
const FIT_MIN = 240

export function DayTimetable({ todos, events, ready, sel, openId, renderOpen, onOpen, onOpenEvent, onAttended, onRestore, onAdd, onToggle, onPlace, onResize }: Props) {
  const grid = useRef<HTMLDivElement>(null)
  const tray = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  /**
   * With the panel compact on a wide screen, the empty space left of the
   * column takes the tray, so the hours start at the top and the to-dos
   * without a time stay beside them: its width, or null where it stays above.
   */
  const [side, setSide] = useState<number | null>(null)
  /** No room outside, but the timetable itself is wide: the tray is its first column. */
  const [inside, setInside] = useState(false)
  const beside = side !== null || inside
  const nowLine = useRef<HTMLDivElement>(null)
  const [now, setNow] = useState<number | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  /** On a phone: the to-do picked in the tray, waiting for an hour to be tapped. */
  const [picked, setPlacing] = useState<Todo | null>(null)
  /** A block being stretched: where it starts and ends while the edge is held. */
  const [stretch, setStretch] = useState<{ id: number; start: number; end: number } | null>(null)
  const pointer = useRef<string>('mouse')
  /** With a mouse over an empty part of the hours: the time a click there would start a to-do at. */
  const [hover, setHover] = useState<string | null>(null)
  /** Whether a to-do was open when the press began: that click only closes it. */
  const openAtPress = useRef(false)
  const justDragged = useRef(false)

  const hours = useRef<HTMLDivElement>(null)
  /** How tall the hours may be to fill the panel without it scrolling; until measured, the class's guess. */
  const [fit, setFit] = useState<number | null>(null)
  useEffect(() => {
    const el = root.current, pane = paneOf(el)
    if (!el || !pane) return
    const measure = () => {
      const box = el.getBoundingClientRect()
      const room = box.left - pane.getBoundingClientRect().left - SIDE_GAP
      const out = room >= SIDE_MIN
      setSide(out ? Math.min(SIDE_MAX, Math.floor(room - 16)) : null)
      setInside(!out && box.width >= INSIDE_MIN)
      // The hours take what the panel has left, so the panel itself does not scroll: only they do.
      // The page around them stretches to the panel's height, so what it needs is measured: the
      // bottom of whatever sits lowest in it, plus its padding, plus what follows it in the panel
      // (on a phone, Tuck's bar along the bottom).
      const h = hours.current, wrap = el.parentElement
      if (h && wrap) {
        const lowest = Math.max(...Array.from(wrap.children, (c) => c.getBoundingClientRect().bottom + parseFloat(getComputedStyle(c).marginBottom)))
        const after = Array.from(pane.children)
          .filter((c) => c !== wrap && !['absolute', 'fixed'].includes(getComputedStyle(c).position))
          .reduce((sum, c) => sum + c.getBoundingClientRect().height, 0)
        const needs = lowest + parseFloat(getComputedStyle(wrap).paddingBottom) + after
        setFit(Math.max(FIT_MIN, Math.floor(h.clientHeight + pane.getBoundingClientRect().bottom - needs)))
      }
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(pane)
    ro.observe(el)
    // Something else on the page growing (a card from Tuck above) takes from the hours too.
    for (const c of [...(el.parentElement?.children ?? []), ...pane.children]) ro.observe(c)
    return () => ro.disconnect()
  }, [])

  // The clock, in the zone the app runs in; only once loaded, so the server's clock is never drawn.
  useEffect(() => {
    if (!ready) return
    // To the second, so the line glides down the hours as the day goes rather than jumping once a minute.
    const tick = () => { const d = wallNow(); setNow(d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60) }
    tick()
    const id = window.setInterval(tick, 15_000)
    return () => window.clearInterval(id)
  }, [ready])

  // The hours scroll on their own, under the tray, so what has no time yet stays in reach of any hour.
  // Opening on the timetable shows where the day is: now, a third of the way down.
  const scrolled = useRef(false)
  useEffect(() => {
    if (scrolled.current || now === null || !hours.current || !nowLine.current) return
    scrolled.current = true
    // A third of the way down the part of the hours that is on screen: the panel can run past the
    // bottom of the window (below Tuck's card), and a line placed there would never be seen.
    const box = hours.current.getBoundingClientRect()
    const seen = Math.max(120, Math.min(box.bottom, window.innerHeight) - Math.max(box.top, 0))
    hours.current.scrollTop = nowLine.current.offsetTop - seen / 3
    // Late in the day the hours can scroll no further and the line is still below the window:
    // then the page moves too, just far enough to bring it up to about two thirds of the way down.
    const lineY = nowLine.current.getBoundingClientRect().top
    const page = scrollerOf(hours.current)
    const limit = window.innerHeight - 140
    if (page && lineY > limit) page.scrollTop += lineY - window.innerHeight * 0.62
  }, [now])

  // A to-do that got a time (or was ticked, or deleted) meanwhile is no longer waiting for one.
  const placing = picked && todos.some((t) => t.id === picked.id && !t.time && !t.done) ? picked : null

  const blocks: Block[] = []
  for (const t of todos) {
    if (!t.time) continue
    const start = toMinutes(t.time)
    const end = start + (t.minutes ?? (t.prayerKey ? PRAYER_MINUTES : DEFAULT_MINUTES))
    const held = stretch?.id === t.id ? stretch : null
    blocks.push({ kind: 'todo', key: `t${t.id}`, todo: t, start: held?.start ?? start, end: held?.end ?? end })
  }
  for (const e of events) {
    // A cancelled one leaves the hours: its time is free again, and the planner already treats it so.
    if (!e.time || e.status === 'cancelled') continue
    const start = toMinutes(e.time)
    blocks.push({ kind: 'event', key: `e${e.id}:${e.date}`, event: e, start, end: Math.min(24 * 60, start + e.minutes) })
  }
  const laid = layout(blocks, MIN_SPAN)
  const { from, to } = hoursFor(blocks)
  const untimed = todos.filter((t) => !t.time)
  const allDay = events.filter((e) => !e.time && !e.status)
  const cancelled = events.filter((e) => e.status === 'cancelled')
  const y = (minutes: number) => ((minutes - from * 60) / 60) * HOUR_PX
  const open = openId !== null ? todos.find((t) => t.id === openId) : undefined

  // ── Dragging, with a mouse or a pen ──────────────────────────────────
  function press(e: React.PointerEvent<HTMLElement>, t: Todo) {
    pointer.current = e.pointerType
    // A finger scrolls the page; on a phone a to-do is placed by tapping (below).
    if (e.pointerType === 'touch' || e.button !== 0 || t.prayerKey || t.done) return
    if ((e.target as HTMLElement).closest('button,[data-resize]')) return
    const r = e.currentTarget.getBoundingClientRect()
    const start = { x: e.clientX, y: e.clientY }
    const offX = e.clientX - r.left
    const offY = e.clientY - r.top
    const scroller = scrollerOf(grid.current)
    let moving = false
    let last = { x: e.clientX, y: e.clientY }
    let frame = 0
    /** When the pointer came into an edge band: the page only moves once it rests there, not as it passes through. */
    let bandSince = 0

    const over = (x: number, py: number): Pick<Drag, 'time' | 'tray'> => {
      const g = grid.current?.getBoundingClientRect()
      const tr = tray.current?.getBoundingClientRect()
      if (tr && x >= tr.left && x <= tr.right && py >= tr.top && py <= tr.bottom) return { time: null, tray: true }
      if (g && x >= g.left - 48 && x <= g.right && py >= g.top - 8 && py <= g.bottom + 8) {
        // The block's top is where it starts: the point grabbed is carried, not the pointer's own spot.
        return { time: timeAt(py - offY - g.top, HOUR_PX, from), tray: false }
      }
      return { time: null, tray: false }
    }
    const draw = () => setDrag({ todo: t, x: last.x, y: last.y, offX, offY, w: r.width, ...over(last.x, last.y) })
    // Near the top or bottom of the page, the page moves under the drag, so any hour can be reached.
    const edge = () => {
      if (!moving) return
      // Only in a band just inside the hours' own edges: above them is the tray, where nothing should move.
      const box = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight }
      const band = last.y >= box.top && last.y < box.top + 48 ? -12 : last.y > box.bottom - 48 && last.y <= box.bottom + 40 ? 12 : 0
      if (!band) bandSince = 0
      else if (!bandSince) bandSince = performance.now()
      const step = band && performance.now() - bandSince > 250 ? band : 0
      if (step) { if (scroller) scroller.scrollTop += step; else window.scrollBy(0, step); draw() }
      frame = requestAnimationFrame(edge)
    }
    const move = (ev: PointerEvent) => {
      last = { x: ev.clientX, y: ev.clientY }
      if (!moving) {
        if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < DRAG_PX) return
        moving = true
        document.body.style.userSelect = 'none'
        frame = requestAnimationFrame(edge)
      }
      draw()
    }
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      cancelAnimationFrame(frame)
      document.body.style.userSelect = ''
      if (!moving) return
      // The click that follows a drag is not a click.
      justDragged.current = true
      window.setTimeout(() => { justDragged.current = false }, 0)
      const at = ev.type === 'pointerup' ? over(ev.clientX, ev.clientY) : { time: null, tray: false }
      setDrag(null)
      if (at.time && at.time !== t.time) onPlace(t, at.time)
      else if (at.tray && t.time) onPlace(t, null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  // ── Stretching, from the top or bottom edge ──────────────────────────
  /*
   * The bottom edge changes how long it takes; the top edge changes when it
   * starts and keeps its end. Both follow the pointer to the quarter hour
   * (mouse, pen or finger: the edge takes the touch, not the page), and
   * letting go is one change, which also agrees to a time the planner chose.
   */
  function grab(e: React.PointerEvent<HTMLElement>, t: Todo, edge: 'start' | 'end', start: number, end: number) {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    const y0 = e.clientY
    let cur = { start, end }
    const move = (ev: PointerEvent) => {
      const d = Math.round((((ev.clientY - y0) / HOUR_PX) * 60) / SNAP) * SNAP
      cur = edge === 'end'
        ? { start, end: Math.max(start + MIN_MINUTES, Math.min(end + d, start + MAX_MINUTES, 24 * 60)) }
        : { start: Math.min(end - MIN_MINUTES, Math.max(start + d, end - MAX_MINUTES, 0)), end }
      setStretch({ id: t.id, ...cur })
    }
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      holdPage(null)
      justDragged.current = true
      window.setTimeout(() => { justDragged.current = false }, 0)
      setStretch(null)
      if (ev.type === 'pointerup' && (cur.start !== start || cur.end !== end)) onResize(t, toClock(cur.start), cur.end - cur.start)
    }
    holdPage('ns-resize')
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  // ── Tapping ──────────────────────────────────────────────────────────
  function tapTray(t: Todo) {
    if (justDragged.current) return
    // A finger picks it up to be placed; a mouse opens it (and drags it to place it).
    if (pointer.current === 'touch' && !t.prayerKey && !t.done) setPlacing(placing?.id === t.id ? null : t)
    else if (!t.prayerKey) onOpen(t)
  }
  function tapGrid(e: React.MouseEvent<HTMLDivElement>) {
    if (!grid.current) return
    // The tap is where it starts, to the quarter hour.
    const at = timeAt(e.clientY - grid.current.getBoundingClientRect().top, HOUR_PX, from)
    if (placing) { onPlace(placing, at); setPlacing(null); return }
    // On an empty part of the hours, a new to-do at that time: not on a block, not the end of a drag,
    // and not the click that closes an open to-do.
    if (justDragged.current || openAtPress.current || (e.target as Element).closest('[data-block]')) return
    setHover(null)
    onAdd(at)
  }
  function hoverGrid(e: React.PointerEvent<HTMLDivElement>) {
    if (e.pointerType !== 'mouse' || !grid.current || drag || stretch || placing || (e.target as Element).closest('[data-block]')) { setHover(null); return }
    setHover(timeAt(e.clientY - grid.current.getBoundingClientRect().top, HOUR_PX, from))
  }

  const minutesLabel = (a: number, b: number) => `${toClock(a)}–${toClock(b)}`

  // ── Where the day is ─────────────────────────────────────────────────
  /** What is on now, and what comes next: to-dos not yet done and events not yet settled. */
  const pending = (b: Block) => (b.kind === 'todo' ? !b.todo.done : !b.event.status)
  const nameOf = (b: Block) => (b.kind === 'todo' ? b.todo.title || 'New to-do' : b.event.title)
  const current = now === null ? undefined : laid.filter((b) => pending(b) && b.start <= now && now < b.end).sort((a, b) => a.end - b.end)[0]
  const next = now === null ? undefined : laid.filter((b) => pending(b) && b.start > now).sort((a, b) => a.start - b.start)[0]
  const inMinutes = (raw: number) => { const m = Math.max(1, Math.ceil(raw)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` }
  /** Brings the line to the middle of the screen, moving the hours and the page as far as it takes. */
  const toNow = () => nowLine.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  /** The clock as it reads: 21:49 until 21:50, never rounded ahead. */
  const clock = now === null ? '' : toClock(Math.floor(now))

  return (
    <div ref={root} className={`relative mt-1 ${inside ? 'flex items-start' : ''}`}>
      {/* What has no time yet. Dragging a block here takes its time away. Beside the hours when there is room. */}
      <div
        ref={tray}
        aria-label="No time yet"
        style={side ? { width: side, marginRight: SIDE_GAP } : inside ? { width: SIDE_MAX, marginRight: SIDE_GAP } : undefined}
        className={`rounded-[10px] px-2 py-2 transition-colors ${side ? 'absolute right-full top-0 max-h-[calc(100dvh-140px)] overflow-y-auto overscroll-contain' : inside ? 'sticky top-0 shrink-0 -ml-2 max-h-[calc(100dvh-140px)] overflow-y-auto overscroll-contain' : '-mx-2'} ${drag?.tray ? 'bg-primary/[0.08] ring-1 ring-primary/40' : ''}`}
      >
        <div className="flex items-baseline justify-between mb-1.5">
          <h2 className="text-[length:calc(12px*var(--ts))] max-md:text-[length:calc(13px*var(--ts))] font-semibold uppercase tracking-[0.06em] text-muted-foreground">No time yet</h2>
          {untimed.length > 0 && (
            <span className="text-[length:calc(12px*var(--ts))] text-muted-foreground/80 max-md:hidden">Drag one onto an hour</span>
          )}
        </div>
        {!beside && open && !open.time && <ul className="mb-2">{renderOpen(open)}</ul>}
        {untimed.length === 0 && allDay.length === 0 ? (
          <p className="text-[length:calc(13px*var(--ts))] text-muted-foreground/80">
            {todos.length || events.length ? 'Everything today has a time.' : 'Nothing on today yet. Add a to-do with +, then drag it onto an hour.'}
          </p>
        ) : (
          <div className={beside ? 'flex flex-col items-stretch gap-1.5' : 'flex flex-wrap gap-1.5'}>
            {allDay.map((e) => (
              <button
                key={`${e.id}:${e.date}`}
                type="button"
                onClick={(ev) => onOpenEvent(e, ev.currentTarget.getBoundingClientRect())}
                className="inline-flex h-9 max-md:h-11 max-w-full items-center gap-2 rounded-lg bg-sky-500/[0.12] px-3 text-[length:calc(13px*var(--ts))] max-md:text-[length:calc(15px*var(--ts))] font-medium text-sky-800 dark:text-sky-300"
              >
                <span className="w-[3px] h-[13px] shrink-0 rounded-full bg-sky-500/70" />
                <span className="truncate">{e.title}</span>
              </button>
            ))}
            {untimed.filter((t) => t.id !== openId).map((t) => {
              const picked = placing?.id === t.id
              const lifted = drag?.todo.id === t.id
              return (
                <div
                  key={t.id}
                  role="button"
                  tabIndex={-1}
                  data-todo-id={t.id}
                  aria-pressed={picked || undefined}
                  onPointerDown={(e) => press(e, t)}
                  onClick={() => tapTray(t)}
                  className={`inline-flex h-9 max-md:h-11 max-w-full items-center gap-2 rounded-lg px-3 text-[length:calc(13.5px*var(--ts))] max-md:text-[length:calc(15px*var(--ts))] select-none touch-manipulation ${
                    t.prayerKey || t.done ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
                  } ${picked ? 'bg-primary text-primary-foreground' : 'bg-foreground/[0.05] hover:bg-foreground/[0.08]'} ${
                    sel === t.id ? 'ring-2 ring-primary/50' : ''
                  } ${lifted ? 'opacity-40' : ''} ${t.done ? 'opacity-55 line-through' : ''}`}
                >
                  <TodoCheck small done={t.done} onClick={() => onToggle(t)} label={t.done ? `Mark “${t.title}” as not done` : `Complete “${t.title}”`} />
                  {t.evening && <Moon className={`w-3.5 h-3.5 shrink-0 ${picked ? '' : 'text-indigo-500 dark:text-indigo-400'}`} />}
                  <span className={`truncate ${beside ? 'min-w-0 flex-1' : 'max-w-[18rem] max-md:max-w-[15rem]'}`}>{t.title || 'New to-do'}</span>
                  {t.minutes && <span className={`shrink-0 tabular-nums text-[length:calc(12px*var(--ts))] ${picked ? 'opacity-80' : 'text-muted-foreground'}`}>{t.minutes < 60 ? `${t.minutes}m` : `${+(t.minutes / 60).toFixed(1)}h`}</span>}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Inside a wide timetable, everything but the tray is the second column. */}
      <div className={inside ? 'min-w-0 flex-1' : undefined}>
      {/* Beside the hours, the tray is too narrow to open a to-do in: it opens here, over them. */}
      {beside && open && !open.time && <ul className="mb-2">{renderOpen(open)}</ul>}

      {/* On a phone, the to-do waiting to be placed, and the way out. */}
      {placing && (
        <div className="mx-auto mt-2 flex w-fit max-w-full items-center gap-2 rounded-full bg-foreground px-4 py-1.5 text-[length:calc(14px*var(--ts))] text-background shadow-lg">
          <span className="truncate">Tap an hour for “{placing.title || 'New to-do'}”</span>
          <button type="button" onClick={() => { const t = placing; setPlacing(null); onOpen(t) }} className="h-9 shrink-0 rounded-full px-2.5 font-medium underline underline-offset-2">Open</button>
          <button type="button" onClick={() => setPlacing(null)} className="h-9 shrink-0 rounded-full px-2.5 font-medium">Cancel</button>
        </div>
      )}

      {/* Where the day is, in words: the time, what is on, what is next. A tap brings the hours back to now. */}
      {now !== null && (current || next) && (
        <button
          type="button"
          onClick={toNow}
          title="Show now"
          className="mt-2.5 -mx-2 flex w-[calc(100%+1rem)] min-h-9 max-md:min-h-11 items-center gap-2 rounded-lg px-2 text-left text-[length:calc(13px*var(--ts))] max-md:text-[length:calc(14.5px*var(--ts))] hover:bg-foreground/[0.04]"
        >
          <span className="shrink-0 rounded-md bg-red-500 px-1.5 font-semibold leading-[20px] tabular-nums text-white">{clock}</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {current ? <>Now: <span className="font-medium text-foreground">{nameOf(current)}</span>, until {toClock(current.end)}</>
              : next ? <>Next: <span className="font-medium text-foreground">{nameOf(next)}</span> at {toClock(next.start)}, in {inMinutes(next.start - now)}</>
              : 'Nothing else on the clock today'}
            {current && next && <span className="max-md:hidden"> · then {nameOf(next)} at {toClock(next.start)}</span>}
          </span>
        </button>
      )}

      {/* What was called off today, in one quiet line, each a tap from being put back. */}
      {cancelled.length > 0 && (
        <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[length:calc(12.5px*var(--ts))] max-md:text-[length:calc(13.5px*var(--ts))] text-muted-foreground">
          <span>Cancelled:</span>
          {cancelled.map((e, i) => (
            <span key={`${e.id}:${e.date}`} className="inline-flex items-center gap-1">
              <span>{e.title}</span>
              <button
                type="button"
                onClick={() => onRestore(e)}
                aria-label={`Put “${e.title}” back on today`}
                className="min-h-8 max-md:min-h-11 rounded-md px-1 text-primary hover:bg-foreground/[0.06]"
              >
                Put back
              </button>
              {i < cancelled.length - 1 && <span aria-hidden>·</span>}
            </span>
          ))}
        </p>
      )}

      {/* The hours: their own scroll, about a screen tall. */}
      <div ref={hours} className="relative mt-2 -mx-2 px-2 overflow-y-auto overscroll-contain border-t border-border/50 max-h-[max(320px,calc(100dvh-230px))] max-md:max-h-[max(320px,calc(100dvh-250px))]" style={fit === null ? undefined : { maxHeight: fit }}>
      <div className="relative mt-3 pl-12 max-md:pl-11" style={{ height: (to - from) * HOUR_PX + 12 }}>
        {Array.from({ length: to - from + 1 }, (_, i) => (
          <div key={i} aria-hidden className="pointer-events-none absolute left-0 right-0 flex h-0 items-center" style={{ top: i * HOUR_PX }}>
            <span className="w-12 max-md:w-11 pr-2.5 text-right tabular-nums text-[length:calc(11.5px*var(--ts))] max-md:text-[length:calc(12px*var(--ts))] text-muted-foreground/80">
              {now !== null && Math.abs(now - (from + i) * 60) < 14 ? '' : `${String((from + i) % 24).padStart(2, '0')}:00`}
            </span>
            <span className="flex-1 border-t border-border/60" />
          </div>
        ))}
        <div
          ref={grid}
          data-timetable
          onClick={tapGrid}
          onPointerDown={() => { openAtPress.current = openId !== null }}
          onPointerMove={hoverGrid}
          onPointerLeave={() => setHover(null)}
          className={`absolute left-12 max-md:left-11 right-0 top-0 ${placing ? 'cursor-copy bg-primary/[0.04] rounded-md' : hover ? 'cursor-pointer' : ''}`}
          style={{ height: (to - from) * HOUR_PX }}
        >
          {/* Where a click would start a new to-do. */}
          {hover && openId === null && (
            <div aria-hidden className="pointer-events-none absolute left-1 right-1 rounded-md border border-dashed border-primary/45 bg-primary/[0.05] px-2 text-[length:calc(12px*var(--ts))] leading-[22px] text-primary" style={{ top: y(toMinutes(hover)), height: (DEFAULT_MINUTES / 60) * HOUR_PX }}>
              + New to-do at {hover}
            </div>
          )}
          {/* Where a dragged to-do would land. */}
          {drag?.time && (
            <div
              aria-hidden
              className="pointer-events-none absolute left-0 right-0 z-10 rounded-md border-2 border-dashed border-primary/70 bg-primary/[0.08]"
              style={{ top: y(toMinutes(drag.time)), height: Math.max(MIN_PX, ((drag.todo.minutes ?? DEFAULT_MINUTES) / 60) * HOUR_PX) - 2 }}
            >
              <span className="absolute -top-[9px] left-2 rounded bg-primary px-1.5 text-[length:calc(11.5px*var(--ts))] font-semibold leading-[18px] text-primary-foreground tabular-nums">{drag.time}</span>
            </div>
          )}

          {laid.map((b) => {
            const top = y(b.start)
            const height = Math.max(MIN_PX, ((b.end - b.start) / 60) * HOUR_PX) - 2
            // While a to-do waits to be placed, a tap anywhere on the hours is where it goes, even on a block.
            const place = { top: top + 1, height, left: `calc(${(b.lane / b.lanes) * 100}% + 1px)`, width: `calc(${100 / b.lanes}% - 3px)`, pointerEvents: placing ? 'none' as const : undefined }
            const tall = height >= 40
            if (b.kind === 'event') {
              const e = b.event
              const over = now !== null && b.end <= now
              return (
                <div
                  key={b.key}
                  data-block
                  role="button"
                  tabIndex={0}
                  onClick={(ev) => onOpenEvent(e, ev.currentTarget.getBoundingClientRect())}
                  onKeyDown={(ev) => { if (ev.key === 'Enter') onOpenEvent(e, ev.currentTarget.getBoundingClientRect()) }}
                  title={`${e.title} · ${minutesLabel(b.start, b.end)}`}
                  className={`group/ev absolute overflow-hidden rounded-md border-l-[3px] border-sky-500 bg-sky-500/[0.13] px-2 py-[3px] text-left cursor-pointer hover:bg-sky-500/[0.2] ${e.status ? 'opacity-50' : ''}`}
                  style={place}
                >
                  <div className={`flex items-start gap-1.5 text-[length:calc(12.5px*var(--ts))] max-md:text-[length:calc(13.5px*var(--ts))] leading-[18px]`}>
                    <span className="min-w-0 flex-1 truncate font-medium text-sky-900 dark:text-sky-200">{e.title}</span>
                    {e.status && <span className="shrink-0 text-muted-foreground">{STATUS[e.status]}</span>}
                    {/* Once it is over, one tap says you went: the rest is in the editor and the evening check-in. */}
                    {over && !e.status && (
                      <button
                        type="button"
                        onClick={(ev) => { ev.stopPropagation(); onAttended(e) }}
                        title="Went"
                        aria-label={`Mark “${e.title}” as attended`}
                        className="relative -my-0.5 grid h-[18px] w-[18px] shrink-0 place-items-center rounded text-sky-800 hover:bg-sky-500/25 dark:text-sky-200 before:absolute before:-inset-3 before:content-['']"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  {tall && (
                    <div className="truncate text-[length:calc(11.5px*var(--ts))] max-md:text-[length:calc(12.5px*var(--ts))] leading-4 text-sky-800/80 dark:text-sky-300/80 tabular-nums">
                      {minutesLabel(b.start, b.end)}{e.location && <> · <MapPin className="inline w-3 h-3 -mt-0.5" /> {e.location}</>}
                    </div>
                  )}
                </div>
              )
            }
            const t = b.todo
            const prayer = !!t.prayerKey
            return (
              <div
                key={b.key}
                data-block
                data-todo-id={t.id}
                role="button"
                tabIndex={-1}
                onPointerDown={(e) => press(e, t)}
                onClick={() => { if (!justDragged.current && !prayer) onOpen(t) }}
                title={`${t.title} · ${minutesLabel(b.start, b.end)}${t.timePlanned ? ' · planned, not yet agreed' : ''}`}
                className={`group/blk absolute overflow-hidden rounded-md px-2 py-[3px] select-none ${
                  prayer
                    ? 'border-l-[3px] border-emerald-600/60 bg-emerald-600/[0.09] cursor-default'
                    : t.timePlanned
                      // Planned by the assistant and not agreed to yet: drawn dashed until it is moved or kept.
                      ? 'border border-dashed border-primary/60 bg-primary/[0.06] cursor-grab active:cursor-grabbing hover:bg-primary/[0.1]'
                      : 'border-l-[3px] border-primary bg-primary/[0.13] cursor-grab active:cursor-grabbing hover:bg-primary/[0.19]'
                } ${sel === t.id ? 'ring-2 ring-primary/60' : ''} ${drag?.todo.id === t.id ? 'opacity-35' : ''} ${t.done ? 'opacity-50' : ''}`}
                style={place}
              >
                <div className="flex items-start gap-1.5 text-[length:calc(12.5px*var(--ts))] max-md:text-[length:calc(13.5px*var(--ts))] leading-[18px]">
                  <span className="mt-[2.5px] flex shrink-0"><TodoCheck small done={t.done} onClick={() => onToggle(t)} label={t.done ? `Mark “${t.title}” as not done` : `Complete “${t.title}”`} /></span>
                  <span className={`min-w-0 flex-1 truncate font-medium ${t.done ? 'line-through text-muted-foreground' : ''}`}>{t.title || 'New to-do'}</span>
                </div>
                {tall && (
                  <div className="truncate pl-[19px] text-[length:calc(11.5px*var(--ts))] max-md:text-[length:calc(12.5px*var(--ts))] leading-4 text-muted-foreground tabular-nums">
                    {minutesLabel(b.start, b.end)}{t.timePlanned && ' · planned'}
                  </div>
                )}
                {/* The edges stretch it: hover one for the resize cursor; on a phone the grip at the bottom shows where. */}
                {!prayer && !t.done && <Edge edge="start" onGrab={(e) => grab(e, t, 'start', b.start, b.end)} />}
                {!prayer && !t.done && <Edge edge="end" held={stretch?.id === t.id} onGrab={(e) => grab(e, t, 'end', b.start, b.end)} />}
              </div>
            )
          })}

          {/* While a block is stretched, its new times beside it. */}
          {stretch && (
            <div aria-hidden className="pointer-events-none absolute right-1 z-30 rounded-md bg-foreground px-1.5 text-[length:calc(11.5px*var(--ts))] font-semibold leading-[20px] tabular-nums text-background shadow" style={{ top: y(stretch.end) + 4 }}>
              {minutesLabel(stretch.start, stretch.end)} · {inMinutes(stretch.end - stretch.start)}
            </div>
          )}

          {/* Now: the part of the day that has gone is shaded, and the line carries the time in the hours' column. */}
          {now !== null && now > from * 60 && (
            <div aria-hidden className="pointer-events-none absolute left-0 right-0 top-0 rounded-b-sm bg-foreground/[0.035] transition-[height] duration-1000 ease-linear motion-reduce:transition-none" style={{ height: Math.min(y(now), (to - from) * HOUR_PX) }} />
          )}
          {now !== null && now >= from * 60 && now <= to * 60 && (
            <div ref={nowLine} aria-hidden className="pointer-events-none absolute -left-12 max-md:-left-11 right-0 z-20 flex -translate-y-1/2 items-center transition-[top] duration-1000 ease-linear motion-reduce:transition-none" style={{ top: y(now) }}>
              <span className="flex w-12 max-md:w-11 shrink-0 justify-end pr-1.5">
                <span className="rounded-[5px] bg-red-500 px-1 text-[length:calc(11px*var(--ts))] max-md:text-[length:calc(11.5px*var(--ts))] font-semibold leading-[17px] tabular-nums text-white">{clock}</span>
              </span>
              <span className="h-[2px] flex-1 bg-red-500" />
            </div>
          )}

          {/* A timed to-do, opened: its editor over its place on the grid. */}
          {open?.time && (
            <ul className="absolute left-0 right-0 z-30 px-3 max-md:px-2" style={{ top: Math.max(0, y(toMinutes(open.time)) - 10) }}>
              {renderOpen(open)}
            </ul>
          )}
        </div>
      </div>
      </div>
      </div>

      {/* What is being dragged, under the pointer. */}
      {drag && (
        <div
          aria-hidden
          className="pointer-events-none fixed z-50 truncate rounded-md border-l-[3px] border-primary bg-card px-2 py-1 text-[length:calc(13px*var(--ts))] font-medium shadow-[0_2px_6px_rgb(0_0_0/0.12),0_12px_32px_rgb(0_0_0/0.18)]"
          style={{ left: drag.x - drag.offX, top: drag.y - drag.offY, width: Math.min(drag.w, 280) }}
        >
          {drag.todo.title || 'New to-do'}
          {drag.time && <span className="ml-2 tabular-nums text-primary">{drag.time}</span>}
          {drag.tray && drag.todo.time && <span className="ml-2 text-muted-foreground">no time</span>}
        </div>
      )}
    </div>
  )
}
