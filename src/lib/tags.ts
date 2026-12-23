import type { Todo, TodoList } from '@/lib/todos'

/**
 * Tags, to-do and project together. A project's tag applies to everything in
 * it, without being written on each to-do. Pure (tags.test.ts).
 */

/** A to-do's own tags, and those of the project it is in. An area passes none on. */
export function effectiveTags(t: Pick<Todo, 'tags' | 'listId'>, lists: TodoList[]): string[] {
  const list = lists.find((l) => l.id === t.listId)
  return list?.kind === 'project' && list.tags.length ? [...new Set([...t.tags, ...list.tags])] : t.tags
}

/**
 * The filter chips for a page's to-dos. A tag that reaches every one of them,
 * at least one through its project, tells none apart and is left out (on a
 * project's own page, its own tags). The one chosen always stays, to undo it.
 */
export function chipTags(pool: Todo[], lists: TodoList[], chosen: string | null = null): string[] {
  const rows = pool.map((t) => ({ own: t.tags, all: effectiveTags(t, lists) }))
  const useful = [...new Set(rows.flatMap((r) => r.all))].filter(
    (g) => g === chosen || !rows.every((r) => r.all.includes(g)) || rows.every((r) => r.own.includes(g)),
  )
  if (chosen && !useful.includes(chosen)) useful.push(chosen)
  return useful.sort()
}

/** What was typed into a tag box, added to what is there: "#home, garden" is two tags. */
export function addTags(tags: string[], raw: string): string[] {
  const typed = raw.split(/[,\s]+/).map((s) => s.replace(/^#/, '').trim().slice(0, 40)).filter(Boolean)
  return [...new Set([...tags, ...typed])]
}
