import { useEffect, useMemo, useState } from 'react'
import type { Game, PlaySessionRecord } from '@shared/types'
import { computeGameStats } from '@shared/gameStats'
import { formatDate, formatPlaytime } from '../format'
import { errorMessage } from '../store'

type Range = 'days' | 'weeks'

function Tile({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="rounded-lg bg-canvas px-4 py-3.5">
      <div className="truncate font-display text-2xl font-semibold leading-none">{value}</div>
      <div className="mt-1.5 text-xs text-muted">{label}</div>
      {detail && <div className="mt-0.5 truncate text-xs text-muted/80">{detail}</div>}
    </div>
  )
}

function shortDate(key: string, withMonth: boolean): string {
  const [year, month, day] = key.split('-').map(Number)
  const date = new Date(year!, month! - 1, day!)
  return withMonth ? date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : String(day)
}

/** Bars for each day or week, with the hours on hover. */
function Chart({ bars }: { bars: { key: string; label: string; title: string; seconds: number }[] }) {
  const max = Math.max(1, ...bars.map((bar) => bar.seconds))
  return (
    <div className="flex h-44 items-end gap-[3px]" role="img" aria-label="Play time chart">
      {bars.map((bar, index) => (
        <div key={bar.key} className="group relative flex h-full min-w-0 flex-1 flex-col items-center justify-end" title={bar.title}>
          <div
            className={`w-full rounded-t-[3px] transition-colors ${bar.seconds > 0 ? 'bg-accent group-hover:bg-accent-bright' : 'bg-raised'}`}
            style={{ height: bar.seconds > 0 ? `${Math.max(4, (bar.seconds / max) * 100)}%` : '3px' }}
          />
          <span className={`mt-1.5 text-[10px] text-muted ${index % Math.ceil(bars.length / 10) === 0 || index === bars.length - 1 ? '' : 'invisible'}`}>{bar.label}</span>
        </div>
      ))}
    </div>
  )
}

/** The game's own statistics: hours over time, days played, sessions and streaks. */
export function GameStatsTab({ game }: { game: Game }) {
  const [sessions, setSessions] = useState<PlaySessionRecord[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [range, setRange] = useState<Range>('days')

  useEffect(() => {
    setSessions(null)
    window.api.stats
      .game(game.id)
      .then(setSessions)
      .catch((failure) => setError(errorMessage(failure)))
  }, [game.id, game.playtimeSeconds])

  const stats = useMemo(() => (sessions ? computeGameStats(sessions, { days: 30, weeks: 12 }) : null), [sessions])

  if (error) return <p className="text-sm text-muted">{error}</p>
  if (!stats) return <p className="text-sm text-muted">Loading…</p>
  if (stats.sessions === 0) return <p className="rounded-md bg-canvas px-4 py-3 text-sm text-muted">No play sessions yet. Play it from Orus and the hours show up here.</p>

  const bars =
    range === 'days'
      ? stats.daily.map((day, index) => ({ key: day.date, label: shortDate(day.date, index === 0), title: `${shortDate(day.date, true)}: ${formatPlaytime(day.seconds)}`, seconds: day.seconds }))
      : stats.weekly.map((week) => ({ key: week.start, label: shortDate(week.start, true), title: `Week of ${shortDate(week.start, true)}: ${formatPlaytime(week.seconds)}`, seconds: week.seconds }))
  const inRange = bars.reduce((sum, bar) => sum + bar.seconds, 0)

  return (
    <div className="flex flex-col gap-7">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile label="Played in total" value={formatPlaytime(stats.totalSeconds)} />
        <Tile label="Days played" value={String(stats.daysPlayed)} />
        <Tile label="Sessions" value={String(stats.sessions)} />
        <Tile label="Average session" value={formatPlaytime(stats.averageSeconds)} />
        <Tile label="Longest session" value={formatPlaytime(stats.longestSeconds)} />
        <Tile label="Longest streak" value={`${stats.longestStreak} ${stats.longestStreak === 1 ? 'day' : 'days'}`} detail={stats.currentStreak > 0 ? `${stats.currentStreak} in a row right now` : undefined} />
        <Tile label="First played" value={formatDate(stats.firstPlayedAt)} />
        <Tile label="Last played" value={formatDate(stats.lastPlayedAt)} />
      </div>

      <section className="flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold">{range === 'days' ? 'Last 30 days' : 'Last 12 weeks'}</h3>
            <p className="text-xs text-muted">{formatPlaytime(inRange)}</p>
          </div>
          <div className="flex gap-1 rounded-md bg-canvas p-1">
            {(['days', 'weeks'] as const).map((item) => (
              <button key={item} type="button" onClick={() => setRange(item)} className={`rounded-sm px-3 py-1 text-xs ${range === item ? 'bg-raised text-ink' : 'text-muted hover:text-ink'}`}>
                {item === 'days' ? 'Per day' : 'Per week'}
              </button>
            ))}
          </div>
        </div>
        <Chart bars={bars} />
      </section>
    </div>
  )
}
