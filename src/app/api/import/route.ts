import { getCurrentUser, unauthorized } from '@/lib/auth/getCurrentUser'
import { createNode, createEdge, updateNode } from '@/lib/graph/queries'
import { inTransaction } from '@/lib/db'
import { KEY_TYPE } from '@/lib/db/sealed'
import { createNodeType, nodeTypeExists } from '@/lib/db/node-types'
import type { Node, Edge, NodeType } from '@/lib/db/schema'

interface ImportPayload {
  version: number
  nodes: Node[]
  edges: Edge[]
  nodeTypes: NodeType[]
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
  let importedTypes = 0

  // All or nothing: a file that fails halfway must not leave half of itself behind, to be doubled by the retry.
  await inTransaction(async () => {
    // Import custom node types first
    for (const nt of payload.nodeTypes ?? []) {
      if (!nt.isBuiltin && !await nodeTypeExists(user.id, nt.name)) {
        await createNodeType(user.id, nt.name, nt.schema as Record<string, unknown>)
        importedTypes++
      }
    }

    // Import nodes, mapping old IDs to new IDs
    for (const node of payload.nodes) {
      // A key record is never part of a backup: one that is in a file is not taken.
      if (node.type === KEY_TYPE) continue
      const created = await createNode(user.id, node.type, node.properties as Record<string, unknown>)
      nodeIdMap.set(node.id, created.id)
      importedNodes++
    }

    // Import edges, remapping source/target IDs
    for (const edge of payload.edges) {
      const newSource = nodeIdMap.get(edge.sourceId)
      const newTarget = nodeIdMap.get(edge.targetId)
      if (newSource && newTarget) {
        await createEdge(user.id, newSource, newTarget, edge.type, edge.properties as Record<string, unknown>)
        importedEdges++
      }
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

  return Response.json({ ok: true, importedNodes, importedEdges, importedTypes })
}
