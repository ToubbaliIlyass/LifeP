import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import * as todosRoute from '@/app/api/todos/route'
import * as todoRoute from '@/app/api/todos/[id]/route'
import * as convertRoute from '@/app/api/todos/[id]/convert/route'
import * as eventsRoute from '@/app/api/events/route'
import * as eventRoute from '@/app/api/events/[id]/route'
import type { DayEvent, Todo, TodoList, TodosPayload } from '@/lib/todos'
import { inInbox, isAnytime, isSomeday, isToday, isUpcoming } from '@/lib/todo-views'

/**
 * Acture's MCP server: what an AI client (Claude Code, Claude Desktop) can
 * read and do, as tools. Served by src/app/api/mcp/route.ts, one server per
 * request, as the user the token belongs to.
 *
 * Every tool goes through the same route handlers the screen uses, so what
 * Claude makes is checked and stored exactly as if it had been typed in, and
 * an open app shows it within seconds (src/lib/useLiveSync.ts). There is no
 * delete: v1 creates, reads and changes, and anything wrong is one click
 * away in the app.
 */

const INSTRUCTIONS = `Acture is the user's to-do app. Its parts:
- Areas: ongoing parts of life (Health, Work, Home). They hold projects and to-dos and are never finished.
- Projects: something that gets finished (Launch the site, Move house). A project may sit in an area, and its to-dos can sit under headings. A project\'s tags apply to everything in it.
- To-dos: a title, and optionally a day (when), a time, a length in minutes, a deadline, tags, a checklist. With no day and no list they are in the Inbox.
- Events: something to show up to (a class, an appointment), with a day, a time and a length. They can belong to a project or area.
Call get_overview first: it gives the user's today (dates are YYYY-MM-DD in the user's time zone) and the ids of every area and project.
Prefer one create_project or create_area call with its to-dos inside over many single calls. Nothing can be deleted from here; if something was made by mistake, say so and the user removes it in the app.`

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD')
const TIME = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM, 24-hour')

const TodoInput = z.object({
  title: z.string().min(1).max(300),
  notes: z.string().max(5000).optional(),
  when: DATE.optional().describe('The day to do it, YYYY-MM-DD. Leave out for no day.'),
  time: TIME.optional().describe('A time on that day. With no `when`, the day is today.'),
  minutes: z.number().int().min(5).max(480).optional().describe('How long it takes.'),
  deadline: DATE.optional(),
  evening: z.boolean().optional().describe('For this evening, rather than during the day.'),
  someday: z.boolean().optional().describe('Parked for some day, off the active lists.'),
  tags: z.array(z.string().max(40)).max(10).optional(),
  checklist: z.array(z.string().max(300)).max(50).optional().describe('Small steps inside the to-do.'),
  priority: z.enum(['high', 'low']).optional(),
  repeats: z.enum(['daily', 'weekdays', 'weekly']).optional(),
})
type TodoInput = z.infer<typeof TodoInput>

type Handler = (request: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response | undefined>

/** One call to a route handler, as the screen makes it. Throws the route's own message when it refuses. */
async function call(handler: Handler, method: string, body?: unknown, id?: number) {
  const request = new Request('http://acture.local/api', {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const res = await handler(request, { params: Promise.resolve({ id: String(id ?? '') }) })
  if (!res) throw new Error('Acture gave no answer')
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : `Acture said ${res.status}`)
  return data
}

const read = async () => (await call(todosRoute.GET, 'GET')) as unknown as TodosPayload

const checklistOf = (items: string[] | undefined) =>
  items?.map((text, i) => ({ id: `c${Date.now().toString(36)}${i}`, text, done: false }))

async function createTodo(t: TodoInput, listId?: number, headingId?: string) {
  const { checklist, ...rest } = t
  const r = await call(todosRoute.POST, 'POST', { ...rest, checklist: checklistOf(checklist), listId, headingId })
  return r.id as number
}

// ── What is sent back: short, and only what is there ─────────────────

const compact = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== false && !(Array.isArray(v) && !v.length) && v !== ''))

function todoOut(t: Todo, lists: TodoList[]) {
  const list = lists.find((l) => l.id === t.listId)
  return compact({
    id: t.id, title: t.title, done: t.done, list: list ? `${list.title} (${list.kind} ${list.id})` : null,
    heading: list?.headings.find((h) => h.id === t.headingId)?.title, when: t.when, time: t.time, minutes: t.minutes,
    deadline: t.deadline, evening: t.evening, someday: t.someday, priority: t.priority, repeats: t.repeats, tags: t.tags,
    checklist: t.checklist.length ? `${t.checklist.filter((c) => c.done).length}/${t.checklist.length} done` : null,
    notes: t.notes ? t.notes.slice(0, 300) : null, prayer: t.prayerKey ? true : null,
  })
}

function eventOut(e: DayEvent, lists: TodoList[]) {
  const list = lists.find((l) => l.id === e.listId)
  return compact({
    id: e.id, title: e.title, date: e.date, time: e.time, minutes: e.minutes, location: e.location,
    repeats: e.frequency !== 'once' ? e.frequency : null, list: list ? `${list.title} (${list.kind} ${list.id})` : null, status: e.status,
  })
}

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 1) }] })
const failed = (e: unknown) => ({ ...text(e instanceof Error ? e.message : 'Something went wrong'), isError: true })

/** Runs a tool, turning a refusal into an answer the model can read rather than a protocol error. */
const tool = <A>(fn: (args: A) => Promise<unknown>) => async (args: A) => {
  try { return text(await fn(args)) } catch (e) { return failed(e) }
}

export function buildServer() {
  const server = new McpServer({ name: 'acture', version: '1.0.0' }, { instructions: INSTRUCTIONS })

  server.registerTool('get_overview', {
    title: 'Overview',
    description: 'The user\'s today (date), every open area with its projects, projects with no area, how many to-dos are in the Inbox, and what is on today. Start here.',
    annotations: { readOnlyHint: true },
  }, tool(async () => {
    const { date, todos, lists, events } = await read()
    const open = lists.filter((l) => !l.done)
    const left = (id: number) => todos.filter((t) => t.listId === id && !t.done).length
    const listLine = (l: TodoList) => compact({ id: l.id, title: l.title, deadline: l.deadline, openTodos: left(l.id), headings: l.headings.map((h) => h.title), tags: l.tags })
    return {
      today: date,
      areas: open.filter((l) => l.kind === 'area').map((a) => ({ ...listLine(a), projects: open.filter((p) => p.kind === 'project' && p.areaId === a.id).map(listLine) })),
      projectsWithoutArea: open.filter((p) => p.kind === 'project' && !open.some((a) => a.id === p.areaId)).map(listLine),
      inbox: todos.filter((t) => !t.done && inInbox(t)).length,
      todayTodos: todos.filter((t) => !t.done && isToday(t, date, lists)).map((t) => todoOut(t, lists)),
      todayEvents: events.filter((e) => e.date === date).map((e) => eventOut(e, lists)),
    }
  }))

  server.registerTool('list_todos', {
    title: 'List to-dos',
    description: 'To-dos in one project or area (listId), or in one of the app\'s lists (view). Open ones only unless includeDone.',
    inputSchema: {
      listId: z.number().int().optional().describe('A project or area id, from get_overview.'),
      view: z.enum(['today', 'inbox', 'upcoming', 'anytime', 'someday']).optional(),
      includeDone: z.boolean().optional(),
      limit: z.number().int().min(1).max(300).optional().describe('At most this many; 100 if left out.'),
    },
    annotations: { readOnlyHint: true },
  }, tool(async ({ listId, view, includeDone, limit }: { listId?: number; view?: string; includeDone?: boolean; limit?: number }) => {
    const { date, todos, lists } = await read()
    const inView = (t: Todo) =>
      view === 'today' ? isToday(t, date, lists) : view === 'inbox' ? inInbox(t) : view === 'upcoming' ? isUpcoming(t, date)
        : view === 'anytime' ? isAnytime(t, date) : view === 'someday' ? isSomeday(t) : true
    const found = todos.filter((t) => (includeDone || !t.done) && (listId === undefined || t.listId === listId) && inView(t))
    const max = limit ?? 100
    return { today: date, count: found.length, todos: found.slice(0, max).map((t) => todoOut(t, lists)), ...(found.length > max ? { more: found.length - max } : {}) }
  }))

  server.registerTool('list_events', {
    title: 'List events',
    description: 'Events from a day (default today) for a number of days (default 7), each time a repeating one comes round. Only what the app has loaded: about the coming weeks.',
    inputSchema: { from: DATE.optional(), days: z.number().int().min(1).max(60).optional() },
    annotations: { readOnlyHint: true },
  }, tool(async ({ from, days }: { from?: string; days?: number }) => {
    const { date, events, lists } = await read()
    const start = from ?? date
    const end = new Date(`${start}T00:00:00Z`)
    end.setUTCDate(end.getUTCDate() + (days ?? 7))
    const last = end.toISOString().slice(0, 10)
    return { today: date, events: events.filter((e) => e.date >= start && e.date < last).map((e) => eventOut(e, lists)) }
  }))

  server.registerTool('create_area', {
    title: 'Create an area',
    description: 'A new area (an ongoing part of life), optionally with notes, a target date and its first to-dos. To put projects in it, call create_project with its areaId.',
    inputSchema: { title: z.string().min(1).max(200), notes: z.string().max(5000).optional(), deadline: DATE.optional(), todos: z.array(TodoInput).max(50).optional() },
  }, tool(async ({ title, notes, deadline, todos }: { title: string; notes?: string; deadline?: string; todos?: TodoInput[] }) => {
    const id = (await call(todosRoute.POST, 'POST', { kind: 'area', title })).id as number
    if (notes || deadline) await call(todoRoute.PATCH, 'PATCH', { notes, deadline }, id)
    const made: number[] = []
    for (const t of todos ?? []) made.push(await createTodo(t, id))
    return { areaId: id, todoIds: made }
  }))

  server.registerTool('create_project', {
    title: 'Create a project',
    description: 'A new project, in an area or on its own, with notes, a deadline, tags, headings and its to-dos in one call. To-dos under `todos` sit at the top; each heading lists its own.',
    inputSchema: {
      title: z.string().min(1).max(200),
      areaId: z.number().int().optional().describe('The area it belongs to, from get_overview.'),
      notes: z.string().max(5000).optional(),
      deadline: DATE.optional(),
      tags: z.array(z.string().max(40)).max(10).optional().describe('Apply to everything in the project.'),
      todos: z.array(TodoInput).max(50).optional(),
      headings: z.array(z.object({ title: z.string().min(1).max(200), todos: z.array(TodoInput).max(50).optional() })).max(20).optional(),
    },
  }, tool(async (a: { title: string; areaId?: number; notes?: string; deadline?: string; tags?: string[]; todos?: TodoInput[]; headings?: { title: string; todos?: TodoInput[] }[] }) => {
    const id = (await call(todosRoute.POST, 'POST', { kind: 'project', title: a.title, areaId: a.areaId, tags: a.tags })).id as number
    const stamp = Date.now().toString(36)
    const headings = (a.headings ?? []).map((h, i) => ({ id: `h${stamp}${i}`, title: h.title }))
    if (a.notes || a.deadline || headings.length) await call(todoRoute.PATCH, 'PATCH', { notes: a.notes, deadline: a.deadline, ...(headings.length ? { headings } : {}) }, id)
    const made: number[] = []
    for (const t of a.todos ?? []) made.push(await createTodo(t, id))
    for (const [i, h] of (a.headings ?? []).entries()) for (const t of h.todos ?? []) made.push(await createTodo(t, id, headings[i].id))
    return { projectId: id, headings: headings.map((h) => h.title), todoIds: made }
  }))

  server.registerTool('create_todo', {
    title: 'Create a to-do',
    description: 'One to-do: in the Inbox, or in a project or area (listId), optionally under a heading of that project (made if it is not there yet).',
    inputSchema: { ...TodoInput.shape, listId: z.number().int().optional(), heading: z.string().max(200).optional().describe('A heading in the project, by its title.') },
  }, tool(async ({ listId, heading, ...t }: TodoInput & { listId?: number; heading?: string }) => {
    let headingId: string | undefined
    if (heading && listId !== undefined) {
      const list = (await read()).lists.find((l) => l.id === listId)
      if (!list || list.kind !== 'project') throw new Error('Headings are only in projects: give a project id')
      const found = list.headings.find((h) => h.title.trim().toLowerCase() === heading.trim().toLowerCase())
      headingId = found?.id ?? `h${Date.now().toString(36)}`
      if (!found) await call(todoRoute.PATCH, 'PATCH', { headings: [...list.headings, { id: headingId, title: heading.trim() }] }, listId)
    }
    return { todoId: await createTodo(t, listId, headingId) }
  }))

  server.registerTool('update_todo', {
    title: 'Change a to-do',
    description: 'Changes only what is given. null takes a day, time, deadline or list away. done: true ticks it off.',
    inputSchema: {
      id: z.number().int(),
      title: z.string().min(1).max(300).optional(),
      notes: z.string().max(5000).optional(),
      when: DATE.nullable().optional(),
      time: TIME.nullable().optional(),
      minutes: z.number().int().min(5).max(480).optional(),
      deadline: DATE.nullable().optional(),
      evening: z.boolean().optional(),
      someday: z.boolean().optional(),
      done: z.boolean().optional(),
      listId: z.number().int().nullable().optional().describe('Move it into this project or area; null for none.'),
      tags: z.array(z.string().max(40)).max(10).optional(),
      priority: z.enum(['high', 'low']).nullable().optional(),
    },
  }, tool(async ({ id, ...changes }: { id: number } & Record<string, unknown>) => {
    const { todos } = await read()
    if (!todos.some((t) => t.id === id)) throw new Error(`No open to-do with id ${id}`)
    await call(todoRoute.PATCH, 'PATCH', changes, id)
    return { ok: true, todoId: id }
  }))

  server.registerTool('update_list', {
    title: 'Change a project or area',
    description: 'Changes a project\'s or area\'s title, notes or deadline, moves a project into an area (areaId, null for none), sets a project\'s tags (the whole list; [] clears them), or completes it (done).',
    inputSchema: {
      id: z.number().int(),
      title: z.string().min(1).max(200).optional(),
      notes: z.string().max(5000).optional(),
      deadline: DATE.nullable().optional(),
      areaId: z.number().int().nullable().optional(),
      tags: z.array(z.string().max(40)).max(10).optional(),
      done: z.boolean().optional(),
    },
  }, tool(async ({ id, ...changes }: { id: number } & Record<string, unknown>) => {
    const { lists } = await read()
    const list = lists.find((l) => l.id === id)
    if (!list) throw new Error(`No project or area with id ${id}`)
    if (changes.tags && list.kind === 'area') throw new Error('Only projects have tags, not areas')
    await call(todoRoute.PATCH, 'PATCH', changes, id)
    return { ok: true, listId: id }
  }))

  server.registerTool('convert_list', {
    title: 'Turn a project into an area, or back',
    description: 'A project that becomes an area leaves its area and loses its headings; its to-dos stay. An area that becomes a project lets its projects go to no area; its own to-dos stay.',
    inputSchema: { id: z.number().int(), to: z.enum(['area', 'project']) },
  }, tool(async ({ id, to }: { id: number; to: 'area' | 'project' }) => call(convertRoute.POST, 'POST', { to }, id)))

  server.registerTool('create_event', {
    title: 'Create an event',
    description: 'Something to show up to: a class, an appointment, a shift. Optionally repeating, and in a project or area.',
    inputSchema: {
      name: z.string().min(1).max(200),
      date: DATE.describe('The day, or the first day of a repeating one.'),
      time: TIME.optional(),
      duration: z.number().int().min(5).max(1440).optional().describe('Minutes; 60 if left out.'),
      location: z.string().max(200).optional(),
      frequency: z.enum(['once', 'daily', 'weekdays', 'weekly']).optional(),
      daysOfWeek: z.array(z.number().int().min(0).max(6)).max(7).optional().describe('For weekly: 0 is Sunday.'),
      until: DATE.optional().describe('The last day a repeating one is on.'),
      listId: z.number().int().optional().describe('The project or area it belongs to.'),
    },
  }, tool(async (e: Record<string, unknown>) => ({ eventId: (await call(eventsRoute.POST, 'POST', e)).id })))

  server.registerTool('update_event', {
    title: 'Change an event',
    description: 'Changes only what is given. For a repeating event this changes every time it comes round. listId null takes it out of its project or area.',
    inputSchema: {
      id: z.number().int(),
      name: z.string().min(1).max(200).optional(),
      date: DATE.optional(),
      time: TIME.nullable().optional(),
      duration: z.number().int().min(5).max(1440).optional(),
      location: z.string().max(200).nullable().optional(),
      listId: z.number().int().nullable().optional(),
    },
  }, tool(async ({ id, ...changes }: { id: number } & Record<string, unknown>) => {
    await call(eventRoute.PATCH, 'PATCH', changes, id)
    return { ok: true, eventId: id }
  }))

  return server
}
