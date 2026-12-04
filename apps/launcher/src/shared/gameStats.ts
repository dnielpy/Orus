import { dailyTotals, type SessionSpan } from './stats'

export interface WeekTotal {
  /** Local date of the week's Monday, YYYY-MM-DD. */
  start: string
  seconds: number
}

export interface GameStats {
  totalSeconds: number
  sessions: number
  daysPlayed: number
  averageSeconds: number
  longestSeconds: number
  firstPlayedAt: string | null
  lastPlayedAt: string | null
  /** Most days in a row with play time. */
  longestStreak: number
  /** Days in a row up to today (or yesterday, when today has nothing yet). */
  currentStreak: number
  /** The last `days` days, today last. */
  daily: { date: string; seconds: number }[]
  /** The last `weeks` weeks, this week last. */
  weekly: WeekTotal[]
}

function localKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function addDays(key: string, days: number): string {
  const [year, month, day] = key.split('-').map(Number)
  return localKey(new Date(year!, month! - 1, day! + days))
}

/** Everything the game's statistics show, from its sessions, in the viewer's local time. */
export function computeGameStats(sessions: SessionSpan[], options: { days?: number; weeks?: number; now?: Date } = {}): GameStats {
  const now = options.now ?? new Date()
  const days = options.days ?? 30
  const weeks = options.weeks ?? 12
  const played = sessions.filter((session) => session.seconds > 0 && !Number.isNaN(new Date(session.startedAt).getTime()))
  const totalSeconds = played.reduce((sum, session) => sum + session.seconds, 0)

  // Every local day that had play time, over the whole history.
  const first = played.reduce<Date | null>((min, session) => {
    const start = new Date(session.startedAt)
    return !min || start < min ? start : min
  }, null)
  const historyDays = first ? Math.max(1, Math.ceil((now.getTime() - new Date(first.getFullYear(), first.getMonth(), first.getDate()).getTime()) / 86_400_000) + 1) : 1
  const history = dailyTotals(played, Math.min(historyDays, 20 * 366), now)
  const activeDays = new Set(history.filter((day) => day.seconds > 0).map((day) => day.date))

  let longestStreak = 0
  let run = 0
  for (const day of history) {
    run = day.seconds > 0 ? run + 1 : 0
    longestStreak = Math.max(longestStreak, run)
  }
  const today = localKey(now)
  let cursor = activeDays.has(today) ? today : addDays(today, -1)
  let currentStreak = 0
  while (activeDays.has(cursor)) {
    currentStreak++
    cursor = addDays(cursor, -1)
  }

  const daily = history.slice(-days)
  while (daily.length < days) daily.unshift({ date: addDays(daily[0]?.date ?? today, -1), seconds: 0, topGameId: null })

  const weekly: WeekTotal[] = []
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7))
  const byDate = new Map(history.map((day) => [day.date, day.seconds]))
  for (let index = weeks - 1; index >= 0; index--) {
    const start = localKey(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() - index * 7))
    let seconds = 0
    for (let offset = 0; offset < 7; offset++) seconds += byDate.get(addDays(start, offset)) ?? 0
    weekly.push({ start, seconds })
  }

  const sorted = [...played].sort((a, b) => a.startedAt.localeCompare(b.startedAt))
  return {
    totalSeconds,
    sessions: played.length,
    daysPlayed: activeDays.size,
    averageSeconds: played.length ? Math.round(totalSeconds / played.length) : 0,
    longestSeconds: played.reduce((max, session) => Math.max(max, session.seconds), 0),
    firstPlayedAt: sorted[0]?.startedAt ?? null,
    lastPlayedAt: sorted.length ? sorted.reduce((max, session) => (session.endedAt > max ? session.endedAt : max), sorted[0]!.endedAt) : null,
    longestStreak,
    currentStreak,
    daily: daily.map(({ date, seconds }) => ({ date, seconds })),
    weekly
  }
}
