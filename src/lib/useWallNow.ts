'use client'

import { useEffect, useState } from 'react'
import { CLOCK_CHANGED, wallNow } from '@/lib/wallclock'

/** The wall clock, to the minute, and at once when the clock itself is corrected (src/lib/wallclock.ts). */
export function useWallNow(): Date {
  const [now, setNow] = useState(() => wallNow())
  useEffect(() => {
    const tick = () => setNow(wallNow())
    const id = setInterval(tick, 60_000)
    window.addEventListener(CLOCK_CHANGED, tick)
    return () => { clearInterval(id); window.removeEventListener(CLOCK_CHANGED, tick) }
  }, [])
  return now
}
