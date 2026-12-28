import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

/*
 * What is stored encrypted is encrypted and opened by the query modules alone.
 * A file that reaches the tables around them would write plain text, or read
 * ciphertext as if it were a name, so it fails here.
 */
const ALLOWED = [
  /^src\/lib\/db\//,
  /^src\/lib\/graph\/queries\.ts$/,
  // Counts, ids and times only: no content.
  /^src\/lib\/sync-version\.ts$/,
  // The demo sample, the made-up person Tuck is tried on, and the tools that work on the database as it is stored.
  /^scripts\/(seed|try-tuck|encrypt-data|backup-data|move-to-tables)\.ts$/,
  /\.test\.tsx?$/,
]

/** An import that gives a way to the database: the connection, the tables, or the driver. `inTransaction` alone is fine. */
function reaches(source: string): string | null {
  for (const [, type, names, from] of source.matchAll(/(?:import|export)\s+(type\s+)?([^'";]*?)\s*from\s*['"]([^'"]+)['"]/g)) {
    if (type) continue
    if (/^@libsql\/|^drizzle-orm\/libsql/.test(from)) return from
    if (/(^|\/)db\/schema$|^\.\/schema$/.test(from)) return from
    if (/(^@\/lib\/db|(^|\/)\.\.?\/db)(\/index)?$/.test(from) && !/^\{\s*inTransaction\s*\}$/.test(names)) return `${names} from ${from}`
  }
  const lazy = source.match(/(?:import|require)\(\s*['"](@libsql\/[^'"]+|@\/lib\/db(?:\/index|\/schema)?)['"]\s*\)/)
  return lazy ? lazy[1] : null
}

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.(tsx?|mjs|js)$/.test(e.name) ? [join(dir, e.name)] : []))

test('only the query modules reach the database', () => {
  const root = process.cwd()
  const around = [...files(join(root, 'src')), ...files(join(root, 'scripts'))]
    .map((f) => [relative(root, f), reaches(readFileSync(f, 'utf8'))] as const)
    .filter(([name, how]) => how && !ALLOWED.some((a) => a.test(name)))
  assert.deepEqual(around, [], 'read and write through src/lib/graph/queries.ts or src/lib/db/ (see src/lib/db/sealed.ts)')
})

test('the check sees the ways in', () => {
  for (const bad of [
    "import { getDb } from '@/lib/db'", "import { db, inTransaction } from '@/lib/db'", "import { nodes } from '@/lib/db/schema'",
    "import { createClient } from '@libsql/client'", "const { db } = await import('@/lib/db')",
  ]) assert.ok(reaches(bad), bad)
  for (const fine of ["import { inTransaction } from '@/lib/db'", "import type { Node } from '@/lib/db/schema'", "import { getNodes } from '@/lib/graph/queries'"]) assert.equal(reaches(fine), null, fine)
})
