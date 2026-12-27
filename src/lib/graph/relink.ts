import { createEdge, deleteEdge, getEdges, getNodeById } from '@/lib/graph/queries'

/**
 * Moves `nodeId` into a list, or out of the one it is in when `targetId` is
 * null. Used for to-dos and events (into a Project or a Goal) and projects
 * (into a Goal): `kinds` says which. False when that list is not there.
 */
export async function relink(userId: number, nodeId: number, targetId: number | null, kinds: string[]) {
  if (targetId === null) {
    await deleteEdge(userId, nodeId)
    return true
  }
  if (!kinds.includes((await getNodeById(userId, targetId))?.type ?? '')) return false
  const [now] = await getEdges(userId, { sourceId: nodeId })
  if (now?.targetId !== targetId) await createEdge(userId, nodeId, targetId)
  return true
}
