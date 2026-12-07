import { getCurrentUser, unauthorized, viaToken } from '@/lib/auth/getCurrentUser'
import { newToken, TOKEN_TYPE } from '@/lib/auth/api-tokens'
import { createNode, getNodes } from '@/lib/graph/queries'

/*
 * Personal access tokens for the MCP server (src/lib/auth/api-tokens.ts).
 * Only a signed-in session manages them: a token can never make, list or
 * revoke tokens, even its own.
 */

/** The tokens, without anything that could be used: name, the first characters, when made and last used. */
export async function GET() {
  if (viaToken()) return unauthorized()
  const user = await getCurrentUser()
  if (!user) return unauthorized()
  const tokens = (await getNodes(user.id))
    .filter((n) => n.type === TOKEN_TYPE)
    .map((n) => {
      const p = n.properties as Record<string, unknown>
      return { id: n.id, name: String(p.name ?? 'Token'), prefix: String(p.prefix ?? ''), createdAt: n.createdAt, lastUsedAt: typeof p.lastUsedAt === 'string' ? p.lastUsedAt : null }
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  return Response.json({ tokens })
}

/** A new token: { name }. The token itself is in this answer and nowhere else, ever. */
export async function POST(request: Request) {
  if (viaToken()) return unauthorized()
  const user = await getCurrentUser()
  if (!user) return unauthorized()
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const name = (typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'Claude').slice(0, 60)
  const { raw, hash, prefix } = newToken()
  const node = await createNode(user.id, TOKEN_TYPE, { name, hash, prefix })
  return Response.json({ ok: true, id: node.id, token: raw, prefix })
}
