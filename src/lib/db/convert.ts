import { isDeepStrictEqual } from 'node:util'
import type { Client, InStatement, Row } from '@libsql/client'
import { CryptError, escapePlain, isSealed, masterKeys, unescapePlain, unwrapKey, wrapKey, wrappedWith, type Place } from '@/lib/crypt'
import { encryptValue, mapProps, openValue } from '@/lib/db/sealed'
import { isPlain, TABLE_SPECS } from '@/lib/db/tables'

/*
 * Rows already stored, encrypted or decrypted where they are
 * (scripts/encrypt-data.ts). Safe beside the running app: a row is written only
 * if it is still as it was read, and read again if not. No `updated_at`
 * changes, so no device reloads for it. It can be stopped at any point and run
 * again: it looks at what is stored and keeps no notes of its own.
 */

type Kind = 'props' | 'field' | 'json' | 'text'
/** `type`: what the things in it are, for which of their fields are plain. */
interface Table { name: string; user: string; type?: string; columns: { column: string; field: string; kind: Kind }[] }
const col = (column: string, kind: Kind, field = column) => ({ column, field, kind })

export const TABLES: Table[] = [
  ...TABLE_SPECS.map((x): Table => ({
    name: x.name, user: 'user_id', type: x.type,
    columns: [
      // Read as { field: value }, so that a list encrypted item by item is seen as one (EACH_ITEM in sealed.ts).
      ...x.fields.filter((f) => !isPlain(x.type, f)).map((f) => col(x.columns[f].name, 'field', f)),
      col('extra', 'props'),
    ],
  })),
  { name: 'proposals', user: 'user_id', columns: [col('summary', 'text'), col('operations', 'json'), col('rejection_reason', 'text', 'rejectionReason'), col('execution_result', 'json', 'executionResult')] },
  { name: 'users', user: 'id', columns: [col('name', 'text'), col('email', 'text')] },
]

export type Mode = 'encrypt' | 'decrypt'

/** `values`: how many are still to be converted (before) or were (after). Never any content. */
export interface Count { rows: number; values: number; retried: number }

type Each = (place: Place, value: unknown) => Promise<unknown>

/** One row's columns with every value in scope put through `fn`; what is null stays null. */
async function walk(table: Table, row: Row, fn: Each): Promise<Record<string, unknown>> {
  const userId = Number(row[table.user])
  const rowId = Number(row.id)
  const type = table.type ?? null
  const out: Record<string, unknown> = {}
  for (const c of table.columns) {
    const raw = row[c.column]
    if (raw === null) continue
    let value: unknown = raw
    if (c.kind !== 'text') {
      try { value = JSON.parse(String(raw)) } catch { throw new CryptError(`row ${rowId} of ${table.name}: ${c.column} is not valid JSON`) }
    }
    const one = (field: string, v: unknown) => fn({ userId, table: table.name, field, rowId }, v)
    out[c.column] = c.kind === 'props' ? await mapProps(type, value, one)
      : c.kind === 'field' ? (await mapProps(type, { [c.field]: value }, one) as Record<string, unknown>)[c.field]
        : await one(c.field, value)
  }
  return out
}

const openAll = (table: Table, row: Row) => walk(table, row, openValue)

/** The statement converting one row, or null when there is nothing to do. Checked to open to what it was. */
async function convertRow(table: Table, row: Row, mode: Mode): Promise<{ statement: InStatement; values: number } | null> {
  let values = 0
  const next = await walk(table, row, async (place, v) => {
    if (mode === 'encrypt') {
      if (isSealed(v)) return v
      values++
      return encryptValue(place, unescapePlain(v))
    }
    if (!isSealed(v)) return v
    values++
    return escapePlain(await openValue(place, v))
  })
  if (!values) return null
  const columns = table.columns.filter((c) => c.column in next)
  const stored = columns.map((c) => (c.kind === 'text' ? String(next[c.column]) : JSON.stringify(next[c.column])))
  const after = Object.fromEntries(columns.map((c, i) => [c.column, stored[i]]))
  if (!isDeepStrictEqual(await openAll(table, { ...row, ...after } as unknown as Row), await openAll(table, row))) {
    throw new CryptError(`row ${Number(row.id)} of ${table.name} would not come back as it is; nothing of it was written`)
  }
  const all = table.columns.map((c) => c.column)
  return {
    values,
    statement: {
      // `is`: null matches null.
      sql: `update ${table.name} set ${columns.map((c) => `${c.column} = ?`).join(', ')} where id = ? and ${all.map((c) => `${c} is ?`).join(' and ')}`,
      args: [...stored, row.id, ...all.map((c) => row[c])],
    },
  }
}

const select = (table: Table) => `select * from ${table.name} where `

async function* pages(client: Client, table: Table, size: number): AsyncGenerator<Row[]> {
  for (let after = 0; ;) {
    const { rows } = await client.execute({ sql: `${select(table)}id > ? order by id limit ?`, args: [after, size] })
    if (!rows.length) return
    yield rows
    after = Number(rows[rows.length - 1].id)
  }
}

const rowsById = async (client: Client, table: Table, ids: number[]) =>
  (await client.execute({ sql: `${select(table)}id in (${ids.map(() => '?').join(', ')})`, args: ids })).rows

/**
 * Reads everything, opening every encrypted value (so a wrong key or a damaged
 * value stops here), and counts what `mode` would still have to convert.
 */
export async function survey(client: Client, mode: Mode, size = 200): Promise<Record<string, Count>> {
  const out: Record<string, Count> = {}
  for (const table of TABLES) {
    const count = (out[table.name] = { rows: 0, values: 0, retried: 0 })
    for await (const rows of pages(client, table, size)) {
      for (const row of rows) {
        count.rows++
        await walk(table, row, async (place, v) => {
          if (isSealed(v) === (mode === 'decrypt')) count.values++
          return openValue(place, v)
        })
      }
    }
  }
  return out
}

/**
 * Converts every row. `between` runs after each row is read and before it is
 * written: tests use it to edit a row at the worst moment, or to stop halfway.
 */
export async function convert(client: Client, mode: Mode, opts: { size?: number; between?: (table: string, id: number) => Promise<void> } = {}): Promise<Record<string, Count>> {
  const size = opts.size ?? 100
  const out: Record<string, Count> = {}
  for (const table of TABLES) {
    const count = (out[table.name] = { rows: 0, values: 0, retried: 0 })
    for await (const rows of pages(client, table, size)) {
      const batch: { id: number; statement: InStatement; values: number }[] = []
      for (const row of rows) {
        const change = await convertRow(table, row, mode)
        await opts.between?.(table.name, Number(row.id))
        if (change) batch.push({ id: Number(row.id), ...change })
      }
      if (!batch.length) continue
      const results = await client.batch(batch.map((b) => b.statement), 'write')
      const done: number[] = []
      for (const [i, b] of batch.entries()) {
        let written = results[i].rowsAffected
        let values = b.values
        // Edited or deleted since it was read: take it as it is now.
        for (let tries = 0; !written; tries++) {
          if (tries === 20) throw new CryptError(`row ${b.id} of ${table.name} keeps changing; run this again`)
          const [row] = await rowsById(client, table, [b.id])
          const change = row && (await convertRow(table, row, mode))
          if (!change) break
          count.retried++
          values = change.values
          written = (await client.execute(change.statement)).rowsAffected
        }
        if (!written) continue
        count.rows++
        count.values += values
        done.push(b.id)
      }
      // Read back what the database has now, and open it.
      if (done.length) for (const stored of await rowsById(client, table, done)) await openAll(table, stored)
    }
  }
  return out
}

const keyRows = async (client: Client) =>
  (await client.execute('select user_id, wrapped from data_keys order by user_id')).rows.map((r) => ({ userId: Number(r.user_id), wrapped: String(r.wrapped) }))

/** Opens every stored data key with the configured master keys; how many there are under each master key id. */
export async function checkKeys(client: Client): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  for (const k of await keyRows(client)) {
    unwrapKey(k.userId, k.wrapped)
    out[wrappedWith(k.wrapped)] = (out[wrappedWith(k.wrapped)] ?? 0) + 1
  }
  return out
}

/** Master key rotation: every data key wrapped again by the current master key. The values themselves do not change. */
export async function rewrap(client: Client): Promise<number> {
  const { current } = masterKeys()
  if (!current) throw new CryptError('ACTURE_MASTER_KEY is not set')
  let done = 0
  for (const k of await keyRows(client)) {
    if (wrappedWith(k.wrapped) === current.id) continue
    const wrapped = wrapKey(current, k.userId, unwrapKey(k.userId, k.wrapped).export())
    done += (await client.execute({ sql: 'update data_keys set wrapped = ? where user_id = ? and wrapped = ?', args: [wrapped, k.userId, k.wrapped] })).rowsAffected
  }
  return done
}
