'use client'

import { safeGet, safeRemove, safeSet } from '@/lib/storage'
import { systemZone } from '@/lib/zone-offset'

/**
 * Tells the server which zone this device is in, for the things it does with
 * no device asking: pushed reminders, a snooze from a notification, an AI
 * client over MCP.
 *
 * There is one saved zone and there may be two devices that disagree (a phone
 * whose zone was chosen by hand). If each corrected it on every load it would
 * flip all day, so a device speaks up only when there is none saved or when
 * its own zone is not the one it last reported: the last to move wins.
 */
const REPORTED_KEY = 'acture-zone-reported'

export function zoneToReport(i: { saved: string | null; device: string | undefined; reported: string | null; remembers: boolean }): string | null {
  if (!i.device || i.device === i.saved) return null
  if (!i.saved) return i.device
  // With storage blocked every load would look like the first.
  return i.remembers && i.device !== i.reported ? i.device : null
}

/** Saves this device's zone if it should be. Returns the settings as they then stand, or null when nothing was sent. The pin is never touched. */
export async function reportZone<T extends { timeZone: string | null }>(settings: T): Promise<T | null> {
  const device = systemZone()
  safeSet('local', `${REPORTED_KEY}-test`, '1')
  const remembers = safeGet('local', `${REPORTED_KEY}-test`) === '1'
  safeRemove('local', `${REPORTED_KEY}-test`)
  const zone = zoneToReport({ saved: settings.timeZone, device, reported: safeGet('local', REPORTED_KEY), remembers })
  if (!zone) {
    if (device && device === settings.timeZone) safeSet('local', REPORTED_KEY, device)
    return null
  }
  const res = await fetch('/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ timeZone: zone }) }).catch(() => null)
  if (!res?.ok) return null
  safeSet('local', REPORTED_KEY, zone)
  return ((await res.json()) as { settings: T }).settings
}
