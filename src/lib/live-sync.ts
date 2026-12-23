/**
 * Keeps the lists on screen equal to the server's, whatever the network does.
 *
 * What was loaded says which version it is (src/lib/sync-version.ts). Every
 * check compares the server's version with the one on screen, and only a load
 * that really arrived moves it: one that failed, hung or was overtaken leaves
 * them different, so the next check asks again. Nothing here can wait for
 * ever, and loads never overlap, so an old answer cannot land on a newer one.
 */
export interface SyncDeps {
  version: (signal: AbortSignal) => Promise<string>
  /** Loads the lists onto the screen and answers with their version. */
  load: (signal: AbortSignal) => Promise<string>
  visible: () => boolean
}

const CHECK_MS = 8_000
const LOAD_MS = 15_000
/** On waking, a request older than this was probably lost with the old connection. */
const STALE_MS = 2_000

interface Job { ctl: AbortController; since: number }

async function timed(job: Job, ms: number, fn: (signal: AbortSignal) => Promise<string>): Promise<string> {
  const timer = setTimeout(() => job.ctl.abort(), ms)
  try {
    const v = await fn(job.ctl.signal)
    job.ctl.signal.throwIfAborted()
    return v
  } finally {
    clearTimeout(timer)
  }
}

export function liveSync(d: SyncDeps, ms = { check: CHECK_MS, load: LOAD_MS, stale: STALE_MS }) {
  let shown: string | null = null
  let loading: Job | null = null
  let checking: Job | null = null
  let again = false
  let slow = 0
  const job = (): Job => ({ ctl: new AbortController(), since: Date.now() })

  async function reload(): Promise<void> {
    if (loading) { again = true; return }
    const mine = (loading = job())
    try {
      // A slow connection gets longer each time, or a big list would never arrive on it.
      shown = await timed(mine, Math.min(ms.load * 2 ** slow, ms.load * 4), d.load)
      slow = 0
    } catch {
      if (mine.ctl.signal.aborted) slow++
    }
    if (loading === mine) loading = null
    if (again && !loading) { again = false; await reload() }
  }

  async function check(): Promise<void> {
    if (checking || !d.visible()) return
    const mine = (checking = job())
    try {
      const v = await timed(mine, ms.check, d.version)
      if (v !== shown && !loading) void reload()
    } catch { /* the next check asks again */ }
    if (checking === mine) checking = null
  }

  /** Back in view, back online, unfrozen: do not wait on a request the old connection took with it. */
  function wake(): void {
    const old = Date.now() - ms.stale
    if (checking && checking.since < old) { checking.ctl.abort(); checking = null }
    if (loading && loading.since < old) { loading.ctl.abort(); loading = null }
    void check()
  }

  return { reload, check, wake }
}
