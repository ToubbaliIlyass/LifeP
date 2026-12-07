import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { actAs } from '@/lib/auth/getCurrentUser'
import { userForToken } from '@/lib/auth/api-tokens'
import { buildServer } from '@/lib/mcp/server'

/**
 * Acture's MCP server, over Streamable HTTP: how Claude Code or Claude
 * Desktop reads and adds areas, projects, to-dos and events (the tools are
 * in src/lib/mcp/server.ts).
 *
 * Only a personal access token gets in (Authorization: Bearer acture_…,
 * made in Settings), never the browser's session; like every API route it
 * checks this itself (src/proxy.ts leaves /api to the routes). Stateless: a server and a transport per
 * request, answered as plain JSON, so it runs the same on any instance.
 */

function refuse(status: number, message: string, headers: Record<string, string> = {}) {
  return Response.json({ jsonrpc: '2.0', error: { code: -32001, message }, id: null }, { status, headers })
}

export async function POST(request: Request) {
  const raw = request.headers.get('authorization')?.match(/^Bearer\s+(\S+)\s*$/i)?.[1]
  const user = raw ? await userForToken(raw) : null
  if (!user) return refuse(401, 'Acture needs a valid token: make one in Settings, under Connect an AI.', { 'WWW-Authenticate': 'Bearer realm="acture"' })

  const server = buildServer()
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  await server.connect(transport)
  // Every route a tool calls sees this user, for this request alone (src/lib/auth/getCurrentUser.ts).
  return actAs(user, () => transport.handleRequest(request))
}

/** No stream to open and no session to end: everything is a POST. */
export async function GET() {
  return refuse(405, 'Use POST.', { Allow: 'POST' })
}

export async function DELETE() {
  return refuse(405, 'Use POST.', { Allow: 'POST' })
}
