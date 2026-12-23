import { fromMinutes } from '@/lib/schedule'

const NAMED: [string, number][] = [['Morning', 9 * 60], ['Noon', 12 * 60], ['Afternoon', 15 * 60], ['Evening', 19 * 60]]
const LAST = 23 * 60 + 30

/**
 * The four times the Time menu offers. For another day, the four parts of the
 * day. For today (`now`, minutes past midnight) only what is still ahead: at
 * 15:38, 09:00 is no use to anyone, so the hours just coming take its place.
 * Late at night there may be fewer than four, or none.
 */
export function quickTimes(now: number | null): { label: string; time: string }[] {
  const named = NAMED.map(([label, at]) => ({ label, at }))
  if (now === null) return named.map(({ label, at }) => ({ label, time: fromMinutes(at) }))
  const ahead = named.filter((n) => n.at > now)
  // On the half hour after "in an hour", so the button names a time people would pick.
  const from = Math.ceil(now / 30) * 30
  for (let h = 1; ahead.length < 4 && from + h * 60 <= LAST; h++) {
    const at = from + h * 60
    if (!ahead.some((a) => a.at === at)) ahead.push({ label: h === 1 ? 'In an hour' : `In ${h} hours`, at })
  }
  return ahead.sort((a, b) => a.at - b.at).map(({ label, at }) => ({ label, time: fromMinutes(at) }))
}
