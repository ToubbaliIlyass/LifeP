import type { Edge, Node } from '@/lib/db/schema'

/**
 * Turning a project into an area, or an area into a project.
 *
 * In the graph a project is a `Project` node and an area a `Goal`; membership
 * is an edge between a thing and its list (src/lib/todos.ts, containerOf). So
 * the change is the node's type, the fields each type keeps under its own
 * name, and the edges that would no longer make sense:
 *
 *   project → area   An area cannot sit inside another area, so the project's
 *                    own area link goes. Areas have no headings, so the
 *                    headings go, and its to-dos are no longer under one.
 *                    Its to-dos (and events) stay with it.
 *   area → project   A project cannot hold projects, so the area's projects
 *                    move out to "no area", as they are. Its own to-dos stay
 *                    with it and become the project's.
 *
 * Pure, so the rules can be tested without a database; the route applies it.
 */

export type ListKind = 'area' | 'project'

export interface ConversionPlan {
  /** The node's type from now on. */
  type: 'Goal' | 'Project'
  /** Its properties from now on. */
  properties: Record<string, unknown>
  /** Edges that no longer make sense, by id. */
  dropEdges: number[]
  /** To-dos whose heading went with the project's headings: their properties from now on. */
  tasks: { id: number; properties: Record<string, unknown> }[]
  /** Projects that move out to "no area" (area → project only). */
  freedProjects: number[]
}

const props = (n: Node) => ({ ...(n.properties as Record<string, unknown>) })

/** The other end of an edge from `id`, or null when the edge does not touch it. */
const otherEnd = (e: Edge, id: number) => (e.sourceId === id ? e.targetId : e.targetId === id ? e.sourceId : null)

export function planConversion(list: Node, to: ListKind, nodes: Node[], edges: Edge[]): ConversionPlan | null {
  const from: ListKind | null = list.type === 'Goal' ? 'area' : list.type === 'Project' ? 'project' : null
  if (!from || from === to) return null
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const p = props(list)
  const dropEdges: number[] = []
  const tasks: ConversionPlan['tasks'] = []
  const freedProjects: number[] = []

  if (to === 'area') {
    // The deadline is called targetDate on an area.
    if (typeof p.dueDate === 'string') p.targetDate = p.dueDate
    delete p.dueDate
    delete p.headings
    for (const e of edges) {
      if (e.type === 'scheduled-for') continue
      const other = otherEnd(e, list.id)
      if (other === null) continue
      const node = byId.get(other)
      // Its own area: areas do not nest.
      if (node?.type === 'Goal') dropEdges.push(e.id)
      // Its to-dos keep their place but lose their heading.
      if (node?.type === 'Task') {
        const tp = props(node)
        if (typeof tp.headingId === 'string') {
          delete tp.headingId
          tasks.push({ id: node.id, properties: tp })
        }
      }
    }
    return { type: 'Goal', properties: p, dropEdges, tasks, freedProjects }
  }

  if (typeof p.targetDate === 'string') p.dueDate = p.targetDate
  delete p.targetDate
  for (const e of edges) {
    if (e.type === 'scheduled-for') continue
    const other = otherEnd(e, list.id)
    if (other === null) continue
    // Its projects move out to "no area": a project cannot hold projects.
    if (byId.get(other)?.type === 'Project') {
      dropEdges.push(e.id)
      freedProjects.push(other)
    }
  }
  return { type: 'Project', properties: p, dropEdges, tasks, freedProjects }
}
