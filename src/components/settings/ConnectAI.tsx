'use client'

import { wallOf } from '@/lib/wallclock'
import { instantOf } from '@/lib/zone-offset'
import { useCallback, useEffect, useState } from 'react'
import { Check, Copy, KeyRound, Trash2 } from 'lucide-react'
import { toastError, toastNote } from '@/lib/toast'

/**
 * Settings → Connect an AI: personal access tokens for Acture's MCP server
 * (src/app/api/mcp/route.ts), and how to give one to Claude.
 *
 * A token is shown once, right after it is made, with the lines to paste;
 * after that only its first characters, when it was made and last used.
 * Revoking is one tap: whatever used it is refused from its next call.
 */

interface Token { id: number; name: string; prefix: string; createdAt: string; lastUsedAt: string | null }

const FIELD = 'bg-foreground/[0.05] rounded-md px-2 py-1 max-md:min-h-11 max-md:px-3 text-[length:calc(13.5px*var(--ts))] max-md:text-[length:calc(16px*var(--ts))] leading-5 outline-none focus:ring-1 focus:ring-primary'
const BUTTON = 'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-border/80 px-2.5 py-1 max-md:min-h-11 max-md:px-4 max-md:text-[length:calc(15px*var(--ts))] text-[length:calc(13px*var(--ts))] font-medium hover:bg-foreground/[0.05] disabled:opacity-60'

const when = (iso: string) => wallOf(instantOf(iso)).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

function Snippet({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="mt-2.5">
      <div className="mb-1 flex items-center justify-between">
        <span className="text-[length:calc(12px*var(--ts))] font-medium text-muted-foreground">{label}</span>
        <button
          type="button"
          onClick={() => { void navigator.clipboard.writeText(text).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1600) }) }}
          className="inline-flex h-7 max-md:h-11 items-center gap-1 rounded-md px-2 text-[length:calc(12px*var(--ts))] font-medium text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground"
        >
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}{copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto whitespace-pre rounded-md bg-foreground/[0.06] px-2.5 py-2 font-mono text-[length:calc(11.5px*var(--ts))] leading-[1.55]">{text}</pre>
    </div>
  )
}

export function ConnectAI() {
  const [tokens, setTokens] = useState<Token[] | null>(null)
  const [name, setName] = useState('Claude')
  const [busy, setBusy] = useState(false)
  /** The token just made: the only time it is ever on screen. */
  const [fresh, setFresh] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/tokens', { cache: 'no-store' }).catch(() => null)
    if (res?.ok) setTokens(((await res.json()) as { tokens: Token[] }).tokens)
  }, [])
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the list arrives from the server after mount
  useEffect(() => { void load() }, [load])

  async function make() {
    setBusy(true)
    const res = await fetch('/api/tokens', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) }).catch(() => null)
    setBusy(false)
    if (!res?.ok) { toastError('No token made', 'Try again in a moment.'); return }
    setFresh(((await res.json()) as { token: string }).token)
    void load()
  }

  async function revoke(t: Token) {
    const res = await fetch(`/api/tokens/${t.id}`, { method: 'DELETE' }).catch(() => null)
    if (!res?.ok) { toastError('Not revoked', 'Try again in a moment.'); return }
    toastNote('Token revoked', `“${t.name}” can no longer reach Acture.`)
    void load()
  }

  const url = typeof window === 'undefined' ? '/api/mcp' : `${window.location.origin}/api/mcp`
  const token = fresh ?? 'acture_…'
  const claudeCode = `claude mcp add --transport http acture ${url} --header "Authorization: Bearer ${token}"`
  const desktop = JSON.stringify({
    mcpServers: {
      acture: {
        command: 'npx',
        args: ['-y', 'mcp-remote', url, '--header', 'Authorization:${AUTH}'],
        env: { AUTH: `Bearer ${token}` },
      },
    },
  }, null, 2)

  return (
    <div>
      <p className="text-[length:calc(13px*var(--ts))] text-muted-foreground leading-relaxed">
        Let Claude read your lists and add areas, projects, to-dos and events for you: “set up a project for my thesis with what it takes”.
        It can add and change things, never delete them.
      </p>

      {fresh ? (
        <div className="mt-3 rounded-xl border border-primary/40 bg-primary/[0.05] p-3.5">
          <p className="font-semibold">Your token</p>
          <p className="mt-0.5 text-[length:calc(12.5px*var(--ts))] text-muted-foreground">Copy it now: it is shown this once. Anyone with it can add to your lists, so keep it out of shared files.</p>
          <Snippet label="Token" text={fresh} />
          <Snippet label="Claude Code: run in a terminal" text={claudeCode} />
          <Snippet label="Claude Desktop: add to claude_desktop_config.json, then restart it" text={desktop} />
          <button type="button" onClick={() => setFresh(null)} className={`${BUTTON} mt-3 w-full`}>Done, I copied it</button>
        </div>
      ) : (
        <div className="mt-3 flex gap-2 max-sm:flex-col">
          <input value={name} onChange={(e) => setName(e.target.value)} aria-label="What it is for" placeholder="What it is for" maxLength={60} className={`${FIELD} flex-1 min-w-0`} />
          <button type="button" onClick={make} disabled={busy} className={BUTTON}>
            <KeyRound className="h-3.5 w-3.5" />{busy ? 'Making…' : 'Make a token'}
          </button>
        </div>
      )}

      {tokens && tokens.length > 0 && (
        <ul className="mt-3 divide-y divide-border/60 rounded-lg border border-border/70">
          {tokens.map((t) => (
            <li key={t.id} className="flex items-center gap-3 px-3 py-2 max-md:py-1">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[length:calc(13.5px*var(--ts))] font-medium">{t.name} <span className="font-mono text-[length:calc(12px*var(--ts))] text-muted-foreground">{t.prefix}…</span></p>
                <p className="text-[length:calc(12px*var(--ts))] text-muted-foreground">Made {when(t.createdAt)} · {t.lastUsedAt ? `last used ${when(t.lastUsedAt)}` : 'not used yet'}</p>
              </div>
              <button type="button" onClick={() => revoke(t)} aria-label={`Revoke “${t.name}”`} title="Revoke" className="grid h-9 w-9 max-md:h-11 max-md:w-11 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-foreground/[0.05] hover:text-red-500">
                <Trash2 className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
