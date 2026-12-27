import { and, count, eq, sql } from 'drizzle-orm'
import { getDb } from '@/lib/db'
import { proposals } from '@/lib/db/schema'
import { TABLE_SPECS } from '@/lib/db/tables'

/**
 * A fingerprint of everything the user has: it changes whenever anything does.
 *
 * Counts and the highest ids catch what was added or deleted. Edits, and moves
 * from one list to another, are caught by adding up every row's times, not by
 * the latest one: a second edit within the same moment, or stamped by a server
 * whose clock is behind, leaves the latest as it was. julianday reads both ways
 * a time is stored here, and counting from 2025 keeps the sum a safe whole number.
 *
 * Read it before the data it is to describe: a change in between then costs one
 * reload too many, never one too few.
 */
const since = (column: string) => sql`total((julianday(${sql.identifier(column)}) - 2460676.5) * 86400000)`

export async function versionOf(userId: number): Promise<string> {
  const db = getDb()
  const parts = TABLE_SPECS.filter((x) => x.type !== 'SyncOp').map((x) =>
    sql`select count(*) as c, max(id) as i, ${since('updated_at')} as u, ${x.link ? since('linked_at') : sql`0`} as l from ${sql.identifier(x.name)} where user_id = ${userId}`)
  const [n, p] = await Promise.all([
    db.get<{ c: number; i: number; u: number; l: number }>(sql`select sum(c) as c, max(i) as i, cast(sum(u) as integer) as u, cast(sum(l) as integer) as l from (${sql.join(parts, sql` union all `)})`),
    db.select({ c: count() }).from(proposals).where(and(eq(proposals.userId, userId), eq(proposals.status, 'pending'))).get(),
  ])
  return [n?.c, n?.u, n?.i, n?.l, p?.c].map((x) => x ?? '').join('|')
}
