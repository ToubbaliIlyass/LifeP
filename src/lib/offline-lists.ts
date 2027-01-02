import type { TodosPayload } from '@/lib/todos'

/*
 * The lists as last loaded, kept on this device so Acture opens without a
 * connection. In Cache Storage, not localStorage: a big copy there could use up
 * the room unsent changes need. Every failure is ignored — this is a copy.
 */
const LISTS = 'acture-lists'
const KEY = '/offline/lists'

export function saveLists(d: TodosPayload): void {
  if (typeof caches === 'undefined') return
  void caches.open(LISTS).then((c) => c.put(KEY, new Response(JSON.stringify(d)))).catch(() => {})
}

export async function readLists(): Promise<TodosPayload | null> {
  try {
    const res = await (await caches.open(LISTS)).match(KEY)
    return res ? ((await res.json()) as TodosPayload) : null
  } catch { return null }
}

/** Signed out: the saved lists and the saved app page go. */
export function forgetLists(): void {
  if (typeof caches === 'undefined') return
  for (const name of [LISTS, 'acture-shell-v1']) void caches.delete(name).catch(() => {})
}
