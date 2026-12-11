'use client'

import { LayoutList, Mic } from 'lucide-react'
import { startListening } from '@/components/today/TodayAssistant'
import { VIEW_META } from './parts'

/** The tabs a day is run from; Inbox and the rest are on the lists screen. */
const TABS = ['today', 'upcoming'] as const
export const isTabRoot = (view: string) => (TABS as readonly string[]).includes(view)

/**
 * A phone's way around, as in any native app: always at the foot, one tap to
 * each place, and Tuck in the middle, filled in the theme colour, since speaking to it is what the
 * app is for. "Lists" opens the lists screen (the sidebar, full screen), and
 * stays lit inside any list reached from it. It sits above that screen, so it
 * is there on every page. It steps away while a to-do is open or something is
 * being typed, so it neither covers the editor nor rides up on the keyboard.
 */
export function TabBar({ view, listsOpen, onSelect, onLists }: { view: string; listsOpen: boolean; onSelect: (v: string) => void; onLists: () => void }) {
  const tab = (key: string, label: string, Icon: React.ComponentType<{ className?: string }>, on: boolean, go: () => void) => (
    <button
      key={key}
      type="button"
      onClick={go}
      aria-current={on ? 'page' : undefined}
      className={`flex flex-1 flex-col items-center justify-center gap-0.5 pt-1.5 text-[length:calc(10.5px*var(--ts))] font-medium transition-colors active:opacity-60 ${on ? 'text-primary-ink' : 'text-muted-foreground'}`}
    >
      <Icon className="w-6 h-6" />
      {label}
    </button>
  )
  const [today, upcoming] = TABS.map((id) => {
    const { title, Icon } = VIEW_META[id]
    return tab(id, title, Icon, !listsOpen && view === id, () => onSelect(id))
  })
  return (
    <nav aria-label="Tabs" className="md:hidden [:root:has([data-editor],textarea:focus,input[type=text]:focus,input:not([type]):focus)_&]:hidden relative z-[60] shrink-0 flex h-[calc(54px+env(safe-area-inset-bottom))] pb-[env(safe-area-inset-bottom)] border-t border-border/60 bg-background/90 backdrop-blur-xl">
      {today}
      {upcoming}
      <div className="flex flex-1 justify-center">
        <button
          type="button"
          onClick={() => startListening()}
          aria-label="Tell Tuck"
          className="my-auto grid h-11 w-14 place-items-center rounded-full bg-primary text-primary-foreground active:scale-95 transition-transform"
        >
          <Mic className="w-6 h-6" strokeWidth={2.2} />
        </button>
      </div>
      {tab('lists', 'Lists', LayoutList, listsOpen || !isTabRoot(view), onLists)}
    </nav>
  )
}
