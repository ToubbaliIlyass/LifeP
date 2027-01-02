'use client'

import { useSyncExternalStore } from 'react'
import { notifyDataChanged } from '@/lib/dataSignal'
import { saveLists } from '@/lib/offline-lists'
import { NOTHING, Outbox } from '@/lib/outbox'
import { safeGet, safeRemove } from '@/lib/storage'
import { toastError } from '@/lib/toast'
import { onWake } from '@/lib/useLiveSync'

/** The one outbox of this page, over the browser's storage and network (src/lib/outbox.ts). */
export const outbox = new Outbox({
  store: {
    keys: () => { try { return Object.keys(window.localStorage) } catch { return [] } },
    get: (key) => safeGet('local', key),
    set: (key, value) => { try { window.localStorage.setItem(key, value); return true } catch { return false } },
    remove: (key) => safeRemove('local', key),
  },
  online: () => navigator.onLine,
  send: (body, signal, last) => fetch('/api/outbox', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal, keepalive: last }),
  drained: notifyDataChanged,
  save: saveLists,
  refused: (op, status, error, kept) => {
    const name = `“${op.name}”`
    if (kept && op.local === undefined) toastError('That one was deleted', `${name} was deleted on another device. Your words are still here: change it to add it again, or delete it.`)
    else if (kept) toastError(`Couldn’t add ${name}`, `${error ?? 'The server said no'}. It’s still in your lists: change it to try again, or delete it.`)
    else toastError('That didn’t save', status === 404 ? `${name} was deleted on another device.` : `${name}: ${error ?? 'the server said no'}.`)
  },
})

export const useOutbox = () => useSyncExternalStore(outbox.subscribe, outbox.snapshot, () => NOTHING)

/** Sends when the app comes back, and once more, at once, when it goes away. */
export function startOutbox(): () => void {
  const back = onWake(() => { if (document.visibilityState === 'visible') outbox.wake() })
  const away = () => { if (document.visibilityState === 'hidden') void outbox.flush(true) }
  const leave = () => void outbox.flush(true)
  document.addEventListener('visibilitychange', away)
  window.addEventListener('pagehide', leave)
  return () => { back(); document.removeEventListener('visibilitychange', away); window.removeEventListener('pagehide', leave) }
}
