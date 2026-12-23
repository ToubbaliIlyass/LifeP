import { getCurrentUser, unauthorized } from '@/lib/auth/getCurrentUser'
import { sql } from 'drizzle-orm'
import { getDb } from '@/lib/db'
import { createNode, createEdge, getNodeById, restoreNode } from '@/lib/graph/queries'

/**
 * Puts back a node that was just deleted, along with the edges cascaded away
 * with it.
 *
 * The node returns under the id it had, so everything that knows it by that id
 * (another device, a change still on its way) finds it again; under a new one
 * only if that id is taken, and then each surviving edge is rewired to it. Edges whose *other* end has since been
 * deleted are skipped rather than failing the whole restore: getting the node
 * back matters more than recovering every link.
 */
export async function POST(request: Request) {
  const user = await getCurrentUser()
  if (!user) return unauthorized()

  const body = (await request.json()) as {
    type?: string
    properties?: Record<string, unknown>
    /** Ids here refer to the deleted node, and are rewritten to its new id. */
    edges?: { sourceId: number; targetId: number; type: string; properties?: Record<string, unknown> }[]
    previousId?: number
    /** The time slots that were this to-do's alone, deleted with it. */
    slots?: Record<string, unknown>[]
  }

  if (!body.type) return Response.json({ error: 'type is required' }, { status: 400 })

  // Only an id the database has given out before: a made-up one could use up every id there is.
  const last = await getDb().get<{ seq: number }>(sql`select seq from sqlite_sequence where name = 'nodes'`)
  const before = body.previousId
  const node = Number.isInteger(before) && before! > 0 && before! <= (last?.seq ?? 0)
    ? await restoreNode(user.id, before!, body.type, body.properties ?? {})
    : await createNode(user.id, body.type, body.properties ?? {})

  let restoredEdges = 0
  for (const e of body.edges ?? []) {
    const sourceId = e.sourceId === body.previousId ? node.id : e.sourceId
    const targetId = e.targetId === body.previousId ? node.id : e.targetId

    const [src, tgt] = await Promise.all([
      sourceId === node.id ? node : getNodeById(user.id, sourceId),
      targetId === node.id ? node : getNodeById(user.id, targetId),
    ])
    if (!src || !tgt) continue

    await createEdge(user.id, sourceId, targetId, e.type, e.properties ?? {})
    restoredEdges++
  }

  for (const slot of node.type === 'Task' && Array.isArray(body.slots) ? body.slots : []) {
    const block = await createNode(user.id, 'TimeBlock', slot)
    await createEdge(user.id, block.id, node.id, 'scheduled-for')
  }

  return Response.json({ ok: true, node, restoredEdges })
}
