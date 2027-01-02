/*
 * Acture's service worker. Deliberately small. It does two things:
 *
 *  - keeps the app's page and its scripts, so Acture opens without a
 *    connection, and one page for when even that is not there. It never keeps
 *    an answer from the API: the page saves its own lists
 *    (src/lib/offline-lists.ts), and knows they are a copy.
 *  - shows reminders the server pushes (src/lib/push-server.ts), with Done
 *    and Snooze on the notification itself, so a reminder can be dealt
 *    with without opening the app.
 */
const CACHE = 'acture-offline-v4'
const OFFLINE = '/offline.html'
const SHELL = 'acture-shell-v1'
/** A connection that never answers is no connection: the saved app opens after this. */
const SLOW_MS = 4000

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add(OFFLINE)))
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => ![CACHE, SHELL, 'acture-lists'].includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

/** Keeps the app page, after everything it loads: a page without its scripts is a blank screen. */
async function keepApp(response) {
  // A redirect is the sign-in page, not the app.
  if (!response.ok || response.redirected) return
  const cache = await caches.open(SHELL)
  const urls = [...new Set((await response.clone().text()).match(/\/_next\/static\/[^"'\\\s)]+/g))]
  await Promise.all(urls.map(async (u) => (await cache.match(u)) || cache.add(u)))
  const old = await cache.match('/app')
  const before = old ? await old.text() : ''
  await cache.put('/app', response.clone())
  // After a new build, what only the last one used goes.
  if (before && urls.some((u) => !before.includes(u))) {
    for (const key of await cache.keys()) {
      const { pathname, search } = new URL(key.url)
      const path = pathname + search
      if (path.startsWith('/_next/static/') && !urls.includes(path)) await cache.delete(key)
    }
  }
}

async function openApp(event) {
  const fresh = fetch(event.request)
  event.waitUntil(fresh.then((r) => keepApp(r.clone())).catch(() => {}))
  const saved = await caches.match('/app', { cacheName: SHELL })
  if (!saved) return fresh.catch(() => offline())
  return Promise.race([fresh.catch(() => saved), new Promise((done) => setTimeout(() => done(saved), SLOW_MS))])
}

const offline = () => caches.match(OFFLINE).then((r) => r || Response.error())

/** Scripts and styles are named by their content, so a kept one is never stale; Tuck's pictures may be, so the network is asked first. */
async function asset(request, keptFirst) {
  const cache = await caches.open(SHELL)
  const kept = await cache.match(request)
  if (kept && keptFirst) return kept
  try {
    const response = await fetch(request)
    if (response.ok) await cache.put(request, response.clone()).catch(() => {})
    return response
  } catch (error) {
    if (kept) return kept
    throw error
  }
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return
  if (event.request.mode === 'navigate') {
    event.respondWith(url.pathname === '/app' ? openApp(event) : fetch(event.request).catch(offline))
    return
  }
  const named = url.pathname.startsWith('/_next/static/')
  if (named || url.pathname.startsWith('/tuck/')) event.respondWith(asset(event.request, named))
})

self.addEventListener('message', (event) => {
  if (event.data === 'keep-app') event.waitUntil(fetch('/app').then(keepApp).catch(() => {}))
})

// ── Reminders ────────────────────────────────────────────────────────────
self.addEventListener('push', (event) => {
  let r = {}
  try { r = event.data ? event.data.json() : {} } catch { r = { title: 'Acture', body: event.data && event.data.text() } }
  // Done and Snooze where the platform offers buttons (macOS and Android
  // Chrome do; iOS shows the notification without them).
  const actions = r.kind ? [
    ...(r.kind === 'todo' ? [{ action: 'done', title: 'Done' }] : []),
    { action: 'snooze', title: 'Snooze 10 min' },
  ] : []
  event.waitUntil(self.registration.showNotification(r.title || 'Acture', {
    body: r.body || '',
    tag: r.tag || 'acture',
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-96.png',
    data: r,
    actions,
    requireInteraction: !!r.kind,
  }))
})

/** The route that ticks off or puts off what a notification is about. */
function act(r, action) {
  const json = (url, body) => fetch(url, { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (action === 'done' && r.kind === 'todo') {
    return r.itemType === 'Habit' ? json('/api/habits/' + r.id, { completed: true }) : json('/api/todos/' + r.id, { done: true })
  }
  if (action === 'snooze') {
    return json((r.kind === 'event' ? '/api/events/' : '/api/todos/') + r.id, { snoozeMinutes: 10 })
  }
  return Promise.resolve()
}

self.addEventListener('notificationclick', (event) => {
  const r = event.notification.data || {}
  event.notification.close()
  if (event.action) {
    event.waitUntil(act(r, event.action).catch(() => {}))
    return
  }
  // Anywhere else on it: the app, brought forward if it is already open.
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      const open = wins.find((w) => new URL(w.url).pathname.startsWith('/app'))
      if (open) return open.focus()
      return self.clients.openWindow(r.url || '/app')
    }),
  )
})
