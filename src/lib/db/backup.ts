import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, resolve, isAbsolute } from 'node:path'
import type { Client, InStatement, InValue } from '@libsql/client'

/*
 * A copy of every row, in one file outside the project folder
 * (scripts/backup-data.ts), and putting it back into an empty database. The
 * file is what is stored: plain text for what was not yet encrypted, so it is
 * as private as the database itself.
 *
 * shortcut: the whole database is held in memory; fine at this size, stream it if it ever reaches hundreds of MB.
 */

const TABLES = ['users', 'nodes', 'edges', 'node_types', 'proposals'] as const
const FORMAT = 'acture-backup-1'
export const FRESH_MS = 60 * 60_000

interface Backup {
  format: string
  takenAt: string
  /** A hash of the database's address, so a backup of one is not taken for another's. */
  source: string
  tables: Record<string, Record<string, InValue>[]>
  sequences: { name: string; seq: number }[]
  sha256: string
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const checksum = (b: Omit<Backup, 'sha256'>) => hash(JSON.stringify([b.format, b.takenAt, b.source, b.tables, b.sequences]))

export const defaultDir = () => join(homedir(), 'acture-backups')

const inside = (folder: string, path: string) => {
  const r = relative(folder, path)
  return !r.startsWith('..') && !isAbsolute(r)
}

/** Writes a backup and reads it back. Returns its path and how many rows of each table it holds. */
export async function backup(client: Client, url: string, dir = defaultDir(), project = process.cwd()): Promise<{ file: string; rows: Record<string, number> }> {
  if (inside(resolve(project), resolve(dir))) throw new Error('The backup folder must be outside the project folder: a backup must never be committed.')
  const tx = await client.transaction('read')
  const tables: Backup['tables'] = {}
  let sequences: Backup['sequences']
  try {
    for (const name of TABLES) {
      const { rows, columns } = await tx.execute(`select * from ${name} order by id`)
      tables[name] = rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] as InValue])))
    }
    sequences = (await tx.execute('select name, seq from sqlite_sequence')).rows.map((r) => ({ name: String(r.name), seq: Number(r.seq) }))
  } finally {
    tx.close()
  }
  const body = { format: FORMAT, takenAt: new Date().toISOString(), source: hash(url), tables, sequences }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, `acture-${body.takenAt.replace(/[:.]/g, '-')}.json`)
  writeFileSync(file, JSON.stringify({ ...body, sha256: checksum(body) }), { mode: 0o600, flag: 'wx' })
  read(file)
  return { file, rows: Object.fromEntries(TABLES.map((t) => [t, tables[t].length])) }
}

/** A backup file, whole and unchanged since it was written, or a throw. */
export function read(file: string): Backup {
  let b: Backup
  try { b = JSON.parse(readFileSync(file, 'utf8')) as Backup } catch { throw new Error('That backup cannot be read: missing, cut short or not a backup.') }
  if (b?.format !== FORMAT || !TABLES.every((t) => Array.isArray(b.tables?.[t])) || b.sha256 !== checksum(b)) throw new Error('That backup is damaged or is not a backup.')
  return b
}

/** For a change about to be made: the backup must be whole, of this database, and under an hour old. */
export function verifyFresh(file: string, url: string, now = Date.now()): void {
  const b = read(file)
  if (b.source !== hash(url)) throw new Error('That backup is of another database.')
  if (!(now - Date.parse(b.takenAt) < FRESH_MS)) throw new Error('That backup is more than an hour old: take a new one.')
}

/** Puts a backup into a database that has the tables (drizzle-kit migrate) and no rows. */
export async function restore(client: Client, file: string): Promise<Record<string, number>> {
  const b = read(file)
  for (const name of TABLES) {
    if (Number((await client.execute(`select count(*) as n from ${name}`)).rows[0].n)) throw new Error(`The database is not empty (${name}). Restore only into a new one.`)
  }
  const statements: InStatement[] = []
  for (const name of TABLES) {
    const known = new Set((await client.execute(`select name from pragma_table_info('${name}')`)).rows.map((r) => String(r.name)))
    for (const row of b.tables[name]) {
      const columns = Object.keys(row)
      if (columns.some((c) => !known.has(c))) throw new Error(`The backup has a column this database does not (${name}).`)
      statements.push({ sql: `insert into ${name} (${columns.join(', ')}) values (${columns.map(() => '?').join(', ')})`, args: columns.map((c) => row[c]) })
    }
  }
  // The highest ids ever given out, so none is given again.
  for (const s of b.sequences) {
    statements.push({ sql: 'delete from sqlite_sequence where name = ?', args: [s.name] })
    statements.push({ sql: 'insert into sqlite_sequence (name, seq) values (?, ?)', args: [s.name, s.seq] })
  }
  // One transaction: all of it or none.
  await client.batch(statements, 'write')
  return Object.fromEntries(TABLES.map((t) => [t, b.tables[t].length]))
}
