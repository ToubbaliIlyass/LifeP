import { ImageResponse } from 'next/og'
import { INK, MARK_PATH, PAPER, WORDMARK_A, WORDMARK_CTURE, WORDMARK_VIEWBOX } from '@/components/ui/acture-mark'

/*
 * The picture that shows when a link is shared: the wordmark (its A is the
 * mark, so no separate tile) and the line. Drawn in code from the brand's own colours
 * and the outlines in src/components/ui/acture-mark.tsx.
 */
export const alt = 'Acture: Things, but it listens. A calm to-do list you talk to.'
export const size = { width: 1200, height: 630 }
export const contentType = 'image/png'

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: '0 96px', background: INK, color: PAPER, position: 'relative' }}>
        <div style={{ position: 'absolute', right: -200, top: -200, width: 720, height: 720, borderRadius: 720, background: 'rgba(249,166,32,0.07)', display: 'flex' }} />
        <div style={{ position: 'absolute', right: -60, top: -60, width: 440, height: 440, borderRadius: 440, background: 'rgba(249,166,32,0.10)', display: 'flex' }} />
        <div style={{ display: 'flex', alignItems: 'center' }}>
          {/* The wordmark as outlines, never retyped. Its viewBox is 657.48 x 151.51. */}
          <svg width={520} height={120} viewBox={WORDMARK_VIEWBOX}>
            <path fill={PAPER} fillRule="evenodd" transform={WORDMARK_A} d={MARK_PATH} />
            <path fill={PAPER} d={WORDMARK_CTURE} />
          </svg>
        </div>
        <div style={{ marginTop: 56, fontSize: 64, fontWeight: 700, letterSpacing: '-0.03em', lineHeight: 1.05, display: 'flex' }}>Things, but it listens.</div>
        <div style={{ marginTop: 20, fontSize: 32, color: '#bdbab4', display: 'flex' }}>A calm to-do list you talk to.</div>
      </div>
    ),
    size,
  )
}
