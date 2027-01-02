'use client'

import { useEffect } from 'react'
import { forgetLists } from '@/lib/offline-lists'

/**
 * Registers public/sw.js, which opens the app without a connection and shows
 * reminders. Production only: in development it would sit between the dev
 * server and every reload.
 */
export function RegisterServiceWorker() {
  useEffect(() => {
    // Signing out, or a session that ran out, ends here: nothing of that account stays behind.
    if (window.location.pathname === '/login') {
      forgetLists()
      void navigator.clearAppBadge?.()?.catch(() => {})
    }
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return
    // A page that loaded before this worker was there (a first visit, or an update) asks it to keep the app.
    const keep = () => { if (window.location.pathname === '/app') navigator.serviceWorker.controller?.postMessage('keep-app') }
    navigator.serviceWorker.addEventListener('controllerchange', keep)
    navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then(() => navigator.serviceWorker.ready)
      .then(keep)
      .catch(() => {})
    return () => navigator.serviceWorker.removeEventListener('controllerchange', keep)
  }, [])
  return null
}
