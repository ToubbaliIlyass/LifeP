import { getCurrentUser, unauthorized } from '@/lib/auth/getCurrentUser'
import { clearGraph, getNodes } from '@/lib/graph/queries'

/**
 * Empties the graph and starts again.
 *
 * Kept back by default, because "reset my graph" is not a request to be
 * reconfigured from scratch: these are app settings that happen to live in a
 * node, not things the user thinks of as being *in* their graph. Losing your
 * palette, your location, your working hours and the access token you pasted
 * into another chatbot is a surprise, not a fresh start.
 *
 * Everything else goes — tasks, notes, time blocks,
 * whatever the assistant had remembered. Pass `{ everything: true }` to take
 * the settings too.
 */
const CONFIGURATION = ['Settings', 'ApiToken', 'AiUsage']

export async function POST(request: Request) {
  const user = await getCurrentUser()
  if (!user) return unauthorized()

  const body = (await request.json().catch(() => ({}))) as { everything?: boolean }
  const keep = body.everything ? [] : CONFIGURATION

  // Read first: with a wrong or missing key this stops here, not after deleting what could not be shown.
  await getNodes(user.id)
  const deleted = await clearGraph(user.id, keep)

  return Response.json({ ok: true, deleted, keptSettings: keep.length > 0 })
}
