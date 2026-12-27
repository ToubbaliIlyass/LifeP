/**
 * Moves everything from `nodes` and `edges` into a table per kind of thing.
 * A dry run unless told otherwise. Read docs/database.md before running it on real data.
 *
 *   npx tsx scripts/move-to-tables.ts                            rehearse, and say what would be done
 *   npx tsx scripts/move-to-tables.ts --apply --backup <file>    do it
 *
 * The work is done on a private copy and compared there, old against new, with
 * the app's own code. Only when nothing differs, and only with --apply, are the
 * new tables written to the real database: made and filled in one go, or not at
 * all, and not if anything changed there meanwhile. The old tables are left as
 * they are. Takes TURSO_DATABASE_URL, TURSO_AUTH_TOKEN, ACTURE_MASTER_KEY (and
 * _PREVIOUS) from the environment; no .env file is read. Prints counts, never content.
 */
import { createClient, type Client, type InStatement, type InValue } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { parseArgs } from 'node:util'
import { backup, restore, verifyFresh } from '@/lib/db/backup'
import { SPECS } from '@/lib/db/tables'

const NEW = ['data_keys', 'items', ...new Set(SPECS.map((x) => x.name))]
/** Changes when anything in the old tables does, also a write that leaves `updated_at` alone. */
const PRINT = `(select count(*) || '/' || coalesce(max(id), 0) || '/' || total(julianday(updated_at)) || '/' || total(length(properties)) from nodes)
  || (select '/' || count(*) || '/' || coalesce(max(id), 0) from edges)`

const tablesOf = async (c: Client) => new Set((await c.execute("select name from sqlite_master where type = 'table'")).rows.map((r) => String(r.name)))
const rowsOf = async (c: Client, name: string) => {
  const { rows, columns } = await c.execute(`select * from ${name} order by ${name === 'lists' ? 'area_id is not null, rowid' : 'rowid'}`)
  return { columns, rows: rows.map((r) => columns.map((k) => r[k] as InValue)) }
}

async function main() {
  const { values: a } = parseArgs({ options: { apply: { type: 'boolean' }, backup: { type: 'string' } } })
  const url = process.env.TURSO_DATABASE_URL
  if (!url) throw new Error('Set TURSO_DATABASE_URL (for the local database: file:./data/lifep.db).')
  if (a.apply && !a.backup) throw new Error('--apply needs --backup <file>: take one with scripts/backup-data.ts.')
  if (a.apply) verifyFresh(a.backup!, url)
  const real = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN || undefined })
  console.log(`Database: ${url.split('?')[0]}`)

  const there = await tablesOf(real)
  if (!there.has('nodes')) throw new Error('There are no old tables here.')
  const made = there.has('items')
  if (made && (await real.execute('select 1 from items limit 1')).rows.length) throw new Error('The new tables already hold something: this was done before, or the new app has been used here. Nothing was changed.')
  // Drizzle keeps its own record here (a local database): the tables are made through it, or it would try to again.
  const byDrizzle = !made && there.has('__drizzle_migrations')
  const print = String((await real.execute(`select ${PRINT} as p`)).rows[0].p)

  const dir = mkdtempSync(join(tmpdir(), 'acture-move-'))
  try {
    // A copy, with the new tables made in it.
    const { file } = await backup(real, url, dir)
    process.env.TURSO_DATABASE_URL = `file:${join(dir, 'copy.db')}`
    process.env.TURSO_AUTH_TOKEN = ''
    const copy = createClient({ url: process.env.TURSO_DATABASE_URL })
    await migrate(drizzle(copy), { migrationsFolder: 'drizzle' })
    await restore(copy, file)

    // Imported once the address is the copy's: it connects as it loads.
    const { move, differences } = await import('@/lib/db/move')
    const { db } = await import('@/lib/db')
    const [{ file: open }] = await db.all<{ file: string }>('pragma database_list')
    if (!open.endsWith(join(basename(dir), 'copy.db'))) throw new Error('Not connected to the copy. Nothing was changed.')
    const moved = await move()
    console.log('Moved, on a copy:', moved.things, `${moved.links} of them placed in a list, an area or at a to-do`)
    const wrong = await differences(new Date().toISOString().slice(0, 10))
    if (wrong.length) throw new Error(`Old and new do not match, nothing was changed:\n${wrong.slice(0, 50).join('\n')}`)
    console.log('Old and new match: every item, and every list and reminder for a week either side of today.')
    if (!a.apply) return console.log('Dry run: nothing was written. Add --apply --backup <file>.')

    if (byDrizzle) await migrate(drizzle(real), { migrationsFolder: 'drizzle' })
    const statements: InStatement[] = [
      // Stops everything below if the old tables are not as they were copied: this is not JSON.
      { sql: `select case when ${PRINT} = ? then 1 else json('changed') end`, args: [print] },
    ]
    if (!made && !byDrizzle) for (const s of readFileSync('drizzle/0006_relational_tables.sql', 'utf8').split('--> statement-breakpoint')) statements.push(s.trim())
    const last = Number((await copy.execute("select seq from sqlite_sequence where name = 'items'")).rows[0]?.seq ?? 0)
    const contents = new Map<string, Awaited<ReturnType<typeof rowsOf>>>()
    for (const name of NEW) {
      const c = await rowsOf(copy, name)
      contents.set(name, c)
      for (const args of c.rows) statements.push({ sql: `insert into ${name} (${c.columns.join(', ')}) values (${c.columns.map(() => '?').join(', ')})`, args })
      // The highest id ever given out, so none is given again: used once and let go.
      const top = c.rows.length ? c.rows[c.rows.length - 1][0] : 0
      if (name === 'items' && last > Number(top) && c.rows.length) {
        statements.push({ sql: 'insert into items (id, user_id, kind) values (?, ?, ?)', args: [last, c.rows[0][c.columns.indexOf('user_id')], 'todo'] }, { sql: 'delete from items where id = ?', args: [last] })
      }
    }
    await real.batch(statements, 'write').catch((e) => {
      throw new Error(/malformed JSON/i.test(String(e)) ? 'Something was written to the database while this ran. Nothing was changed: run it again.' : `Nothing was changed: ${e instanceof Error ? e.message : String(e)}`)
    })
    for (const name of NEW) {
      const c = await rowsOf(real, name)
      if (JSON.stringify(c) !== JSON.stringify(contents.get(name))) throw new Error(`${name} did not read back as written. The old tables are untouched: go back to the earlier build and look into it.`)
    }
    console.log('Done: written, and read back the same. The old tables are still there, as they were.')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : String(e)); process.exit(1) })
