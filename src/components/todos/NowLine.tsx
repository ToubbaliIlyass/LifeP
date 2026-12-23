import type { DayEvent, Todo } from '@/lib/todos'
import { inMinutes, nowAndNext, type NowItem } from '@/lib/now-line'
import { toClock } from '@/lib/timetable'

/**
 * Where the day is, in words: the time, what is on, what is next. Nothing at
 * all when neither is there. `now` is minutes from midnight, null until known.
 * A tap hands over the thing the line names, for the page to show.
 */
export function NowLine({ now, day, todos, events, onTap, title, className = '' }: {
  now: number | null
  /** The day `todos` are on screen for. */
  day?: string
  todos: Todo[]
  events: DayEvent[]
  onTap: (item: NowItem) => void
  title: string
  className?: string
}) {
  if (now === null) return null
  const { current, next } = nowAndNext(todos, events, now, day)
  const named = current ?? next
  if (!named) return null
  return (
    <button
      type="button"
      onClick={() => onTap(named)}
      title={title}
      className={`-mx-2 flex w-[calc(100%+1rem)] min-h-9 max-md:min-h-11 items-center gap-2 rounded-lg px-2 text-left text-[length:calc(13px*var(--ts))] max-md:text-[length:calc(14.5px*var(--ts))] outline-none hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-primary ${className}`}
    >
      {/* Rounded down: 21:49 until 21:50. */}
      <span className="shrink-0 rounded-md bg-red-500 px-1.5 font-semibold leading-[20px] tabular-nums text-white">{toClock(Math.floor(now))}</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        {current
          ? <>Now: <span className="font-medium text-foreground">{current.name}</span>, until {toClock(current.end)}</>
          : <>Next: <span className="font-medium text-foreground">{named.name}</span> at {toClock(named.start)}, in {inMinutes(named.start - now)}</>}
        {current && next && <span className="max-md:hidden"> · then {next.name} at {toClock(next.start)}</span>}
      </span>
    </button>
  )
}
