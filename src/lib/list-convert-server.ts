import { deleteEdge, getEdges, getNodeById, getNodes, setNodeType, updateNode } from '@/lib/graph/queries'
import { planConversion, type ListKind } from '@/lib/list-convert'

/**
 * Turns a project into an area or back, in the database (the rules are in
 * src/lib/list-convert.ts). Shared by the screen's route and the MCP tools.
 */
export async function convertList(userId: number, id: number, to: ListKind):
  Promise<{ ok: true; freedProjects: number[] } | { ok: false; reason: 'not-found' | 'same' }> {
  const list = await getNodeById(userId, id)
  if (!list || (list.type !== 'Project' && list.type !== 'Goal')) return { ok: false, reason: 'not-found' }
  const [nodes, edges] = await Promise.all([getNodes(userId), getEdges(userId)])
  const plan = planConversion(list, to, nodes, edges)
  if (!plan) return { ok: false, reason: 'same' }
  for (const edgeId of plan.dropEdges) await deleteEdge(userId, edgeId)
  for (const t of plan.tasks) await updateNode(userId, t.id, t.properties)
  await updateNode(userId, id, plan.properties)
  await setNodeType(userId, id, plan.type)
  return { ok: true, freedProjects: plan.freedProjects }
}
