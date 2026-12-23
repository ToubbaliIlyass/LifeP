import { addDays } from '@/lib/date'

/**
 * Jump Start: a day typed the way it is said.
 *
 * "tom", "sat", "in four days", "aug 1", "tonight", "wed 8pm" — read into
 * the same fields the menu's buttons set, so typing and clicking can never
 * disagree. Pure and table-tested (jump-start.test.ts): a date parser is
 * exactly the kind of code that is wrong on one weekday in seven.
 */
export interface WhenGuess {
  when: string | null
  evening: boolean
  someday: boolean
  /** HH:MM, when a time was said. */
  reminder: string | null
  /** What it understood, for the suggestion line. */
  label: string
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const NUMBERS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fourteen: 14, twenty: 20, thirty: 30,
}
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const pad = (n: number) => String(n).padStart(2, '0')
const dowOf = (day: string) => new Date(day + 'T00:00:00').getDay()

/** A word that starts a longer one, at least `min` letters in: "tom" for tomorrow, "sat" for saturday. */
const starts = (word: string, full: string, min = 2) => word.length >= min && full.startsWith(word)

/** Words that put a bare hour before dawn or in the morning: "fajr at 5", "run every morning at 6". */
const EARLY = /\b(?:mornings?|fajr|fajer|sobh|subh|suhoor|suhur|sahur|shour|sehri|sunrise|dawn|tahajjud|qiyam|wake|alarm)\b/i
export const saysEarly = (text: string) => EARLY.test(text)

/**
 * "at 3" is three in the afternoon: from 1 to 6 with no am/pm and no leading
 * zero, nobody means the night. "03:00", "3am" and an early line stay as said.
 */
export function likelyHour(written: string, early: boolean): number {
  const h = Number(written)
  return !early && /^[1-6]$/.test(written) ? h + 12 : h
}

/** "5 in the morning" → "5am", "8 in the evening" → "8pm", so everything after reads one spelling. */
export function plainTimes(text: string): string {
  return text.replace(/\b(\d{1,2})(:\d{2})? (?:o['’]?clock )?(in the morning|in the afternoon|in the evening|at night)\b/gi, (all, hour: string, min = '', part: string) => {
    const h = Number(hour)
    if (h < 1 || h > 12) return all
    const night = /night/i.test(part)
    const am = /morning/i.test(part) || (night && (h === 12 || h < 5))
    return `${hour}${min}${am ? 'am' : 'pm'}`
  })
}

/** "8pm", "8:30am", "20:00", "at 9" → minutes past midnight, or null. */
function readTime(text: string, early: boolean): { minutes: number; rest: string } | null {
  const m = text.match(/(?:^|\s)(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?(?=\s|$)/i)
  if (!m) return null
  const hasMarker = !!m[3] || !!m[2] || /\bat\s+\d/i.test(m[0])
  if (!hasMarker) return null
  const ap = m[3]?.toLowerCase()
  let h = ap ? Number(m[1]) : likelyHour(m[1], early)
  const min = m[2] ? Number(m[2]) : 0
  if (h > 23 || min > 59) return null
  if (ap?.startsWith('p') && h < 12) h += 12
  if (ap?.startsWith('a') && h === 12) h = 0
  return { minutes: h * 60 + min, rest: (text.slice(0, m.index) + text.slice((m.index ?? 0) + m[0].length)).trim() }
}

function describe(day: string, today: string): string {
  const n = Math.round((new Date(day + 'T00:00:00').getTime() - new Date(today + 'T00:00:00').getTime()) / 864e5)
  if (n === 0) return 'Today'
  if (n === 1) return 'Tomorrow'
  const d = new Date(day + 'T00:00:00')
  if (n > 1 && n < 7) return DAY_NAMES[d.getDay()]
  return `${DAY_NAMES[d.getDay()].slice(0, 3)} ${d.getDate()} ${MONTH_NAMES[d.getMonth()]}`
}

/** That day of that month, or null when there is none (30 February). */
function realDay(year: number, month: number, date: number): string | null {
  if (month < 1 || month > 12 || date < 1 || date > new Date(year, month, 0).getDate()) return null
  return `${year}-${pad(month)}-${pad(date)}`
}

/** `early`: whether the whole line is about the morning, when `input` is only a piece of it. */
export function parseWhen(input: string, today: string, early = saysEarly(input)): WhenGuess | null {
  let text = plainTimes(input.trim().toLowerCase().replace(/\s+/g, ' '))
  if (!text) return null

  let reminder: string | null = null
  const time = readTime(text, early)
  if (time) {
    reminder = `${pad(Math.floor(time.minutes / 60))}:${pad(time.minutes % 60)}`
    text = time.rest
  }

  const guess = (when: string | null, extra: Partial<WhenGuess> = {}): WhenGuess => {
    const base = { when, evening: false, someday: false, reminder, ...extra }
    const what = base.someday ? 'Someday' : base.evening ? 'This Evening' : when ? describe(when, today) : 'Today'
    return { ...base, label: reminder ? `${what} at ${reminder}` : what }
  }

  // A time on its own means today, at that time.
  if (!text) return reminder ? guess(today) : null

  if (starts(text, 'someday', 3) || text === 'later') return { when: null, evening: false, someday: true, reminder: null, label: 'Someday' }
  if (starts(text, 'today', 3) || text === 'now') return guess(today)
  if (starts(text, 'tonight', 3) || starts(text, 'this evening', 6) || starts(text, 'evening', 3)) return guess(today, { evening: true })
  if (starts(text, 'tomorrow', 3) || text === 'tmr' || text === 'tmrw') return guess(addDays(today, 1))
  if (text === 'next week') return guess(addDays(today, 7 - ((dowOf(today) + 6) % 7)))

  // "this weekend": Saturday, or today once it has begun.
  if (text === 'this weekend' || text === 'next weekend') {
    const dow = dowOf(today)
    const saturday = dow === 0 ? -1 : 6 - dow
    return guess(text === 'next weekend' ? addDays(today, saturday + 7) : addDays(today, Math.max(0, saturday)))
  }

  // "the 1st": the next one there is, this month or a later one.
  const nth = text.match(/^the (\d{1,2})(?:st|nd|rd|th)$/)
  if (nth) {
    const [y, m] = today.split('-').map(Number)
    for (let i = 0; i < 12; i++) {
      const day = realDay(y + Math.floor((m - 1 + i) / 12), ((m - 1 + i) % 12) + 1, Number(nth[1]))
      if (day && day >= today) return guess(day)
    }
    return null
  }

  // "27/12", "27/12/2026": day first.
  const slash = text.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?$/)
  if (slash) {
    const year = slash[3] ? Number(slash[3].length === 2 ? `20${slash[3]}` : slash[3]) : Number(today.slice(0, 4))
    let day = realDay(year, Number(slash[2]), Number(slash[1]))
    if (day && !slash[3] && day < today) day = realDay(year + 1, Number(slash[2]), Number(slash[1]))
    return day ? guess(day) : null
  }

  // "in 4 days", "in four days", "in 2 weeks", "in a week"
  const inN = text.match(/^in (\S+)(?: (d|da|day|days|w|we|week|weeks|m|mo|month|months))?$/)
  if (inN) {
    const n = /^\d+$/.test(inN[1]) ? Number(inN[1]) : NUMBERS[inN[1]]
    if (n !== undefined) {
      const unit = inN[2] ?? 'd'
      const days = unit.startsWith('w') ? n * 7 : unit.startsWith('m') ? n * 30 : n
      return guess(addDays(today, days))
    }
  }

  // "sat", "saturday", "next saturday": the next one, never today itself.
  const wd = text.match(/^(?:next |on )?([a-z]+)$/)
  if (wd) {
    const i = WEEKDAYS.findIndex((w) => starts(wd[1], w, 2))
    if (i >= 0) {
      const ahead = (i - dowOf(today) + 7) % 7 || 7
      return guess(addDays(today, ahead))
    }
  }

  // "aug 1", "august 1", "1 aug", "1st of august": this year, or next if gone.
  const md = text.match(/^([a-z]+) (\d{1,2})(?:st|nd|rd|th)?$/) ?? text.match(/^(?:the )?(\d{1,2})(?:st|nd|rd|th)?(?: of)? ([a-z]+)$/)
  if (md) {
    const [word, num] = /^\d/.test(md[1]) ? [md[2], md[1]] : [md[1], md[2]]
    const month = MONTHS.findIndex((m) => starts(word, m, 3))
    const date = Number(num)
    if (month >= 0 && date >= 1 && date <= 31) {
      const year = Number(today.slice(0, 4))
      let day = `${year}-${pad(month + 1)}-${pad(date)}`
      if (day < today) day = `${year + 1}-${pad(month + 1)}-${pad(date)}`
      if (!Number.isNaN(new Date(day + 'T00:00:00').getTime())) return guess(day)
    }
  }

  // An ISO date, typed or pasted.
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return guess(text)

  return null
}

/*
 * Words a day or a time is made of. A title is only split when every word of
 * its tail is one of these — so "call Tom" and "read the Sat essay notes"
 * keep their words, while "call the bank tomorrow 3pm" loses the last two.
 */
const WHEN_WORD = new RegExp(
  '^(?:' + [
    'today', 'tonight', 'tomorrow', 'weekend', 'tmr', 'tmrw', 'someday', 'next', 'this', 'evening', 'in', 'on', 'at',
    'a', 'an', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'days?', 'weeks?', 'months?',
    'mon(?:day)?', 'tue(?:s(?:day)?)?', 'wed(?:nesday)?', 'thu(?:r(?:s(?:day)?)?)?', 'fri(?:day)?', 'sat(?:urday)?', 'sun(?:day)?',
    'jan(?:uary)?', 'feb(?:ruary)?', 'mar(?:ch)?', 'apr(?:il)?', 'may', 'june?', 'july?', 'aug(?:ust)?', 'sept?(?:ember)?', 'oct(?:ober)?', 'nov(?:ember)?', 'dec(?:ember)?',
    '\\d{1,2}(?:st|nd|rd|th)?', '\\d{1,2}(?::\\d{2})?(?:am|pm|a|p)', '\\d{1,2}:\\d{2}', 'am', 'pm', '\\d{4}-\\d{2}-\\d{2}',
  ].join('|') + ')$',
  'i',
)
/** Abbreviations that are also ordinary words, only taken as days after "on"/"next" or beside a time. */
const AMBIGUOUS = new Set(['sat', 'sun', 'wed', 'mar', 'may', 'a', 'an', 'in', 'on', 'at', 'this', 'next', 'evening'])

/** A word a day or a time is made of. "27/12" is one; "1/2" is as likely a half, and "24/7" is not a date. */
function isWhenWord(word: string): boolean {
  const w = word.replace(/[,.]$/, '')
  const slash = w.match(/^(\d{1,2})\/\d{1,2}(?:\/\d{2,4})?$/)
  return slash ? Number(slash[1]) > 12 && w !== '24/7' : WHEN_WORD.test(w)
}

export interface SplitTitle {
  /** The title with the day and time taken off. */
  title: string
  guess: WhenGuess
  /** The words that were read as the day, for showing what was understood. */
  phrase: string
}

/**
 * "Dentist fri 3pm" → "Dentist", Friday at 15:00.
 *
 * The longest tail of the title that reads as a day and/or time, taken off
 * it. Nothing is split unless something real is left as the title, and a
 * lone ambiguous word is never enough on its own ("Read on" stays as it is).
 */
export function splitWhen(input: string, today: string, early = saysEarly(input)): SplitTitle | null {
  const words = input.trim().split(/\s+/)
  if (words.length < 2) return null
  for (let k = Math.min(5, words.length - 1); k >= 1; k--) {
    const tail = words.slice(-k)
    if (!tail.every(isWhenWord)) continue
    const meaningful = tail.filter((w) => !AMBIGUOUS.has(w.toLowerCase()))
    if (meaningful.length === 0) continue
    const phrase = tail.join(' ').replace(/[,.]$/, '')
    const guess = parseWhen(phrase.replace(/^(?:on|at)\s+/i, ''), today, early)
    if (!guess) continue
    const title = words.slice(0, -k).join(' ').replace(/\s+(?:on|at|by)$/i, '').trim()
    if (!title) continue
    return { title, guess, phrase }
  }
  return null
}
