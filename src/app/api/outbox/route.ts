import { getCurrentUser, unauthorized } from '@/lib/auth/getCurrentUser'
import { applyOps, type SentOp } from '@/lib/sync-ops'

const isOp = (o: unknown): o is SentOp => {
  const x = o as Partial<SentOp> | null
  return !!x && typeof x.id === 'string' && typeof x.method === 'string' && typeof x.path === 'string'
    && Array.isArray(x.on) && (x.body === undefined || (typeof x.body === 'object' && x.body !== null))
}

/**
 * Changes made on a device, in order: { user, ops }. Answers with { results },
 * one per change, in the words of the route it went through. See src/lib/sync-ops.ts.
 *
 * `user` is whose lists they were made in. A sign-in can change under an open
 * tab, and one person's changes must never land in another's lists.
 */
export async function POST(request: Request) {
  const user = await getCurrentUser()
  if (!user) return unauthorized()
  const body = (await request.json().catch(() => null)) as { user?: unknown; ops?: unknown } | null
  if (!body || !Array.isArray(body.ops) || body.ops.length > 50 || !body.ops.every(isOp)) return Response.json({ error: 'Invalid changes' }, { status: 400 })
  if (body.user !== user.id) return Response.json({ error: 'Signed in as someone else' }, { status: 409 })
  return Response.json({ results: await applyOps(user, body.ops) })
}
