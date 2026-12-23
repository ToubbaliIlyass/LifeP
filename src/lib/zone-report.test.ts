import { test } from 'node:test'
import assert from 'node:assert/strict'
import { zoneToReport } from './zone-report'

const base = { saved: null as string | null, device: 'Africa/Casablanca' as string | undefined, reported: null as string | null, remembers: true }

test('a missing zone is filled in, and one already right is left alone', () => {
  assert.equal(zoneToReport(base), 'Africa/Casablanca')
  assert.equal(zoneToReport({ ...base, saved: 'Africa/Casablanca' }), null)
  assert.equal(zoneToReport({ ...base, device: undefined }), null)
})

test('two devices that disagree do not take turns', () => {
  let saved: string | null = null
  const reported: Record<string, string | null> = { mac: null, phone: null }
  const zones: Record<string, string> = { mac: 'Africa/Casablanca', phone: 'Europe/London' }
  let writes = 0
  for (const d of ['mac', 'phone', 'mac', 'phone', 'mac', 'phone']) {
    const z = zoneToReport({ saved, device: zones[d], reported: reported[d], remembers: true })
    if (z) { saved = z; reported[d] = z; writes++ }
  }
  assert.equal(writes, 2)
  // Travelling with one of them does count.
  assert.equal(zoneToReport({ saved, device: 'Europe/Paris', reported: reported.mac, remembers: true }), 'Europe/Paris')
})

test('a browser that cannot remember only fills a gap', () => {
  assert.equal(zoneToReport({ ...base, saved: 'Europe/London', remembers: false }), null)
  assert.equal(zoneToReport({ ...base, remembers: false }), 'Africa/Casablanca')
})
