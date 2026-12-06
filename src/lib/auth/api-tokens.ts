import { createHash, randomBytes } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { getDb } from '@/lib/db'
import { nodes, users } from '@/lib/db/schema'
import { isEmailAllowed, type CurrentUser } from './getCurrentUser'
import { devTestLogin } from './devTestUser'

/**
 * Personal access tokens: how an AI client (Claude Code, Claude Desktop)
 * reaches Acture's MCP server (src/app/api/mcp/route.ts) as you.
 *
 * Made in Settings and shown once. Only a SHA-256 of it is kept, with the
 * first characters to tell tokens apart, in an `ApiToken` node, which the
 * assistant, the export and the AI context all leave out. Revoking deletes the node.
 */
export const TOKEN_TYPE = 'ApiToken'
const PREFIX = 'acture_'

export const hashToken = (raw: string) => createHash('sha256').update(raw).digest('hex')

export function newToken() {
  const raw = PREFIX + randomBytes(32).toString('base64url')
  return { raw, hash: hashToken(raw), prefix: raw.slice(0, PREFIX.length + 4) }
}

/** The user a token belongs to, or null for a token that is wrong, revoked, or for someone no longer allowed in. */
export async function userForToken(raw: string): Promise<CurrentUser | null> {
  if (!raw.startsWith(PREFIX) || raw.length < 40) return null
  const db = getDb()
  const row = await db
    .select({ id: nodes.id, userId: nodes.userId, properties: nodes.properties })
    .from(nodes)
    .where(and(eq(nodes.type, TOKEN_TYPE), sql`json_extract(${nodes.properties}, '$.hash') = ${hashToken(raw)}`))
    .get()
  if (!row) return null
  const user = await db.select().from(users).where(eq(users.id, row.userId)).get()
  if (!user) return null
  // The same allowlist as signing in: taking someone off it shuts their tokens too.
  if (!devTestLogin() && !isEmailAllowed(user.email)) return null

  // When it was last used, at most once an hour, so Settings can show which tokens are alive.
  const p = row.properties as Record<string, unknown>
  const last = typeof p.lastUsedAt === 'string' ? Date.parse(p.lastUsedAt) : 0
  if (Date.now() - last > 60 * 60 * 1000) {
    await db.update(nodes).set({ properties: { ...p, lastUsedAt: new Date().toISOString() } }).where(eq(nodes.id, row.id)).run()
  }
  return { id: user.id, name: user.name, email: user.email }
}
