import { getCurrentUser, unauthorized, viaToken } from '@/lib/auth/getCurrentUser'
import { TOKEN_TYPE } from '@/lib/auth/api-tokens'
import { deleteNode, getNodeById } from '@/lib/graph/queries'

/** Revokes a token: whatever uses it is refused from the next call on. */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (viaToken()) return unauthorized()
  const user = await getCurrentUser()
  if (!user) return unauthorized()
  const id = parseInt((await params).id, 10)
  const node = Number.isNaN(id) ? undefined : await getNodeById(user.id, id)
  if (!node || node.type !== TOKEN_TYPE) return Response.json({ error: 'Not found' }, { status: 404 })
  await deleteNode(user.id, id)
  return Response.json({ ok: true })
}
