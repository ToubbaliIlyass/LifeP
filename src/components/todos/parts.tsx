'use client'

import { useState } from 'react'
import {
  Archive, BookCheck, BookOpen, Briefcase, CalendarDays, Camera, Check, Clapperboard, Code, Dumbbell, Folder, GraduationCap, Heart, House,
  Inbox, Laptop, Layers, Leaf, Megaphone, Moon, Music, Package, Palette, PenLine, Plane, Rocket, Star, Sun, Target, Users, Wallet,
} from 'lucide-react'
import type { StandardView } from '@/lib/todo-views'
import { AREA_COLORS, AREA_ICONS, areaStyle, type AreaColor, type AreaIconName } from '@/lib/area-style'

/** The fixed lists: what each is called, drawn with, and coloured. */
export const VIEW_META: Record<StandardView, { title: string; Icon: React.ComponentType<{ className?: string }>; tone: string }> = {
  inbox:    { title: 'Inbox',    Icon: Inbox,        tone: 'text-sky-500' },
  today:    { title: 'Today',    Icon: Star,         tone: 'text-amber-400 fill-amber-400' },
  upcoming: { title: 'Upcoming', Icon: CalendarDays, tone: 'text-rose-500' },
  anytime:  { title: 'Anytime',  Icon: Layers,       tone: 'text-teal-500' },
  someday:  { title: 'Someday',  Icon: Archive,      tone: 'text-amber-800/80 dark:text-amber-200/70' },
  logbook:  { title: 'Logbook',  Icon: BookCheck,    tone: 'text-emerald-600 dark:text-emerald-500' },
}

export const EVENING_TONE = 'text-indigo-500 dark:text-indigo-400'
export const SOMEDAY_TONE = 'text-amber-800/80 dark:text-amber-200/70'

const AREA_ICON: Record<AreaIconName, React.ComponentType<{ className?: string; strokeWidth?: number }>> = {
  folder: Folder, book: BookOpen, graduation: GraduationCap, briefcase: Briefcase, laptop: Laptop, code: Code,
  rocket: Rocket, package: Package, pen: PenLine, camera: Camera, film: Clapperboard, megaphone: Megaphone,
  heart: Heart, moon: Moon, sun: Sun, house: House, dumbbell: Dumbbell, leaf: Leaf,
  plane: Plane, users: Users, wallet: Wallet, music: Music, palette: Palette, target: Target,
}

/** Each colour as ink (an icon, a project's pie) and as a swatch. Written out whole so Tailwind keeps them. */
const AREA_TONE: Record<AreaColor, { text: string; swatch: string }> = {
  blue:   { text: 'text-blue-500',   swatch: 'bg-blue-500' },
  teal:   { text: 'text-teal-500',   swatch: 'bg-teal-500' },
  green:  { text: 'text-green-600 dark:text-green-500', swatch: 'bg-green-600 dark:bg-green-500' },
  amber:  { text: 'text-amber-500',  swatch: 'bg-amber-500' },
  orange: { text: 'text-orange-500', swatch: 'bg-orange-500' },
  rose:   { text: 'text-rose-500',   swatch: 'bg-rose-500' },
  violet: { text: 'text-violet-500', swatch: 'bg-violet-500' },
  slate:  { text: 'text-slate-500 dark:text-slate-400', swatch: 'bg-slate-500 dark:bg-slate-400' },
}

type Styled = { id: number; icon?: string | null; color?: string | null }

/** The colour an area is drawn in, for it and for its projects' pies. */
export const areaTone = (a: Styled) => AREA_TONE[areaStyle(a).color].text

/** An area's own icon, in its own colour, as the fixed lists above it have theirs. */
export function AreaIcon({ area, className = 'w-4 h-4' }: { area: Styled; className?: string }) {
  const { icon, color } = areaStyle(area)
  const Icon = AREA_ICON[icon]
  return <Icon aria-hidden className={`shrink-0 ${AREA_TONE[color].text} ${className}`} />
}

/** Choose an area's icon and colour, in its menu. Each pick shows at once and the menu stays open for the other. */
export function AreaStylePicker({ area, onChange }: { area: Styled; onChange: (c: { icon?: AreaIconName; color?: AreaColor }) => void }) {
  const now = areaStyle(area)
  const ink = AREA_TONE[now.color].text
  return (
    <div className="px-1.5 pt-1 pb-1.5">
      <div role="group" aria-label="Icon" className="grid grid-cols-6 gap-0.5 max-md:gap-1">
        {AREA_ICONS.map((name) => {
          const Icon = AREA_ICON[name]
          const on = name === now.icon
          return (
            <button
              key={name}
              type="button"
              role="menuitemradio"
              aria-checked={on}
              aria-label={name}
              title={name}
              onClick={() => onChange({ icon: name })}
              className={`grid aspect-square place-items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-primary ${on ? `bg-foreground/[0.08] ${ink}` : 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground'}`}
            >
              <Icon className="w-4 h-4 max-md:w-5 max-md:h-5" />
            </button>
          )
        })}
      </div>
      <div role="group" aria-label="Colour" className="mt-2 flex justify-between px-1">
        {AREA_COLORS.map((c) => {
          const on = c === now.color
          return (
            <button
              key={c}
              type="button"
              role="menuitemradio"
              aria-checked={on}
              aria-label={c}
              title={c}
              onClick={() => onChange({ color: c })}
              className={`h-[18px] w-[18px] max-md:h-7 max-md:w-7 rounded-full outline-none ring-offset-2 ring-offset-popover focus-visible:ring-2 focus-visible:ring-primary ${AREA_TONE[c].swatch} ${on ? 'ring-2 ring-foreground/40' : 'hover:scale-110 transition-transform motion-reduce:transition-none'}`}
            />
          )
        })}
      </div>
    </div>
  )
}

/**
 * A project's progress: a rounded arc filling clockwise over a faint track,
 * around a dot that marks it as a project even at nothing done. Finished, it
 * becomes a solid disc with a tick.
 */
export function ProgressRing({ value, size = 16, className = '' }: { value: number; size?: number; className?: string }) {
  const v = Math.max(0, Math.min(1, value))
  const C = 2 * Math.PI * 6
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" aria-hidden className={`shrink-0 ${className}`}>
      {v >= 1 ? (
        <>
          <circle cx="8" cy="8" r="7.5" fill="currentColor" stroke="none" />
          <path d="M4.9 8.2l2.1 2.1 4.1-4.4" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : (
        <>
          <circle cx="8" cy="8" r="6" strokeWidth="2" opacity="0.3" />
          {v > 0 && (
            <circle
              cx="8" cy="8" r="6" strokeWidth="2" strokeLinecap="round"
              // A sliver at least, so a first step shows.
              strokeDasharray={`${Math.max(v * C, 1.5).toFixed(2)} ${C.toFixed(2)}`}
              transform="rotate(-90 8 8)"
            />
          )}
          <circle cx="8" cy="8" r="1.75" fill="currentColor" stroke="none" opacity={0.7 + v * 0.3} />
        </>
      )}
    </svg>
  )
}

/** The tick every to-do carries: a small rounded square, sitting on the title's first line. */
export function TodoCheck({ done, onClick, small = false, label }: { done: boolean; onClick: () => void; small?: boolean; label?: string }) {
  // Ticking pops the box and sends a ring out: the smallest cheer, on the most repeated thing in the app.
  // It also gives under the finger the instant it touches (active), not after it lets go.
  const [pop, setPop] = useState(false)
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); if (!done) { setPop(true); window.setTimeout(() => setPop(false), 600) } onClick() }}
      aria-label={label ?? (done ? 'Mark as not done' : 'Complete')}
      // The box is drawn small and the thumb gets a 44px square around it: the ::before reaches past it, and past the row's edge.
      className={`relative shrink-0 grid place-items-center rounded-[4px] border-[1.5px] transition-[color,background-color,border-color,scale] duration-100 active:scale-[0.82] motion-reduce:active:scale-100 before:absolute before:-inset-3 before:content-[''] md:before:-inset-2 ${pop ? 'acture-tick' : ''} ${
        small ? 'w-[13px] h-[13px]' : 'w-[15px] h-[15px] mt-[3.5px] max-md:w-[22px] max-md:h-[22px] max-md:mt-[1px] max-md:rounded-[6px]'
      } ${done ? 'bg-primary border-primary text-primary-foreground' : 'border-muted-foreground/50 text-transparent hover:border-primary hover:text-muted-foreground/50'}`}
    >
      <Check className={small ? 'w-[9px] h-[9px]' : 'w-[11px] h-[11px] max-md:w-[15px] max-md:h-[15px]'} strokeWidth={3.2} />
      {pop && <span aria-hidden className="acture-tick-ring pointer-events-none absolute inset-[-3px] rounded-[7px] border-2 border-primary" />}
    </button>
  )
}
