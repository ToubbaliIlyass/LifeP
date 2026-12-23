'use client'

import { useEffect, useState } from 'react'
import { CLOCK_CHANGED, wallNow } from '@/lib/wallclock'

/** The wall clock, to the minute, and at once when the clock itself is corrected (src/lib/wallclock.ts). */
export function useWallNow(): Date {
  const [now, setNow] = useState(() => wallNow())
  useEffect(() => {
    // Looked at often, and when the app comes back to the screen, so the minute shown is
    // never a whole one behind; drawn again only when it changes.
    const tick = () => setNow((was) => {
      const is = wallNow()
      return Math.floor(is.getTime() / 60_000) === Math.floor(was.getTime() / 60_000) ? was : is
    })
    const id = setInterval(tick, 5_000)
    window.addEventListener(CLOCK_CHANGED, tick)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(id)
      window.removeEventListener(CLOCK_CHANGED, tick)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  return now
}
