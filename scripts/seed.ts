/**
 * Makes the first user, and optionally a small sample.
 *
 * Runs against whatever TURSO_DATABASE_URL points at, falling back to the
 * local file — the same rule the app itself uses, so seeding never silently
 * targets a different database than the one running.
 *
 *   npx tsx scripts/seed.ts            # the user only (safe, idempotent)
 *   npx tsx scripts/seed.ts --sample   # also a few example to-dos
 */
import 'dotenv/config'
import { sql } from 'drizzle-orm'

const userId = 1

async function main() {
  // Imported once the environment is read: it connects as it loads.
  const { getDb } = await import('@/lib/db')
  const { createEdge, createNode } = await import('@/lib/graph/queries')
  await getDb().run(sql`insert into users (id, name) values (${userId}, 'You') on conflict do nothing`)

  if (process.argv.includes('--sample')) {
    const today = new Date().toISOString().slice(0, 10)
    const area = await createNode(userId, 'Goal', { name: 'Get fit', description: 'Build a consistent workout routine.', status: 'active' })
    for (const todo of [
      { name: 'Morning run', dueDate: today, recurrence: { frequency: 'daily' }, estimatedMinutes: 30 },
      { name: 'Drink 2L water', dueDate: today, recurrence: { frequency: 'daily' } },
      { name: 'Buy running shoes', priority: 'medium' },
    ]) await createEdge(userId, (await createNode(userId, 'Task', { status: 'todo', ...todo })).id, area.id)
  }
  console.log('Done')
}

main().catch((e) => {
  console.error('Seed failed:', e.message)
  process.exit(1)
})
