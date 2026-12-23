'use client'

import { useCallback, useEffect, useState } from 'react'
import { liveSync } from '@/lib/live-sync'

/** How often to ask while the app is on screen. */
const EVERY_MS = 5_000

const WAKE = ['focus', 'online', 'pageshow'] as const

/** Runs `fn` whenever the app comes back: into view, online, or out of a phone's freezer. */
export function onWake(fn: () => void): () => void {
  document.addEventListener('visibilitychange', fn)
  document.addEventListener('resume', fn)
  for (const e of WAKE) window.addEventListener(e, fn)
  return () => {
    document.removeEventListener('visibilitychange', fn)
    document.removeEventListener('resume', fn)
    for (const e of WAKE) window.removeEventListener(e, fn)
  }
}

/**
 * Keeps what is on screen in step with the database, whichever device changed
 * it (the rules are in src/lib/live-sync.ts). `load` puts the lists on screen
 * and answers with their version; the first one given is kept. `session` hears
 * whether the user is still signed in. A hidden tab asks nothing. Returns a way to
 * load now.
 */
export function useLiveSync(load: (signal: AbortSignal) => Promise<string>, session: (signedIn: boolean) => void): () => void {
  const [sync] = useState(() => liveSync({
    version: async (signal) => {
      const res = await fetch('/api/sync', { cache: 'no-store', signal })
      session(res.status !== 401)
      if (!res.ok) throw new Error(String(res.status))
      return ((await res.json()) as { v: string }).v
    },
    load,
    visible: () => document.visibilityState === 'visible',
  }))

  useEffect(() => {
    void sync.reload()
    const id = setInterval(() => void sync.check(), EVERY_MS)
    const off = onWake(sync.wake)
    return () => { clearInterval(id); off() }
  }, [sync])

  return useCallback(() => { void sync.reload() }, [sync])
}
