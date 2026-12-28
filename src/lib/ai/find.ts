import { normalise, significant } from '@/lib/day-log'

/**
 * Finding things the way people name them: any of the words, in any order,
 * whatever their ending. "thumbnail video" finds "Edit video thumbnails".
 *
 * Best first: the most words found, those in the name counting double, open
 * before done. Empty when no word is found.
 */
export function findByWords<T extends { properties: unknown }>(nodes: T[], query: string): T[] {
  const asked = [...significant(normalise(query))]
  return nodes
    .map((n) => {
      const p = (n.properties ?? {}) as Record<string, unknown>
      const name = significant(normalise(String(p.name ?? p.title ?? '')))
      const rest = significant(normalise(JSON.stringify(Object.values(p)).replace(/\\[nrt]/g, ' ')))
      const score = asked.reduce((sum, w) => sum + (name.has(w) ? 2 : rest.has(w) ? 1 : 0), 0)
      return { n, score: score && score + (p.status === 'done' ? 0 : 0.5) }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.n)
}
