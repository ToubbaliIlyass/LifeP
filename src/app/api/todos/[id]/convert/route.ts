import { getCurrentUser, unauthorized } from '@/lib/auth/getCurrentUser'
import { convertList } from '@/lib/list-convert-server'

/**
 * Turns a project into an area, or an area into a project: { to: 'area' | 'project' }.
 * What happens to its headings, its to-dos and an area's projects is in src/lib/list-convert.ts.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser()
  if (!user) return unauthorized()
  const id = parseInt((await params).id, 10)
  if (isNaN(id)) return Response.json({ error: 'Invalid id' }, { status: 400 })
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  if (body.to !== 'area' && body.to !== 'project') return Response.json({ error: 'Say area or project' }, { status: 400 })
  const r = await convertList(user.id, id, body.to)
  if (!r.ok) return Response.json({ error: r.reason === 'not-found' ? 'Not found' : `It is already ${body.to === 'area' ? 'an area' : 'a project'}` }, { status: r.reason === 'not-found' ? 404 : 400 })
  return Response.json({ ok: true, freedProjects: r.freedProjects })
}
