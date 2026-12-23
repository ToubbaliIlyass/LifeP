import { getCurrentUser, unauthorized } from '@/lib/auth/getCurrentUser'
import { versionOf } from '@/lib/sync-version'

/**
 * The version of everything the user has (src/lib/sync-version.ts). The app
 * asks for it every few seconds while it is on screen, which costs three
 * aggregate queries, and loads its lists again whenever it is not the version
 * it is showing. That is what makes a change made anywhere show up everywhere
 * without a refresh.
 */
export async function GET() {
  const user = await getCurrentUser()
  if (!user) return unauthorized()
  return Response.json({ v: await versionOf(user.id) }, { headers: { 'Cache-Control': 'no-store' } })
}
