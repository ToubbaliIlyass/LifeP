import { test } from 'node:test'
import assert from 'node:assert/strict'
import { liveSync } from './live-sync'

const tick = (ms = 0) => new Promise<void>((r) => setTimeout(r, ms))
const FAST = { check: 20, load: 20, stale: -1 }

/** A server and a screen; `on.load` decides what the network does to each load, in order. */
function world(loads: ((signal: AbortSignal) => Promise<void>)[] = []) {
  const w = { server: '1', screen: '', loads: 0, checks: 0, visible: true }
  const s = liveSync({
    version: async () => { w.checks++; return w.server },
    load: async (signal) => {
      const v = w.server
      await loads[w.loads++]?.(signal)
      signal.throwIfAborted()
      w.screen = v
      return v
    },
    visible: () => w.visible,
  }, FAST)
  return { w, s }
}
const hang = (signal: AbortSignal) => new Promise<void>((_, no) => signal.addEventListener('abort', () => no(new Error('aborted'))))
const ok = async () => {}

test('a load that fails is asked for again by the next check', async () => {
  const { w, s } = world([ok, async () => { throw new Error('offline') }])
  await s.reload()
  w.server = '2'
  await s.check(); await tick()
  assert.equal(w.screen, '1')
  await s.check(); await tick()
  assert.equal(w.screen, '2')
})

test('a load that hangs gives up, and the next check asks again', async () => {
  const { w, s } = world([ok, hang])
  await s.reload()
  w.server = '2'
  await s.check(); await tick(40)
  await s.check(); await tick()
  assert.equal(w.screen, '2')
})

test('a check that hangs does not stop the checking', async () => {
  let n = 0
  let loaded = 0
  const s = liveSync({ version: (sig) => (n++ ? Promise.resolve('2') : hang(sig).then(() => '')), load: async () => { loaded++; return '2' }, visible: () => true }, FAST)
  void s.check()
  await tick(40)
  await s.check(); await tick()
  assert.equal(loaded, 1)
})

test('a change between the load and the first check is seen', async () => {
  const { w, s } = world()
  await s.reload()
  w.server = '2'
  await s.check(); await tick()
  assert.equal(w.screen, '2')
})

test('loads never overlap: one asked for meanwhile runs after, so the newest answer is last', async () => {
  const { w, s } = world([() => tick(10)])
  const first = s.reload()
  w.server = '2'
  void s.reload()
  assert.equal(w.loads, 1)
  await first
  assert.equal(w.loads, 2)
  assert.equal(w.screen, '2')
})

test('waking drops what the old connection was still waiting for', async () => {
  const { w, s } = world([hang])
  void s.reload()
  await tick(2)
  s.wake()
  await tick(5)
  assert.equal(w.screen, '1')
})

test('nothing new means no load, and a hidden page asks nothing', async () => {
  const { w, s } = world()
  await s.reload()
  await s.check(); await s.check()
  assert.equal(w.loads, 1)
  w.visible = false
  await s.check()
  assert.equal(w.checks, 2)
})
