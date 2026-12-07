/**
 * "How long did that take?" — asked rarely, and only where the answer
 * teaches the planner something it will use.
 *
 * Only a repeating to-do is asked about: its next time round is planned with
 * the length learned, so the answer pays off. A one-off is never asked: the
 * answer would describe a thing that will not come again. Nor is a prayer,
 * a to-do ticked on another day than its own (memory is vague by then), or
 * one whose length is already known: the asking stops for good once
 *
 *   - the last two answers agreed with what was planned (the plan is right), or
 *   - the last three agree with one another (the real length is known, and the
 *     next time round has already been given it), or
 *   - it has been asked MAX_ANSWERS times.
 *
 * Each answer is stored on the occurrence it was about (`took`, in minutes,
 * beside `estimatedMinutes`, what was planned), so a series' answers are its
 * finished occurrences. The client also asks at most once a day (TodosProvider).
 *
 * Pure: tested in how-long.test.ts.
 */

/** The planner's length for a to-do with none — src/lib/schedule.ts's DEFAULT_TASK_MINUTES. */
export const PLANNED_DEFAULT = 30
/** After this many answers it is not asked again, whatever they said. */
export const MAX_ANSWERS = 5

export interface LengthAnswer {
  /** What it took, in minutes. */
  took: number
  /** What it was planned to take, when known. */
  planned: number | null
  /** When it was answered, for order. */
  at: string
}

/** Within this of each other, two lengths are the same length. */
export function close(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(5, 0.2 * Math.max(a, b))
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/** True when nothing more is learned by asking. `answers` are oldest first; `planned` is the length planned now. */
export function settled(answers: LengthAnswer[], planned: number): boolean {
  if (answers.length >= MAX_ANSWERS) return true
  const last2 = answers.slice(-2)
  if (last2.length === 2 && last2.every((a) => close(a.took, a.planned ?? planned))) return true
  const last3 = answers.slice(-3).map((a) => a.took)
  if (last3.length === 3) {
    const m = median(last3)
    if (last3.every((t) => close(t, m))) return true
  }
  return false
}

/** The length to plan with from now on: the middle of the recent answers, to 5 minutes. Null until two agree enough to trust. */
export function learnedMinutes(answers: LengthAnswer[]): number | null {
  const recent = answers.slice(-3).map((a) => a.took)
  if (recent.length < 2) return null
  return Math.max(5, Math.round(median(recent) / 5) * 5)
}

/** Whether a learned length is worth writing over the one planned: they differ by more than `close` allows. */
export function worthChanging(learned: number, planned: number | null): boolean {
  return !close(learned, planned ?? PLANNED_DEFAULT)
}

/** Four answers to tap, around what was planned: half, as planned, half again, double. To 5 minutes, no repeats. */
export function lengthChoices(planned: number | null): number[] {
  const p = planned ?? PLANNED_DEFAULT
  const snap = (m: number) => Math.max(5, Math.round(m / 5) * 5)
  return [...new Set([snap(p / 2), snap(p), snap(p * 1.5), snap(p * 2)])]
}

/** "45 min", "1 h", "1 h 30". */
export function lengthText(m: number): string {
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  const r = m % 60
  return r ? `${h} h ${r}` : `${h} h`
}

/** The answers stored on a series' finished occurrences, oldest first. */
export function answersOf(occurrences: { properties: unknown }[]): LengthAnswer[] {
  const out: LengthAnswer[] = []
  for (const o of occurrences) {
    const p = (o.properties ?? {}) as Record<string, unknown>
    if (typeof p.took !== 'number' || p.took <= 0) continue
    out.push({
      took: p.took,
      planned: typeof p.estimatedMinutes === 'number' && p.estimatedMinutes > 0 ? p.estimatedMinutes : null,
      at: typeof p.tookAt === 'string' ? p.tookAt : '',
    })
  }
  return out.sort((a, b) => a.at.localeCompare(b.at))
}

/** Is this open to-do one to ask about when it is ticked (the client still checks the day and once-a-day)? */
export function worthAsking(t: { repeats: boolean; prayer: boolean; done: boolean; minutes: number | null }, answers: LengthAnswer[]): boolean {
  if (!t.repeats || t.prayer || t.done) return false
  return !settled(answers, t.minutes ?? PLANNED_DEFAULT)
}
