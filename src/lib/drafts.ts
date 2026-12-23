import { uuid } from '@/lib/uuid'
import { safeGet, safeRemove, safeSet } from '@/lib/storage'
import type { Todo } from '@/lib/todos'

/**
 * What is being typed in this tab, stored on the device as it is typed, so a
 * page that goes away in the middle of it (closed, killed by the phone) does
 * not take it along. Each tab keeps its own, and holds a lock for as long as
 * it lives: a draft whose tab is gone is one that was left behind.
 */
const PREFIX = 'acture-draft-v1:'
const TAB = 'acture-tab'
const lockOf = (tab: string) => `${TAB}:${tab}`

function thisTab(): string {
  let tab = safeGet('session', TAB)
  if (!tab) safeSet('session', TAB, (tab = uuid()))
  return tab
}

export function keepDraft(user: number, d: Todo | null) {
  const key = `${PREFIX}${user}:${thisTab()}`
  if (d && (d.title.trim() || d.notes.trim() || d.checklist.length)) safeSet('local', key, JSON.stringify(d))
  else safeRemove('local', key)
}

const take = (key: string): Todo[] => {
  const kept = safeGet('local', key)
  safeRemove('local', key)
  try { return kept ? [JSON.parse(kept) as Todo] : [] } catch { return [] }
}

/** Drafts left behind by this tab before a reload, or by tabs since closed. Each is handed out once. */
export async function lostDrafts(user: number): Promise<Todo[]> {
  const mine = thisTab()
  // At once, before this page starts keeping a draft of its own.
  const found = take(`${PREFIX}${user}:${mine}`)
  // Without locks there is no telling whether another tab still has its draft open.
  if (!navigator.locks) return found
  void navigator.locks.request(lockOf(mine), () => new Promise(() => {}))
  const held = new Set((await navigator.locks.query()).held?.map((l) => l.name))
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith(`${PREFIX}${user}:`) && !key.endsWith(mine) && !held.has(lockOf(key.slice(key.lastIndexOf(':') + 1)))) found.push(...take(key))
    }
  } catch { /* no storage, nothing kept */ }
  return found
}
