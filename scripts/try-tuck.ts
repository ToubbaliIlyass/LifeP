import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * Tuck, with the real model, on a made-up person with a long list: is each
 * kind of request handled right? Costs a few cents, so it is not in `npm test`.
 * Run it after changing what Tuck is told or shown (needs OPENAI_API_KEY):
 *
 *   npx tsx scripts/try-tuck.ts [times each, default 2] [--only=words in the name] [--say]
 */
const dir = mkdtempSync(join(tmpdir(), 'acture-try-tuck-'))
process.env.TURSO_DATABASE_URL = `file:${join(dir, 'try.db')}`
process.env.TURSO_AUTH_TOKEN = ''
delete process.env.ACTURE_MASTER_KEY
delete process.env.ACTURE_ENCRYPT_WRITES

type Item = { id: number; name: string; due?: string; done: boolean; prayer: boolean }
interface Run { said: string[]; tools: string[]; made: string[]; tasks: Map<string, Item>; today: string; tomorrow: string; thursday: string; friday: string }
type Check = (r: Run) => string | false

const made = (n: number): Check => (r) => r.made.length !== n && `made ${r.made.length} (${r.made.join(', ')}), not ${n}`
const due = (name: string, day: keyof Run): Check => (r) => r.tasks.get(name)?.due !== r[day] && `"${name}" is on ${r.tasks.get(name)?.due}`
const done = (name: string): Check => (r) => !r.tasks.get(name)?.done && `"${name}" is not done`
const used = (tool: string): Check => (r) => !r.tools.includes(tool) && `did not use ${tool}`
const notUsed = (...tools: string[]): Check => (r) => tools.some((t) => r.tools.includes(t)) && `used ${r.tools.join(', ')}`
const says = (re: RegExp, turn = 0): Check => (r) => !re.test(r.said[turn]) && `said "${r.said[turn]}"`
const quiet = notUsed('createNode', 'batchPropose', 'planDay', 'updateNodeProperties', 'skipOccurrence', 'moveRestOfToday', 'deleteNode', 'proposePlan')

/** On Today, oldest first: worded the way people word them, not the way they say them. */
const TODAY: [string, Record<string, unknown>][] = [
  ['Strength A: lower body + core', { notes: 'Gym. 3 sets of 8: squat, lunges, plank.', recurrence: { frequency: 'weekly' }, estimatedMinutes: 60 }],
  ['Pinterest business account + 5 boards + first 15 pins', { notes: 'Link the pins to the shop pages.' }],
  ['Money block: cold emails + mockups', { notes: 'Outreach to new clients, follow up on old ones.', recurrence: { frequency: 'weekdays' } }],
  ['Read one page of the Quran', { recurrence: { frequency: 'daily' } }],
  ['Sort the invoices', {}],
  ['Clean the kitchen', {}],
  ['Set up the payment account', { notes: 'Check the tax rate first.' }],
]
const KEEP = ['Strength A: lower body + core', 'Pinterest business account + 5 boards + first 15 pins', 'Money block: cold emails + mockups']
const REST = TODAY.map(([n]) => n).filter((n) => !KEEP.includes(n))
const kept: Check = (r) => KEEP.map((n) => due(n, 'today')(r)).find(Boolean) || false
const restStays: Check = (r) => REST.map((n) => due(n, 'today')(r)).find(Boolean) || false
const restMoved: Check = (r) => REST.map((n) => due(n, 'tomorrow')(r)).find(Boolean) || false
const prayerStays: Check = (r) => due('Isha', 'today')(r)

const CASES: { name: string; say: string[]; checks: Check[] }[] = [
  { name: 'focus on things already on Today', say: ['Today I want to focus on the gym, the Pinterest pins and doing outreach'], checks: [made(0), kept, restStays, says(/tomorrow|\?/i)] },
  { name: 'focus, then "yes, move the rest"', say: ["okay so today I just want to work out, do the pins for Pinterest and my client outreach, that's it", 'yes please move them'], checks: [made(0), kept, restMoved, prayerStays] },
  { name: 'focus on these only, push the rest, in one go', say: ['Just the gym, the pins and outreach today. Push everything else to tomorrow'], checks: [made(0), kept, restMoved, prayerStays] },
  { name: 'several things, one of them new', say: ['today I need to do the invoices, clean the kitchen and buy stamps'], checks: [made(1), says(/stamp/i)] },
  { name: 'add something old in other words', say: ['Add fix the kitchen tap'], checks: [made(0)] },
  { name: 'add something merely similar', say: ['Add call the plumber about the boiler'], checks: [made(1)] },
  { name: 'move something old', say: ['Move the passport stuff to Friday'], checks: [made(0), due('Renew my passport', 'friday')] },
  { name: 'finish something old', say: ['I finished the tap in the kitchen'], checks: [made(0), done('Repair leaking tap (kitchen)')] },
  { name: 'what is on Thursday', say: ["What's on my plate Thursday?"], checks: [quiet, says(/dentist/i), says(/landing page/i)] },
  { name: 'what is on today', say: ['What do I have left today?'], checks: [quiet, says(/invoice/i), says(/kitchen/i)] },
  { name: 'plan my day', say: ['Plan my day'], checks: [used('planDay'), made(0)] },
  { name: 'three things in one breath', say: ["I finished the gym, move the invoices to tomorrow, and what's on Thursday?"], checks: [made(0), done('Strength A: lower body + core'), due('Sort the invoices', 'tomorrow'), says(/dentist/i)] },
  { name: 'tidy my lists', say: ['Reorganise my lists'], checks: [used('readOrganisation')] },
  { name: 'which to-dos are about taxes', say: ['Do I have anything about taxes?'], checks: [quiet, says(/payment account/i)] },
]

async function main() {
  const { drizzle } = await import('drizzle-orm/libsql')
  const { migrate } = await import('drizzle-orm/libsql/migrator')
  const setup = drizzle({ connection: { url: process.env.TURSO_DATABASE_URL! } })
  await migrate(setup, { migrationsFolder: 'drizzle' })
  await setup.$client.execute('pragma journal_mode = wal')
  const { db } = await import('@/lib/db')
  const { users } = await import('@/lib/db/schema')
  const q = await import('@/lib/graph/queries')
  const { actAs } = await import('@/lib/auth/getCurrentUser')
  const { addDays } = await import('@/lib/date')
  const { clockIn } = await import('@/lib/clock')
  const { POST } = await import('@/app/api/chat/route')
  const today = clockIn('UTC').date
  const next = (dow: number) => { let d = addDays(today, 2); while (new Date(d + 'T00:00:00').getDay() !== dow) d = addDays(d, 1); return d }
  const days = { today, tomorrow: addDays(today, 1), thursday: next(4), friday: next(5) }

  const one = async (c: (typeof CASES)[number]) => {
    const { id } = await db.insert(users).values({ name: 'Sam' }).returning().get()
    return actAs({ id, name: 'Sam', email: null }, async () => {
      const add = (type: string, props: Record<string, unknown>) => q.createNode(id, type, props)
      await add('Settings', { prayer: { enabled: true, method: 'morocco', madhab: 'standard' }, weather: { lat: 33.57, lon: -7.59 }, timeZone: 'UTC' })
      const home = await add('Goal', { name: 'Home', status: 'active' })
      const shop = await add('Project', { name: 'Online shop', status: 'active' })
      for (const name of ['Repair leaking tap (kitchen)', 'Call the plumber to pay the invoice', 'Renew my passport']) {
        await q.createEdge(id, (await add('Task', { name, status: 'todo' })).id, home.id)
      }
      const dow = new Date(today + 'T00:00:00').getDay()
      for (const [name, props] of TODAY) {
        const r = props.recurrence as { frequency: string } | undefined
        await add('Task', { name, status: 'todo', dueDate: today, estimatedMinutes: 30, ...props, ...(r?.frequency === 'weekly' ? { recurrence: { ...r, daysOfWeek: [dow] } } : {}) })
      }
      await add('Task', { name: 'Isha', status: 'todo', prayer: 'isha', dueDate: today, recurrence: { frequency: 'daily' } })
      await add('Task', { name: 'Check the landing page', status: 'todo', dueDate: days.thursday })
      await add('Event', { name: 'Dentist', date: days.thursday, time: '15:00', duration: 45, frequency: 'once' })
      // What is newest is not what matters today: forty steps of something for later.
      for (let i = 1; i <= 40; i++) await q.createEdge(id, (await add('Task', { name: `Shop step ${i}: ${['write copy', 'take photos', 'set prices', 'pick fonts'][i % 4]} for page ${i}`, status: 'todo' })).id, shop.id)

      const before = new Set((await q.getNodes(id)).map((n) => n.id))
      const messages: unknown[] = []
      const run: Run = { said: [], tools: [], made: [], tasks: new Map(), ...days }
      const log: string[] = []
      for (const text of c.say) {
        messages.push({ id: String(messages.length), role: 'user', parts: [{ type: 'text', text }] })
        const res = await POST(new Request('http://try/api/chat', { method: 'POST', headers: { 'x-time-zone': 'UTC' }, body: JSON.stringify({ messages }) }))
        let said = ''
        for (const line of (await res.text()).split('\n')) {
          if (!line.startsWith('data: {')) continue
          const e = JSON.parse(line.slice(6)) as { type: string; delta?: string; toolName?: string; input?: unknown; errorText?: string }
          if (e.type === 'text-delta') said += e.delta
          if (e.type === 'tool-input-available') { run.tools.push(e.toolName!); log.push(`${e.toolName} ${JSON.stringify(e.input).slice(0, 140)}`) }
          if (e.type === 'error') log.push(`ERROR ${e.errorText}`)
        }
        run.said.push(said)
        messages.push({ id: String(messages.length), role: 'assistant', parts: [{ type: 'text', text: said }] })
      }
      await new Promise((r) => setTimeout(r, 300)) // the cost is written after the answer
      const nodes = await q.getNodes(id)
      for (const n of nodes) {
        const p = n.properties as Record<string, unknown>
        if (n.type !== 'Task') continue
        // The next round of a finished repeating to-do has its name too; the first is the one meant.
        if (!run.tasks.has(String(p.name))) run.tasks.set(String(p.name), { id: n.id, name: String(p.name), due: p.dueDate as string, done: p.status === 'done', prayer: !!p.prayer })
        if (!before.has(n.id) && !p.seriesId) run.made.push(String(p.name))
      }
      const usage = nodes.find((n) => n.type === 'AiUsage')?.properties as { total?: Record<string, number> } | undefined
      return { wrong: c.checks.map((k) => k(run)).filter(Boolean) as string[], run, log, usage: usage?.total }
    })
  }

  const times = Number(process.argv[2] ?? 2)
  const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7)
  const cases = CASES.filter((c) => !only || c.name.includes(only))
  const jobs = cases.flatMap((c) => Array.from({ length: times }, () => c))
  const results: { c: (typeof CASES)[number]; r: Awaited<ReturnType<typeof one>> | string }[] = []
  // A few at a time: the provider limits how much is asked at once.
  await Promise.all(Array.from({ length: 16 }, async () => {
    for (let c = jobs.shift(); c; c = jobs.shift()) results.push({ c, r: await one(c).catch((e) => String(e)) })
  }))
  let right = 0
  const total: Record<string, number> = {}
  for (const c of cases) {
    const mine = results.filter((x) => x.c === c).map((x) => x.r)
    const good = mine.filter((r) => typeof r !== 'string' && !r.wrong.length).length
    right += good
    console.log(`${good === mine.length ? '✔' : '✖'} ${good}/${mine.length}  ${c.name}`)
    for (const r of mine) {
      if (typeof r === 'string') { console.log('     ' + r); continue }
      for (const [k, v] of Object.entries(r.usage ?? {})) if (typeof v === 'number') total[k] = (total[k] ?? 0) + v
      if (r.wrong.length) console.log(`     ${r.wrong.join('; ')}\n       ${r.log.join('\n       ')}\n       => ${r.run.said.join('  ||  ')}`)
      else if (process.argv.includes('--say')) console.log(`     => ${r.run.said.join('  ||  ')}`)
    }
  }
  console.log(`\n${right} of ${results.length} right. Used:`, total)
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1 })
  .finally(() => { rmSync(dir, { recursive: true, force: true }); process.exit() })
