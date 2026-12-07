import { getCurrentUser, unauthorized } from '@/lib/auth/getCurrentUser'
import { getNodeById, getNodes, updateNode } from '@/lib/graph/queries'
import { seriesOf } from '@/lib/availability'
import { answersOf, learnedMinutes, worthChanging } from '@/lib/how-long'

/**
 * The answer to "how long did that take?" (src/lib/how-long.ts), about a
 * to-do just ticked: { minutes }.
 *
 * Kept on the round it was about. Once two or more answers agree well
 * enough, the to-do's open round is given the length they point to, so the
 * planner gives it the time it really takes: the answer is `learned`, the new
 * length, or null when the plan stood.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser()
  if (!user) return unauthorized()
  const id = parseInt((await params).id, 10)
  if (isNaN(id)) return Response.json({ error: 'Invalid id' }, { status: 400 })

  const body = (await request.json().catch(() => ({}))) as { minutes?: unknown }
  const minutes = typeof body.minutes === 'number' && Number.isFinite(body.minutes) ? Math.round(body.minutes) : NaN
  if (!(minutes >= 1 && minutes <= 16 * 60)) return Response.json({ error: 'minutes: 1 to 960' }, { status: 400 })

  const node = await getNodeById(user.id, id)
  if (!node || node.type !== 'Task') return Response.json({ error: 'Not found' }, { status: 404 })
  const props = (node.properties ?? {}) as Record<string, unknown>
  if (props.status !== 'done') return Response.json({ error: 'Only a finished to-do is asked about' }, { status: 409 })
  await updateNode(user.id, id, { ...props, took: minutes, tookAt: new Date().toISOString() })

  // Every round of it, this one with its new answer.
  const series = seriesOf(node)
  const rounds = (await getNodes(user.id, { type: 'Task' })).filter((n) => seriesOf(n) === series)
  const finished = rounds.filter((n) => (n.properties as Record<string, unknown>).status === 'done')
  const learned = learnedMinutes(answersOf(finished))
  if (learned === null) return Response.json({ ok: true, learned: null })

  // The rounds still to come plan with it, unless they already plan close enough.
  let changed = false
  for (const n of rounds) {
    const p = (n.properties ?? {}) as Record<string, unknown>
    if (p.status === 'done') continue
    const planned = typeof p.estimatedMinutes === 'number' && p.estimatedMinutes > 0 ? p.estimatedMinutes : null
    if (!worthChanging(learned, planned)) continue
    await updateNode(user.id, n.id, { ...p, estimatedMinutes: learned })
    changed = true
  }
  return Response.json({ ok: true, learned: changed ? learned : null })
}
