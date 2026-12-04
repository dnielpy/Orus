import { describe, expect, it } from 'vitest'
import { computeGameStats } from '../src/shared/gameStats'
import { isAllowedSteamRequest } from '../src/shared/steamApi'
import { steamAppIdOf } from '../src/shared/steamGame'

function at(day: number, hour: number, minutes = 0): string {
  return new Date(2026, 11, day, hour, minutes).toISOString()
}

describe('computeGameStats', () => {
  const now = new Date(2026, 11, 10, 12)
  const sessions = [
    { startedAt: at(1, 20), endedAt: at(1, 22), seconds: 7200 },
    { startedAt: at(8, 20), endedAt: at(8, 21), seconds: 3600 },
    { startedAt: at(9, 20), endedAt: at(9, 20, 30), seconds: 1800 },
    { startedAt: at(10, 9), endedAt: at(10, 10), seconds: 3600 },
    { startedAt: at(10, 11), endedAt: at(10, 11), seconds: 0 }
  ]

  it('adds up hours, days, sessions and streaks', () => {
    const stats = computeGameStats(sessions, { now, days: 14, weeks: 3 })
    expect(stats.totalSeconds).toBe(16200)
    expect(stats.sessions).toBe(4)
    expect(stats.daysPlayed).toBe(4)
    expect(stats.averageSeconds).toBe(4050)
    expect(stats.longestSeconds).toBe(7200)
    expect(stats.longestStreak).toBe(3)
    expect(stats.currentStreak).toBe(3)
    expect(stats.firstPlayedAt).toBe(at(1, 20))
    expect(stats.lastPlayedAt).toBe(at(10, 10))
    expect(stats.daily).toHaveLength(14)
    expect(stats.daily.at(-1)).toEqual({ date: '2026-12-10', seconds: 3600 })
    // Weeks start on Monday: Dec 7 holds the 8th, 9th and 10th.
    expect(stats.weekly.map((week) => week.start)).toEqual(['2026-11-23', '2026-11-30', '2026-12-07'])
    expect(stats.weekly.map((week) => week.seconds)).toEqual([0, 7200, 9000])
  })

  it('handles a game never played', () => {
    const stats = computeGameStats([], { now, days: 7 })
    expect(stats).toMatchObject({ totalSeconds: 0, sessions: 0, daysPlayed: 0, currentStreak: 0, firstPlayedAt: null })
    expect(stats.daily).toHaveLength(7)
  })
})

describe('steamAppIdOf', () => {
  it('reads the Steam launch link or the id from the server', () => {
    expect(steamAppIdOf({ launch: { type: 'uri', uri: 'steam://rungameid/1145360' }, sources: ['steam'] })).toBe(1145360)
    expect(steamAppIdOf({ launch: null, sources: [], steamAppId: 440 })).toBe(440)
    expect(steamAppIdOf({ launch: { type: 'uri', uri: 'com.epicgames.launcher://x' }, sources: ['epic'] })).toBeNull()
  })
})

describe('isAllowedSteamRequest', () => {
  it('allows the engine actions the app uses, nothing else', () => {
    expect(isAllowedSteamRequest({ method: 'GET', path: 'status' })).toBe(true)
    expect(isAllowedSteamRequest({ method: 'POST', path: 'queue/games' })).toBe(true)
    expect(isAllowedSteamRequest({ method: 'DELETE', path: 'queue/items/abc123' })).toBe(true)
    expect(isAllowedSteamRequest({ method: 'POST', path: 'queue/items/abc123/pause' })).toBe(true)
    expect(isAllowedSteamRequest({ method: 'POST', path: 'queue/items/abc123/resume' })).toBe(true)
    expect(isAllowedSteamRequest({ method: 'DELETE', path: 'login' })).toBe(true)
    expect(isAllowedSteamRequest({ method: 'GET', path: '../admin' })).toBe(false)
    expect(isAllowedSteamRequest({ method: 'POST', path: 'status' })).toBe(false)
  })
})
