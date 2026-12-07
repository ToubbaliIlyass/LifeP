import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { devTestLogin } from '@/lib/auth/devTestUser'

/**
 * Refreshes the Supabase session on every page request and keeps
 * unauthenticated people out of the app.
 *
 * API routes are left to themselves: each one checks the caller with
 * getCurrentUser (or a secret, or a token), which verifies with Supabase and
 * refreshes the session cookie there, as route handlers may. Checking here
 * as well made every request — the sync check every 5 seconds above all —
 * wait on Supabase twice.
 *
 * Named `proxy` rather than `middleware`: Next 16 deprecated the middleware
 * file convention in favour of this one, which always runs on the Node
 * runtime instead of the edge.
 */
/*
 * What needs a signed-in user: the app and its data. Everything else — the
 * site, sign-in itself, and any address that does not exist — is public, so
 * a mistyped or stale URL gets the "nothing here" page with a way home, not a
 * sign-in screen that looks like the whole site is locked.
 */
const isProtected = (pathname: string) => pathname === '/app' || pathname.startsWith('/app/')

export async function proxy(request: NextRequest) {
  // Every API route checks its caller itself (see above).
  if (request.nextUrl.pathname.startsWith('/api/')) return NextResponse.next({ request })

  // Local test user: no Supabase, straight to the app (see devTestUser.ts).
  if (devTestLogin()) {
    if (request.nextUrl.pathname === '/login') {
      const url = request.nextUrl.clone()
      url.pathname = '/app'
      return NextResponse.redirect(url)
    }
    return NextResponse.next({ request })
  }

  let response = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value)
          }
          response = NextResponse.next({ request })
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options)
          }
        },
      },
    },
  )

  // Must be called to refresh an expiring token — and getUser() verifies with
  // Supabase rather than trusting whatever the cookie claims.
  const { data } = await supabase.auth.getUser()

  const { pathname } = request.nextUrl
  if (!data.user && isProtected(pathname)) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    return NextResponse.redirect(url)
  }

  if (data.user && pathname === '/login') {
    const url = request.nextUrl.clone()
    url.pathname = '/app'
    return NextResponse.redirect(url)
  }

  return response
}

export const config = {
  matcher: [
    // Everything except Next's own assets and image files — those are not
    // worth a Supabase round trip on each request — and what installing the
    // app fetches, which has to reach a browser that is not signed in yet
    // (the install button is on the public site).
    '/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|sw.js|offline.html|robots.txt|sitemap.xml|llms.txt|opengraph-image|twitter-image|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
