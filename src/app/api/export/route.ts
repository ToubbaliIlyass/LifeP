import { getCurrentUser, unauthorized } from '@/lib/auth/getCurrentUser'
import { getNodes, getEdges } from '@/lib/graph/queries'
import { todayStr } from '@/lib/date'

export async function GET() {
  const user = await getCurrentUser()
  if (!user) return unauthorized()

  // An export is a file that gets emailed, backed up and dropped into other
  // tools: the tokens for AI clients stay home. Only their hashes are kept, and those are not data either.
  // Nor is the note of which changes a device already sent.
  const nodes = (await getNodes(user.id)).filter((n) => n.type !== 'ApiToken' && n.type !== 'SyncOp')
  const edges = await getEdges(user.id)

  const payload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    userId: user.id,
    nodes,
    edges,
  }

  return new Response(JSON.stringify(payload, null, 2), {
    headers: {
      'Content-Type': 'application/json',
      'Content-Disposition': `attachment; filename="lifep-${todayStr()}.json"`,
    },
  })
}
