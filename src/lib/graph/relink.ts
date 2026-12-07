import { createEdge, deleteEdge, getEdges, getNodes } from '@/lib/graph/queries'

/**
 * Moves `nodeId` into a list, or out of every list when `targetId` is null.
 *
 * Membership is an edge, so that the assistant and the planner see the same
 * thing the sidebar does. Only links to lists of the kinds given are cut — a
 * to-do related to something else entirely keeps that link. Used for to-dos,
 * events (both into a Project or a Goal) and projects (into a Goal).
 */
export async function relink(userId: number, nodeId: number, targetId: number | null, kinds: string[]) {
  const [nodes, edges] = await Promise.all([getNodes(userId), getEdges(userId)])
  const typeById = new Map(nodes.map((n) => [n.id, n.type]))
  if (targetId !== null && !kinds.includes(typeById.get(targetId) ?? '')) return false

  let linked = false
  for (const e of edges) {
    if (e.type === 'scheduled-for') continue
    const other = e.sourceId === nodeId ? e.targetId : e.targetId === nodeId ? e.sourceId : null
    if (other === null || !kinds.includes(typeById.get(other) ?? '')) continue
    if (other === targetId && !linked) { linked = true; continue }
    await deleteEdge(userId, e.id)
  }
  if (targetId !== null && !linked) await createEdge(userId, nodeId, targetId, 'part-of')
  return true
}
