/**
 * A backup of every row, outside the project folder, and putting one back.
 *
 *   npx tsx scripts/backup-data.ts [--dir <folder>]          (default ~/acture-backups)
 *   npx tsx scripts/backup-data.ts --restore <file> --yes    (into an empty, migrated database)
 *
 * The database is the one TURSO_DATABASE_URL and TURSO_AUTH_TOKEN name; no
 * .env file is read. Prints counts, never content. See docs/encryption.md.
 */
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { parseArgs } from 'node:util'
import { backup, restore } from '@/lib/db/backup'

async function main() {
  const { values } = parseArgs({ options: { dir: { type: 'string' }, restore: { type: 'string' }, yes: { type: 'boolean' } } })
  const url = process.env.TURSO_DATABASE_URL
  if (!url) throw new Error('Set TURSO_DATABASE_URL (for the local database: file:./data/lifep.db).')
  const client = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN || undefined })
  console.log(`Database: ${url.split('?')[0]}`)
  if (values.restore) {
    if (!values.yes) throw new Error('A restore writes into the database above. Add --yes.')
    // A new database has no tables yet: made from drizzle/, run from the project folder.
    const has = await client.execute("select 1 from sqlite_master where type = 'table' and name = 'users'")
    if (!has.rows.length) await migrate(drizzle(client), { migrationsFolder: 'drizzle' })
    console.log('Restored rows:', await restore(client, values.restore))
  } else {
    const { file, rows } = await backup(client, url, values.dir)
    console.log('Rows:', rows)
    console.log(`Backup written and read back: ${file}`)
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : String(e)); process.exit(1) })
