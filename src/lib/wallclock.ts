import { isTimeZone, offsetMinutes, shiftedTo, systemZone } from '@/lib/zone-offset'

/**
 * The time on the user's wall, in the browser.
 *
 * Two things can make a device's own answer wrong, and they are kept apart:
 *
 *   the zone    its time-zone data can be older than the law, as with
 *               Morocco's return to UTC+0. src/lib/zone-offset.ts knows the
 *               right offset; `wallOf()` applies it to any instant.
 *   the clock   someone whose phone showed the wrong hour may have set it by
 *               hand, which makes Date.now() itself an hour out. The server's
 *               time, read off ordinary responses, shows that; `instantNow()`
 *               is now with it put right.
 *
 * `wallNow()` is both: a Date whose local fields (getHours, getDate, …) are
 * the wall clock. Everything written in terms of local fields — date strings,
 * minutes past midnight, the calendar's now line — is then right without
 * knowing any of this. A stored instant goes through `wallOf()` only: it was
 * true when it was stored, so the clock's error has no business in it.
 *
 * shortcut: a wall time that falls in the hour the device's own (old) data
 * skips cannot be held in its local fields and reads an hour late. That is one
 * hour, at night, on the day its data changes the clocks.
 */

const STORAGE_KEY = 'acture-time-zone'
/** Fired on window when the clock the screen reads changes: a zone pinned, or the device's clock found to be out. */
export const CLOCK_CHANGED = 'acture:clock-changed'
const announce = () => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(CLOCK_CHANGED)) }

function stored(): string | null {
  if (typeof window === 'undefined') return null
  try {
    const z = window.localStorage.getItem(STORAGE_KEY)
    return isTimeZone(z) ? z : null
  } catch {
    return null
  }
}

/** Read from this device first, so the first paint is already right; settings confirm it. */
let pinned: string | null = stored()

/** Pins the zone (or unpins it with null), and remembers it on this device. */
export function setClockZone(zone: string | null) {
  const before = pinned
  pinned = isTimeZone(zone) ? zone : null
  if (typeof window === 'undefined') return
  try {
    if (pinned) window.localStorage.setItem(STORAGE_KEY, pinned)
    else window.localStorage.removeItem(STORAGE_KEY)
  } catch { /* storage blocked: the pin still holds for this page */ }
  if (pinned !== before) announce()
}

/** The zone the user lives in: the pinned one, else what the browser says. */
export function clockZone(): string | undefined {
  return pinned ?? systemZone()
}

// ── The device's own clock ───────────────────────────────────────────────

/** Less than this is ordinary drift, or a slow connection, and is left alone. */
const DRIFT_MS = 2 * 60_000
/** An answer that took longer says too little about when it was sent. */
const SLOW_MS = 10_000

/** Milliseconds to add to this device's clock to get the true time; 0 unless it is well out. Kept for the page only, so a clock put right is believed at once. */
let skew = 0
export const clockSkew = () => skew

/** Now, as a true instant. For anything stored or compared with what is stored. */
export const instantNow = () => new Date(Date.now() + skew)

/** Takes the server's time against this device's for the same moment. */
export function adoptServerTime(server: number, device: number) {
  const out = server - device
  const next = Math.abs(out) < DRIFT_MS ? 0 : out
  // Seconds of jitter from one answer to the next are not a change.
  if (next !== 0 && skew !== 0 && Math.abs(next - skew) < 5_000) return
  if (next === skew) return
  skew = next
  announce()
}

/** Taken just before a request, for noteServerTime(). */
export const startSample = () => ({ mono: performance.now(), wall: Date.now() })

/** Reads the server's time off any response of ours. Call it as soon as the response arrives. */
export function noteServerTime(res: Response, sent: { mono: number; wall: number }) {
  const date = Date.parse(res.headers.get('date') ?? '')
  // A cached answer carries the time it was made.
  if (Number.isNaN(date) || Number(res.headers.get('age') ?? 0) > 0) return
  const device = Date.now()
  const took = performance.now() - sent.mono
  // Slow, asleep in between, or the clock was moved while it was on its way: the next one will do.
  if (took > SLOW_MS || Math.abs(device - sent.wall - took) > 2_000) return
  // The header is in whole seconds, and half the round trip old.
  adoptServerTime(date + 500 + took / 2, device)
}

// ── The wall ─────────────────────────────────────────────────────────────

/** An instant, as a Date whose local fields read the user's wall clock at it. */
export function wallOf(at: Date): Date {
  const zone = clockZone()
  if (!zone || Number.isNaN(at.getTime())) return at
  if (offsetMinutes(zone, at) === -at.getTimezoneOffset()) return at
  const w = shiftedTo(zone, at)
  return new Date(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate(), w.getUTCHours(), w.getUTCMinutes(), w.getUTCSeconds(), w.getUTCMilliseconds())
}

/** Now, as a Date whose local fields read the user's wall clock. */
export function wallNow(): Date {
  return wallOf(instantNow())
}

/**
 * The fixed offsets offered in Settings. IANA writes them with the sign
 * reversed — Etc/GMT-1 is UTC+1 — which is exactly the kind of thing that
 * belongs in one place.
 */
export const FIXED_ZONES: { zone: string; label: string }[] = Array.from({ length: 27 }, (_, i) => {
  const offset = i - 12
  const zone = offset === 0 ? 'Etc/UTC' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`
  return { zone, label: `UTC${offset >= 0 ? `+${offset}` : `−${Math.abs(offset)}`}` }
})
