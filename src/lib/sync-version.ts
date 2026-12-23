import { and, count, eq, max, ne, sql } from 'drizzle-orm'
import { getDb } from '@/lib/db'
import { edges, nodes, proposals } from '@/lib/db/schema'
import { KEY_TYPE } from '@/lib/db/sealed'

/**
 * A fingerprint of everything the user has: it changes whenever anything does.
 *
 * Counts and the highest ids catch what was added, deleted or linked. Edits are
 * caught by adding up every row's time, not by the latest one: a second edit
 * within the same moment, or stamped by a server whose clock is behind, leaves
 * the latest as it was. julianday reads both ways a time is stored here, and
 * counting from 2025 keeps the sum a safe whole number.
 *
 * Read it before the data it is to describe: a change in between then costs one
 * reload too many, never one too few.
 */
export async function versionOf(userId: number): Promise<string> {
  const db = getDb()
  const [n, e, p] = await Promise.all([
    db.select({
      c: count(), i: max(nodes.id),
      u: sql<number>`cast(total((julianday(${nodes.updatedAt}) - 2460676.5) * 86400000) as integer)`,
    }).from(nodes).where(and(eq(nodes.userId, userId), ne(nodes.type, 'SyncOp'), ne(nodes.type, KEY_TYPE))).get(),
    db.select({ c: count(), i: max(edges.id) }).from(edges).where(eq(edges.userId, userId)).get(),
    db.select({ c: count() }).from(proposals).where(and(eq(proposals.userId, userId), eq(proposals.status, 'pending'))).get(),
  ])
  return [n?.c, n?.u, n?.i, e?.c, e?.i, p?.c].map((x) => x ?? '').join('|')
}
