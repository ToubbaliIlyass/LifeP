import { isTimeZone, shiftedTo, systemZone } from '@/lib/zone-offset'

/**
 * What the time is where the user is.
 *
 * The planner used the server's clock, and once deployed the server is in
 * UTC: "now" was an hour out for someone in Morocco, and in the hour around
 * midnight "today" was the wrong day altogether — so it planned into hours
 * that had gone, or refused a day that had not started. Every planning path
 * asks this instead, with the zone the browser reports or the one saved with
 * the user's location, and falls back to the server's own clock only when
 * neither is known.
 */
export interface UserClock {
  /** YYYY-MM-DD, in the user's zone. */
  date: string
  /** Minutes past midnight, in the user's zone. */
  minutes: number
  /** The zone this was read in, when one was known. */
  zone?: string | null
}

export { isTimeZone }

export function clockIn(zone?: string | null, at: Date = new Date()): UserClock {
  // No zone known: the machine's own, which can be out of date as well.
  const known = isTimeZone(zone) ? zone : null
  const wall = shiftedTo(known ?? systemZone() ?? 'UTC', at)
  return {
    date: wall.toISOString().slice(0, 10),
    minutes: wall.getUTCHours() * 60 + wall.getUTCMinutes(),
    ...(known ? { zone: known } : {}),
  }
}

/**
 * The zone a request speaks for: the one pinned in Settings, then the one the
 * browser sent, then the one saved with the location. Pinned comes first
 * because it was chosen by hand. A zone's offset comes from zone-offset.ts.
 */
export function zoneFor(
  requested: string | null | undefined,
  saved: string | null | undefined,
  pinned?: string | null,
): string | null {
  if (isTimeZone(pinned)) return pinned
  if (isTimeZone(requested)) return requested
  if (isTimeZone(saved)) return saved
  return null
}

/** Now on the user's wall clock, as reminders write it: YYYY-MM-DDTHH:MM. See src/lib/reminders.ts. */
export function momentIn(zone: string | null, at: Date = new Date()): string {
  const c = clockIn(zone, at)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${c.date}T${p(Math.floor(c.minutes / 60))}:${p(c.minutes % 60)}`
}
