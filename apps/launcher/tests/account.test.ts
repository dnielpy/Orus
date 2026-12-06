import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AccountState, Game } from '../src/shared/types'
import type { CloudPlan } from '../src/main/account/cloudLibrary'
import { tempDir } from './fixtures'

vi.mock('../src/main/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const { AccountService, normalizeServerUrl } = await import('../src/main/account/accountService')

function game(id: number, extra: Partial<Game> = {}): Game {
  return {
    id,
    title: `Game ${id}`,
    installPath: `C:\\Games\\${id}`,
    iconPath: null,
    metadata: null,
    launch: null,
    ...extra
  } as Game
}

interface Call {
  method: string
  url: string
  headers: Record<string, string>
  body: unknown
}

function setup(responses: Record<string, unknown> = {}) {
  const dir = tempDir('orus-account-')
  const settings = new Map<string, string>()
  let token: string | null = null
  const calls: Call[] = []
  const states: AccountState[] = []
  const games: Game[] = []
  const applied: CloudPlan[] = []
  const cloudSessions: { cloudId: number; gameId: number; startedAt: string; endedAt: string; seconds: number }[] = []
  const forgotten: number[] = []
  const photo: { key: string | null; data: Buffer | null; legacy: string | null } = { key: null, data: null, legacy: null }
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const route = `${init?.method ?? 'GET'} ${new URL(url).pathname}`
    const raw = init?.body
    calls.push({ method: init?.method ?? 'GET', url, headers: (init?.headers ?? {}) as Record<string, string>, body: typeof raw === 'string' ? JSON.parse(raw) : raw })
    const answer = Object.entries(responses).find(([key]) => route.startsWith(key))?.[1]
    if (answer instanceof Response) return answer
    if (answer === undefined) return new Response(null, { status: 204 })
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  const service = new AccountService({
    getSetting: (key) => settings.get(key) ?? null,
    setSetting: (key, value) => void settings.set(key, value),
    deleteSetting: (key) => void settings.delete(key),
    getToken: () => token,
    setToken: (value) => {
      token = value
    },
    listGames: () => games,
    applyCloudLibrary: (plan) => {
      applied.push(plan)
      return plan.inserts.map((_, index) => 100 + index)
    },
    libraryChanged: vi.fn(),
    listGamesForSync: () => games.filter((g) => !g.installPath.startsWith('orus-cloud://')),
    setCloudSessions: (sessions) => void cloudSessions.splice(0, cloudSessions.length, ...sessions),
    forgetCloud: () => void forgotten.push(1),
    sessionsSince: (id) => [{ id, gameId: 1, startedAt: '2026-12-01T20:00:00Z', endedAt: '2026-12-01T21:00:00Z', seconds: 3600 }],
    photo: {
      cachedKey: () => photo.key,
      store: async (key, data) => {
        photo.key = key
        photo.data = data
      },
      clear: async () => {
        photo.key = null
        photo.data = null
      },
      legacyPath: () => photo.legacy,
      dropLegacy: async () => {
        photo.legacy = null
      }
    },
    skin: () => 'cinema',
    hardware: () => null,
    directories: { games: path.join(dir.path, 'games'), icons: path.join(dir.path, 'icons') },
    appVersion: '2.0.0',
    deviceName: 'DESK',
    fetch,
    onChange: (state) => states.push(state)
  })
  return { service, settings, calls, states, games, applied, cloudSessions, forgotten, dir, photo, token: () => token }
}

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

describe('normalizeServerUrl', () => {
  it('adds http and drops trailing slashes', () => {
    expect(normalizeServerUrl(' 192.168.20.188:3030/ ')).toBe('http://192.168.20.188:3030')
    expect(normalizeServerUrl('https://orus.example.com')).toBe('https://orus.example.com')
    expect(() => normalizeServerUrl('  ')).toThrow()
  })
})

describe('AccountService', () => {
  it('signs in, keeps the token and syncs the library', async () => {
    const { service, calls, token, settings, dir } = setup({
      'POST /api/auth/login': { user: { id: 1, username: 'Daniel', displayName: 'Daniel' }, token: 'tok' },
      'GET /api/config': { lancacheIp: '10.0.0.5', lancacheHost: 'lancache.steamcontent.com' },
      'POST /api/sync': { syncedAt: '2026-12-04T10:00:00Z', lastSessionId: 9, media: { games: {}, icons: [], profile: [] } }
    })
    cleanups.push(dir.cleanup)
    const state = await service.login('Daniel', 'secret123')
    service.stop()
    expect(token()).toBe('tok')
    expect(state.user?.username).toBe('Daniel')
    expect(state.lastSyncAt).toBe('2026-12-04T10:00:00Z')
    expect(service.lancacheIp()).toBe('10.0.0.5')
    expect(settings.get('account.sessionAck')).toBe('9')

    const login = calls.find((call) => call.url.endsWith('/api/auth/login'))!
    expect(login.body).toMatchObject({ client: 'launcher', deviceName: 'DESK' })
    const sync = calls.find((call) => call.url.endsWith('/api/sync'))!
    expect(sync.headers['Authorization']).toBe('Bearer tok')
    expect(sync.body).toMatchObject({ device: { name: 'DESK', appVersion: '2.0.0' }, profile: { skin: 'cinema' } })
    // The name and photo are the account's: a PC never sends its own.
    expect((sync.body as { profile: Record<string, unknown> }).profile).toEqual({ skin: 'cinema' })
    expect((sync.body as { sessions: unknown[] }).sessions).toHaveLength(1)
  })

  it('takes the account photo from the server and keeps a copy for offline use', async () => {
    const picture = new Response(new Uint8Array([1, 2, 3]), { status: 200 })
    const { service, dir, photo, settings } = setup({
      'POST /api/auth/login': { user: { id: 1, username: 'Daniel', displayName: 'Daniel', avatarFile: null }, token: 'tok' },
      'GET /api/auth/me': { id: 1, username: 'Daniel', displayName: 'Daniel', avatarFile: 'account-photo~photo-1.png' },
      'GET /api/media/profile/': picture,
      'POST /api/sync': { syncedAt: '2026-12-04T10:00:00Z', lastSessionId: 0, media: { games: {}, icons: [] } }
    })
    cleanups.push(dir.cleanup)
    const state = await service.login('Daniel', 'secret123')
    service.stop()
    expect(state.user?.avatarFile).toBe('account-photo~photo-1.png')
    expect(JSON.parse(settings.get('account.user')!).avatarFile).toBe('account-photo~photo-1.png')
    expect(photo.key).toBe('account-photo~photo-1.png')
    expect([...photo.data!]).toEqual([1, 2, 3])
  })

  it('sends a photo chosen before the profile was the account to an account without one', async () => {
    const { service, dir, photo, calls } = setup({
      'POST /api/auth/login': { user: { id: 1, username: 'Daniel', displayName: 'Daniel', avatarFile: null }, token: 'tok' },
      'GET /api/auth/me': { id: 1, username: 'Daniel', displayName: 'Daniel', avatarFile: null },
      'PUT /api/account/photo': { id: 1, username: 'Daniel', displayName: 'Daniel', avatarFile: 'account-photo~photo-2.png' },
      'GET /api/media/profile/': new Response(new Uint8Array([9]), { status: 200 }),
      'POST /api/sync': { syncedAt: '2026-12-04T10:00:00Z', lastSessionId: 0, media: { games: {}, icons: [] } }
    })
    cleanups.push(dir.cleanup)
    mkdirSync(path.join(dir.path, 'profile'), { recursive: true })
    photo.legacy = path.join(dir.path, 'profile', 'avatar-1.png')
    writeFileSync(photo.legacy, 'OLD')
    await service.login('Daniel', 'secret123')
    service.stop()
    const upload = calls.find((call) => call.method === 'PUT' && call.url.endsWith('/api/account/photo'))!
    expect(Buffer.from(upload.body as Uint8Array).toString()).toBe('OLD')
    expect(photo.legacy).toBeNull()
    expect(photo.key).toBe('account-photo~photo-2.png')
  })

  it('sets and removes the account photo', async () => {
    const { service, dir, photo } = setup({
      'POST /api/auth/login': { user: { id: 1, username: 'Daniel', displayName: 'Daniel' }, token: 'tok' },
      'PUT /api/account/photo': { id: 1, username: 'Daniel', displayName: 'Daniel', avatarFile: 'account-photo~photo-3.png' },
      'DELETE /api/account/photo': { id: 1, username: 'Daniel', displayName: 'Daniel', avatarFile: null },
      'POST /api/sync': { syncedAt: '2026-12-04T10:00:00Z', lastSessionId: 0, media: { games: {}, icons: [] } }
    })
    cleanups.push(dir.cleanup)
    await service.login('Daniel', 'secret123')
    service.stop()
    const set = await service.setPhoto(Buffer.from('PNG'))
    expect(set.user?.avatarFile).toBe('account-photo~photo-3.png')
    expect(photo.data?.toString()).toBe('PNG')
    const removed = await service.removePhoto()
    expect(removed.user?.avatarFile).toBeNull()
    expect(photo.key).toBeNull()
  })

  it('reports an unreachable server and keeps working offline', async () => {
    const { service, dir } = setup()
    cleanups.push(dir.cleanup)
    const failing = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    ;(service as unknown as { deps: { fetch: unknown } }).deps.fetch = failing
    await expect(service.login('Daniel', 'secret123')).rejects.toThrow(/Could not reach/)
    expect(service.state().user).toBeNull()
    expect(service.state().online).toBe(false)
  })

  it('lists only the images the server lacks', async () => {
    const { service, games, dir } = setup()
    cleanups.push(dir.cleanup)
    mkdirSync(path.join(dir.path, 'games', '3'), { recursive: true })
    mkdirSync(path.join(dir.path, 'icons'), { recursive: true })
    mkdirSync(path.join(dir.path, 'profile'), { recursive: true })
    for (const file of ['cover.jpg', 'hero.jpg']) writeFileSync(path.join(dir.path, 'games', '3', file), 'x')
    writeFileSync(path.join(dir.path, 'icons', 'hades.png'), 'x')
    writeFileSync(path.join(dir.path, 'profile', 'me.png'), 'x')
    games.push(
      game(3, {
        iconPath: 'C:\\Users\\me\\AppData\\Roaming\\Orus\\icons\\hades.png',
        metadata: { coverFile: 'cover.jpg', heroFile: 'hero.jpg', logoFile: 'missing.png', screenshotFiles: [] } as unknown as Game['metadata']
      }),
      game(4, { iconPath: 'hades.png' })
    )
    const urls = service.missingMedia({ games: { '3': ['cover.jpg'] }, icons: [], }).map((upload) => upload.url)
    const device = service.deviceId()
    expect(urls).toEqual([`/api/sync/media/${device}/games/3/hero.jpg`, `/api/sync/media/${device}/icons/hades.png`])
  })

  it('refuses Steam calls outside the allowed list and without an account', async () => {
    const { service, dir } = setup()
    cleanups.push(dir.cleanup)
    await expect(service.steam({ method: 'GET', path: '../../etc' })).rejects.toThrow(/not allowed/)
    await expect(service.steam({ method: 'GET', path: 'status' })).rejects.toThrow(/Sign in/)
  })

  it('signs out when the server forgets the login', async () => {
    const { service, settings, dir } = setup({ 'POST /api/sync': new Response(JSON.stringify({ detail: 'Not signed in' }), { status: 401 }) })
    cleanups.push(dir.cleanup)
    settings.set('account.user', JSON.stringify({ id: 1, username: 'Daniel', displayName: null }))
    ;(service as unknown as { deps: { setToken: (t: string) => void } }).deps.setToken('old')
    const state = await service.syncNow()
    service.stop()
    expect(state.user).toBeNull()
    expect(state.error).toMatch(/Sign in again/)
  })

  it('signs in and takes the whole cloud library, with the other PCs\' sessions, before sending anything', async () => {
    const steam = { type: 'uri' as const, uri: 'steam://rungameid/1145360' }
    const { service, calls, games, applied, cloudSessions, forgotten, settings, dir } = setup({
      'POST /api/auth/login': { user: { id: 1, username: 'Daniel', displayName: 'Daniel' }, token: 'tok' },
      'GET /api/config': { lancacheIp: '10.0.0.5' },
      'GET /api/sync/library': {
        library: [
          { id: 10, title: 'Hades', launch: steam, keys: ['steam:1145360', 'title:pc:hades'], category: 'game' },
          { id: 11, title: 'Celeste', keys: ['title:pc:celeste'], category: 'game', favorite: true },
          { id: 12, title: 'Hollow Knight', keys: ['title:pc:hollow knight'], category: 'game' }
        ],
        sessions: [
          { id: 500, gameId: 11, startedAt: '2026-12-01T20:00:00Z', endedAt: '2026-12-01T21:00:00Z', seconds: 3600 },
          { id: 501, gameId: 12, startedAt: '2026-12-02T20:00:00Z', endedAt: '2026-12-02T20:30:00Z', seconds: 1800 },
          { id: 502, gameId: 99, startedAt: '2026-12-02T20:00:00Z', endedAt: '2026-12-02T20:30:00Z', seconds: 60 }
        ]
      },
      'POST /api/sync': { syncedAt: '2026-12-04T10:00:00Z', lastSessionId: 0, media: { games: {}, icons: [], profile: [] } }
    })
    cleanups.push(dir.cleanup)
    games.push(game(1, { title: 'Celeste', platform: 'pc' }), game(2, { title: 'Hades', installPath: 'orus-cloud://old', platform: 'pc', launch: steam }), game(3, { title: 'Gone', installPath: 'orus-cloud://gone', platform: 'pc' }))
    await service.login('Daniel', 'secret123')
    service.stop()

    // The library is taken before anything is sent.
    const routes = calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)
    expect(routes.indexOf('GET /api/sync/library')).toBeLessThan(routes.indexOf('POST /api/sync'))
    expect(forgotten).toHaveLength(1)
    expect(settings.get('account.cloudUser')).toBe('1')

    const plan = applied[0]!
    expect(plan.inserts.map((insert) => insert.game.title)).toEqual(['Hollow Knight'])
    expect(plan.links.map((link) => [link.cloud.id, link.localId])).toEqual([
      [10, 2],
      [11, 1]
    ])
    expect(plan.links[1]!.game.favorite).toBe(true)
    expect(plan.drop).toEqual([3])
    // Sessions land on the local copy of each game; the new game got id 100.
    expect(cloudSessions.map((s) => [s.cloudId, s.gameId])).toEqual([
      [500, 1],
      [501, 100]
    ])
    // Only this PC's own games are sent.
    const sync = calls.find((call) => call.url.endsWith('/api/sync'))!
    expect((sync.body as { games: Game[] }).games.map((g) => g.id)).toEqual([1])
  })

  it('keeps sending to a server that cannot send the library yet', async () => {
    const { service, calls, settings, dir } = setup({
      'GET /api/sync/library': new Response(JSON.stringify({ detail: 'Not Found' }), { status: 404 }),
      'POST /api/sync': { syncedAt: '2026-12-04T10:00:00Z', lastSessionId: 0, media: { games: {}, icons: [], profile: [] } }
    })
    cleanups.push(dir.cleanup)
    settings.set('account.user', JSON.stringify({ id: 1, username: 'Daniel', displayName: null }))
    ;(service as unknown as { deps: { setToken: (t: string) => void } }).deps.setToken('tok')
    const state = await service.syncNow()
    service.stop()
    expect(state.error).toBeNull()
    expect(calls.some((call) => call.url.endsWith('/api/sync'))).toBe(true)
  })

  it('tells the server about removed games until a sync takes them', async () => {
    const { service, calls, settings, dir } = setup({
      'GET /api/sync/library': { library: [], sessions: [] },
      'POST /api/sync': { syncedAt: '2026-12-04T10:00:00Z', lastSessionId: 0, media: { games: {}, icons: [], profile: [] } }
    })
    cleanups.push(dir.cleanup)
    settings.set('account.user', JSON.stringify({ id: 1, username: 'Daniel', displayName: null }))
    ;(service as unknown as { deps: { setToken: (t: string) => void } }).deps.setToken('tok')
    service.noteRemoved(game(5, { title: 'Hollow Knight', platform: 'pc' }))
    await service.syncNow()
    service.stop()
    const sync = calls.find((call) => call.url.endsWith('/api/sync'))!
    expect((sync.body as { removed: unknown[] }).removed).toEqual([{ title: 'Hollow Knight', platform: 'pc', launch: null, metadata: null }])
    expect(settings.get('account.removed')).toBe('[]')
  })
})
