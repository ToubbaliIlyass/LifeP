import { eq } from 'drizzle-orm'
import { getDb, inTransaction } from '@/lib/db'
import { users } from '@/lib/db/schema'
import { openValue, sealColumn } from '@/lib/db/sealed'
import type { CurrentUser } from '@/lib/auth/getCurrentUser'

/* The users table. Name and email are stored as src/lib/db/sealed.ts says; `authId` is what sign-in looks up, and is plain. */

async function open(row: { id: number; name: string; email: string | null }): Promise<CurrentUser> {
  const place = (field: string) => ({ userId: row.id, table: 'users', field, rowId: row.id })
  return {
    id: row.id,
    name: (await openValue(place('name'), row.name)) as string,
    email: (await openValue(place('email'), row.email)) as string | null,
  }
}

const sealed = async (id: number, name: string, email: string | null) => ({
  name: (await sealColumn({ userId: id, table: 'users', field: 'name', rowId: id }, name)) as string,
  email: (await sealColumn({ userId: id, table: 'users', field: 'email', rowId: id }, email)) as string | null,
})

export async function getUserById(id: number): Promise<CurrentUser | undefined> {
  const row = await getDb().select().from(users).where(eq(users.id, id)).get()
  return row && open(row)
}

export async function getUserByAuthId(authId: string): Promise<CurrentUser | undefined> {
  const row = await getDb().select().from(users).where(eq(users.authId, authId)).get()
  return row && open(row)
}

export async function createUser(u: { name: string; authId: string; email: string | null }): Promise<CurrentUser> {
  return inTransaction(async () => {
    // The id comes first: the values are bound to it.
    const { id } = await getDb().insert(users).values({ name: '', authId: u.authId }).returning({ id: users.id }).get()
    return open(await getDb().update(users).set(await sealed(id, u.name, u.email)).where(eq(users.id, id)).returning().get())
  })
}

/**
 * The first sign-in ever takes the earliest unlinked row (the data from before
 * auth existed). Once anyone is linked, nobody does.
 */
export async function claimFirstUser(authId: string, email: string | null): Promise<CurrentUser | undefined> {
  const all = await getDb().select({ id: users.id, authId: users.authId }).from(users).all()
  const claimable = all.some((u) => u.authId) ? undefined : all.sort((a, b) => a.id - b.id)[0]
  if (!claimable) return undefined
  const value = (await sealColumn({ userId: claimable.id, table: 'users', field: 'email', rowId: claimable.id }, email)) as string | null
  return open(await getDb().update(users).set({ authId, email: value }).where(eq(users.id, claimable.id)).returning().get())
}
