'use client'

import { X } from 'lucide-react'
import { addTags } from '@/lib/tags'

/** The tags on a to-do or a project: each with its remove button, then a quiet box to type more. */
export function TagInput({ tags, onChange, className = '' }: {
  tags: string[]
  onChange: (tags: string[]) => void
  className?: string
}) {
  /** Takes what is in the box. */
  const take = (el: HTMLInputElement) => {
    if (!el.value.trim()) return
    const next = addTags(tags, el.value)
    el.value = ''
    if (next.length !== tags.length) onChange(next)
  }
  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${className}`}>
      {tags.map((tag) => (
        <span key={tag} className="inline-flex items-center gap-0.5 text-[length:calc(12.5px*var(--ts))] max-md:text-[length:calc(14px*var(--ts))] bg-foreground/[0.05] text-muted-foreground rounded-md pl-2 pr-[3px] py-0.5 max-md:py-1">
          #{tag}
          <button
            type="button"
            aria-label={`Remove tag ${tag}`}
            onClick={() => onChange(tags.filter((t) => t !== tag))}
            // The ::after makes a thumb's target of 44px without a bigger pill.
            className="relative grid place-items-center w-[18px] h-[18px] max-md:w-8 max-md:h-8 rounded text-muted-foreground/60 hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary max-md:after:absolute max-md:after:-inset-1.5"
          >
            <X className="w-[11px] h-[11px]" />
          </button>
        </span>
      ))}
      <input
        placeholder={tags.length ? 'Add tag' : 'Add tags'}
        aria-label="Add tag"
        enterKeyHint="done"
        onKeyDown={(e) => {
          const el = e.currentTarget
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault()
            take(el)
          } else if (e.key === 'Backspace' && !el.value && tags.length) {
            onChange(tags.slice(0, -1))
          }
        }}
        onBlur={(e) => take(e.currentTarget)}
        className="flex-1 min-w-[90px] -ml-1.5 px-1.5 rounded-md bg-transparent outline-none focus-visible:bg-foreground/[0.05] text-[length:calc(13px*var(--ts))] max-md:text-[length:calc(16px*var(--ts))] py-0.5 max-md:min-h-11 placeholder:text-muted-foreground/70"
      />
    </div>
  )
}
