import Database from 'better-sqlite3'
import { sqliteAvailable } from './sqlite'
import { describe, expect, it } from 'vitest'
import { migrate } from '../src/main/db/database'
import { MIGRATIONS } from '../src/main/db/migrations'
import { Repository } from '../src/main/db/repository'
import type { GameMetadata } from '../src/shared/types'
import type { ScanCandidate } from '../src/main/scanner/types'

function setup() {
  const db = new Database(':memory:')
  migrate(db)
  return new Repository(db)
}

function candidate(overrides: Partial<ScanCandidate> = {}): ScanCandidate {
  return {
    installPath: 'D:\\Juegos\\Forza Horizon 5',
    folderName: 'Forza Horizon 5 MULTi16 ElAmigos',
    title: 'Forza Horizon 5 Premium Edition',
    searchTitle: 'Forza Horizon 5',
    sources: ['folder'],
    category: 'game',
    engine: 'unknown',
    confidence: 80,
    needsReview: false,
    launch: { type: 'exe', exePath: 'D:\\Juegos\\Forza Horizon 5\\ForzaHorizon5.exe', args: '', workingDir: 'D:\\Juegos\\Forza Horizon 5' },
    exeCandidates: [{ path: 'D:\\Juegos\\Forza Horizon 5\\ForzaHorizon5.exe', score: 50, sizeBytes: 100 }],
    sizeBytes: 1000,
    ...overrides
  }
}

const metadata: GameMetadata = {
  source: 'steam',
  externalId: '1551360',
  name: 'Forza Horizon 5',
  shortDescription: 'Drive',
  description: null,
  releaseDate: 'Nov 8, 2021',
  genres: ['Racing'],
  developers: [],
  publishers: [],
  rating: 90,
  ratingLabel: 'Very Positive',
  ratingCount: 1000,
  metacritic: 92,
  storeUrl: null,
  coverFile: 'cover.jpg',
  heroFile: 'hero.jpg',
  logoFile: null,
  screenshotFiles: []
}

describe.skipIf(!sqliteAvailable)('Repository', () => {
  it('queues new games for metadata and skips tools', () => {
    const repository = setup()
    repository.insertGame(candidate())
    repository.insertGame(candidate({ installPath: 'C:\\MSI Afterburner', title: 'MSI Afterburner', category: 'tool' }))
    expect(repository.gamesNeedingMetadata().map((game) => game.title)).toEqual(['Forza Horizon 5 Premium Edition'])
  })

  it('uses the catalog name as the title and keeps it across rescans', () => {
    const repository = setup()
    const id = repository.insertGame(candidate())
    repository.setMetadata(id, metadata, 'matched')
    expect(repository.getGame(id)!.title).toBe('Forza Horizon 5')
    repository.applyScanResult(id, candidate({ title: 'Forza Horizon 5 Premium Edition' }))
    expect(repository.getGame(id)!.title).toBe('Forza Horizon 5')
    expect(repository.getGame(id)!.metadata?.coverFile).toBe('cover.jpg')
  })

  it('never replaces a name the user typed', () => {
    const repository = setup()
    const id = repository.insertGame(candidate())
    repository.updateGame(id, { title: 'FH5', manualFields: ['title'] })
    repository.setMetadata(id, metadata, 'matched')
    expect(repository.getGame(id)!.title).toBe('FH5')
  })

  it('adds up play sessions', () => {
    const repository = setup()
    const id = repository.insertGame(candidate())
    const first = repository.startSession(id, '2026-11-01T10:00:00.000Z')
    repository.extendSession(first, '2026-11-01T11:00:00.000Z', 3600)
    const second = repository.startSession(id, '2026-11-02T10:00:00.000Z')
    repository.extendSession(second, '2026-11-02T10:30:00.000Z', 1800)
    const game = repository.getGame(id)!
    expect(game.playtimeSeconds).toBe(5400)
    expect(game.sessionCount).toBe(2)
    expect(game.lastPlayedAt).toBe('2026-11-02T10:00:00.000Z')
  })

  it('moves a game to tools and back', () => {
    const repository = setup()
    const id = repository.insertGame(candidate())
    repository.updateGame(id, { category: 'tool', manualFields: ['category'] })
    expect(repository.getGame(id)!.metadataStatus).toBe('skipped')
    repository.updateGame(id, { category: 'game' })
    expect(repository.getGame(id)!.metadataStatus).toBe('pending')
  })

  it('adds an emulator picked by hand, or converts a detected entry', () => {
    const repository = setup()
    const added = repository.addManualEntry({ exePath: 'E:\\Emus\\PCSX2\\pcsx2-qt.exe', installPath: 'E:\\Emus\\PCSX2', title: 'PCSX2', category: 'emulator', sizeBytes: 5 })
    expect(repository.getGame(added)).toMatchObject({ category: 'emulator', metadataStatus: 'skipped', sources: ['manual'], manualFields: ['category', 'exe'] })

    const detected = repository.insertGame(candidate({ installPath: 'E:\\Emus\\Dolphin', title: 'Dolphin', category: 'tool' }))
    const again = repository.addManualEntry({ exePath: 'E:\\Emus\\Dolphin\\Dolphin.exe', installPath: 'e:\\emus\\dolphin', title: 'Dolphin', category: 'emulator', sizeBytes: 5 })
    expect(again).toBe(detected)
    expect(repository.getGame(detected)!.category).toBe('emulator')
    expect(repository.getGame(detected)!.launch).toMatchObject({ exePath: 'E:\\Emus\\Dolphin\\Dolphin.exe' })
  })

  it('keeps a launch file picked by hand across rescans', () => {
    const repository = setup()
    const id = repository.insertGame(candidate())
    repository.setLaunchFile(id, 'D:\\Juegos\\Forza Horizon 5\\Start.bat', 120)
    expect(repository.getGame(id)!.launch).toMatchObject({ type: 'exe', exePath: 'D:\\Juegos\\Forza Horizon 5\\Start.bat', workingDir: 'D:\\Juegos\\Forza Horizon 5' })

    repository.applyScanResult(id, candidate())
    const game = repository.getGame(id)!
    expect(game.launch).toMatchObject({ exePath: 'D:\\Juegos\\Forza Horizon 5\\Start.bat' })
    expect(game.exeCandidates[0]!.path).toBe('D:\\Juegos\\Forza Horizon 5\\Start.bat')
    expect(game.exeCandidates).toHaveLength(2)
  })

  it('stores installer kinds', () => {
    const repository = setup()
    repository.replaceInstallers([{ kind: 'update', path: 'D:\\x', title: 'Forza Horizon 6', sizeBytes: 1 }])
    expect(repository.listInstallers()[0]!.kind).toBe('update')
  })
})

describe.skipIf(!sqliteAvailable)('migration 3', () => {
  it('keeps games and play sessions when the games table is rebuilt', () => {
    const db = new Database(':memory:')
    // Apply versions 1 and 2 only, as an older install would have.
    for (const migration of MIGRATIONS.filter((item) => item.version <= 2)) {
      db.exec(migration.sql)
      db.pragma(`user_version = ${migration.version}`)
    }
    db.prepare(`INSERT INTO games (install_path, folder_name, title, search_title, added_at, updated_at, last_seen_at) VALUES ('C:\\\\yuzu', 'yuzu', 'yuzu', 'yuzu', 'a', 'a', 'a')`).run()
    db.prepare(`INSERT INTO play_sessions (game_id, started_at, ended_at, seconds) VALUES (1, 'a', 'b', 600)`).run()
    db.pragma('foreign_keys = ON')

    migrate(db)
    db.pragma('foreign_keys = ON')
    const repository = new Repository(db)
    expect(repository.getGame(1)!.playtimeSeconds).toBe(600)
    repository.updateGame(1, { category: 'emulator' })
    expect(repository.getGame(1)!.category).toBe('emulator')
    expect(db.pragma('foreign_key_check')).toEqual([])
  })

  it('relocates a game keeping its hours and marks the location as chosen by hand', () => {
    const repository = setup()
    const id = repository.insertGame(candidate())
    const session = repository.startSession(id, '2026-01-01T10:00:00.000Z')
    repository.extendSession(session, '2026-01-01T11:00:00.000Z', 3600)
    repository.setStatus([id], 'missing')

    repository.relocateGame(id, {
      installPath: 'E:\\Games\\Forza',
      folderName: 'Forza',
      launch: { type: 'exe', exePath: 'E:\\Games\\Forza\\ForzaHorizon5.exe', args: '', workingDir: 'E:\\Games\\Forza' },
      exeCandidates: [{ path: 'E:\\Games\\Forza\\ForzaHorizon5.exe', score: 50, sizeBytes: 100 }],
      needsReview: false
    })
    const game = repository.getGame(id)!
    expect(game.installPath).toBe('E:\\Games\\Forza')
    expect(game.status).toBe('installed')
    expect(game.playtimeSeconds).toBe(3600)
    expect(game.manualFields).toContain('location')
  })

  it('refuses to move a game into the folder of another one', () => {
    const repository = setup()
    const id = repository.insertGame(candidate())
    repository.insertGame(candidate({ installPath: 'E:\\Games\\Taken', title: 'Taken' }))
    expect(() =>
      repository.relocateGame(id, { installPath: 'e:\\games\\taken', folderName: 'Taken', launch: null, exeCandidates: [], needsReview: false })
    ).toThrow('already lives in that folder')
  })

  it('keeps excluded paths and stores the platform of console games', () => {
    const repository = setup()
    repository.addExcludedPath('D:\\Juegos\\Old', 'Old game')
    repository.addExcludedPath('d:\\juegos\\old')
    const excluded = repository.listExcludedPaths()
    expect(excluded).toHaveLength(1)
    expect(excluded[0]).toMatchObject({ path: 'D:\\Juegos\\Old', label: 'Old game' })
    repository.removeExcludedPath(excluded[0]!.id)
    expect(repository.listExcludedPaths()).toEqual([])

    const id = repository.insertGame(
      candidate({
        installPath: 'D:\\Switch\\Celeste.nsp',
        folderName: 'Celeste.nsp',
        title: 'Celeste',
        platform: 'switch',
        launch: { type: 'rom', romPath: 'D:\\Switch\\Celeste.nsp', platform: 'switch' },
        exeCandidates: []
      })
    )
    expect(repository.getGame(id)).toMatchObject({ platform: 'switch', launch: { type: 'rom' } })
    expect(repository.getGame(repository.insertGame(candidate()))?.platform).toBe('pc')
  })
})

describe.runIf(sqliteAvailable)('sessions for the account sync', () => {
  it('includes imported sessions even when they are old, and the one still growing', () => {
    const repository = setup()
    const gameId = repository.insertGame(candidate())
    const live = repository.startSession(gameId, '2026-12-04T10:00:00.000Z')
    repository.extendSession(live, '2026-12-04T11:00:00.000Z', 3600)
    // An .orus backup brings sessions from last year: they get new ids
    repository.addSessions(gameId, [{ startedAt: '2025-01-01T20:00:00.000Z', endedAt: '2025-01-01T21:00:00.000Z', seconds: 3600 }])

    const ack = live + 1
    const sent = repository.sessionsSince(ack, '2026-12-04T10:30:00.000Z')
    expect(sent.map((session) => session.startedAt)).toEqual(['2026-12-04T10:00:00.000Z', '2025-01-01T20:00:00.000Z'])
    expect(repository.sessionsSince(ack, null).map((session) => session.startedAt)).toEqual(['2025-01-01T20:00:00.000Z'])
    expect(repository.sessionsForGame(gameId)).toHaveLength(2)
  })
})

describe.skipIf(!sqliteAvailable)('Repository: the account library', () => {
  it('keeps the other PCs sessions apart from what this PC sends', async () => {
    const { cloudOnlyGame } = await import('../src/main/account/cloudLibrary')
    const repository = setup()
    const id = repository.insertGame(candidate())
    const cloudOnly = repository.insertBackupGame(cloudOnlyGame({ id: 9, title: 'Hades' }, ['title:pc:hades'], '2026-12-04T00:00:00Z'))
    const own = repository.startSession(id, '2026-12-01T20:00:00Z')
    repository.extendSession(own, '2026-12-01T21:00:00Z', 3600)
    repository.importCloudSessions([
      { cloudId: 70, gameId: id, startedAt: '2026-12-02T20:00:00Z', endedAt: '2026-12-02T20:30:00Z', seconds: 1800 },
      { cloudId: 71, gameId: cloudOnly, startedAt: '2026-12-03T20:00:00Z', endedAt: '2026-12-03T20:10:00Z', seconds: 600 }
    ])
    // Taking the same sessions again updates them.
    repository.importCloudSessions([{ cloudId: 70, gameId: id, startedAt: '2026-12-02T20:00:00Z', endedAt: '2026-12-02T21:00:00Z', seconds: 3600 }])

    expect(repository.getGame(id)?.playtimeSeconds).toBe(7200)
    expect(repository.getGame(cloudOnly)?.playtimeSeconds).toBe(600)
    expect(repository.sessionsSince(0, null).map((session) => session.id)).toEqual([own])
    expect(repository.listGamesForSync().map((game) => [game.id, game.playtimeSeconds])).toEqual([[id, 3600]])
    expect(repository.listSessions()).toHaveLength(1)
    // The charts count every PC's sessions, not only this one's.
    expect(repository.listAllSessions().map((session) => session.startedAt)).toEqual(['2026-12-01T20:00:00Z', '2026-12-02T20:00:00Z', '2026-12-03T20:00:00Z'])

    repository.deleteCloudSessions([70])
    expect(repository.cloudSessionIds()).toEqual([71])
    expect(repository.forgetCloud()).toEqual([cloudOnly])
    expect(repository.cloudSessionIds()).toEqual([])
    expect(repository.listGames().map((game) => game.id)).toEqual([id])
  })
})
