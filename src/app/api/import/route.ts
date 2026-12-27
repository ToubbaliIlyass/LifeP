import { getCurrentUser, unauthorized } from '@/lib/auth/getCurrentUser'
import { createNode, getNodes, restoreEdge, updateNode } from '@/lib/graph/queries'
import { inTransaction } from '@/lib/db'
import { isStoredType } from '@/lib/db/tables'
import type { Node, Edge } from '@/lib/db/schema'

interface ImportPayload {
  version: number
  nodes: Node[]
  edges: Edge[]
}

/** Properties that hold another node's id (src/lib/availability.ts, src/lib/tasks.ts). */
const ID_KEYS = ['seriesId', 'itemId', 'sourceId', 'withIds', 'listIds', 'itemIds']

export async function POST(request: Request) {
  const user = await getCurrentUser()
  if (!user) return unauthorized()

  let payload: ImportPayload
  try {
    payload = await request.json() as ImportPayload
  } catch {
    return Response.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  if (!payload.version || !Array.isArray(payload.nodes) || !Array.isArray(payload.edges)) {
    return Response.json({ error: 'Invalid export format' }, { status: 400 })
  }

  const nodeIdMap = new Map<number, number>() // old ID → new ID
  let importedNodes = 0
  let importedEdges = 0
  /** What the file holds that Acture has no place for, by type: older versions kept notes and custom types. */
  const skipped: Record<string, number> = {}

  // All or nothing: a file that fails halfway must not leave half of itself behind, to be doubled by the retry.
  await inTransaction(async () => {
    const hasSettings = (await getNodes(user.id, { type: 'Settings' })).length > 0
    // Import nodes, mapping old IDs to new IDs
    for (const node of payload.nodes) {
      if (typeof node.type !== 'string') throw new Error('Something in the file has no type')
      // The settings already here are the ones in use; an account has one set.
      if (!isStoredType(node.type) || (node.type === 'Settings' && hasSettings)) {
        skipped[node.type] = (skipped[node.type] ?? 0) + 1
        continue
      }
      const created = await createNode(user.id, node.type, node.properties as Record<string, unknown>)
      nodeIdMap.set(node.id, created.id)
      importedNodes++
    }

    // Import edges, remapping source/target IDs
    // An old file may have a to-do in both a project and an area. It sits in one place now: the project, as the app showed it.
    const projects = new Set(payload.nodes.filter((n) => n.type === 'Project').map((n) => n.id))
    const inProject = (e: Edge) => projects.has(e.sourceId) || projects.has(e.targetId)
    for (const edge of [...payload.edges.filter(inProject), ...payload.edges.filter((e) => !inProject(e))]) {
      const newSource = nodeIdMap.get(edge.sourceId)
      const newTarget = nodeIdMap.get(edge.targetId)
      if (newSource && newTarget && await restoreEdge(user.id, newSource, newTarget)) importedEdges++
    }

    // Ids kept inside node data (a repeating to-do's series, what a learning record is about)
    // still name the old nodes: point them at the new ones, or the history and links fall apart.
    for (const node of payload.nodes) {
      if (!nodeIdMap.has(node.id)) continue
      const props = { ...(node.properties as Record<string, unknown>) }
      let changed = false
      for (const key of ID_KEYS) {
        const v = props[key]
        if (typeof v === 'number' && nodeIdMap.has(v)) { props[key] = nodeIdMap.get(v); changed = true }
        else if (Array.isArray(v)) { props[key] = v.map((x) => (typeof x === 'number' ? nodeIdMap.get(x) ?? x : x)); changed = true }
      }
      if (changed) await updateNode(user.id, nodeIdMap.get(node.id)!, props)
    }
  })

  return Response.json({ ok: true, importedNodes, importedEdges, skipped })
}
