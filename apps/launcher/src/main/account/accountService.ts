import { randomUUID } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import path from 'node:path'
import type { SteamRequest } from '@shared/ipc'
import { isAllowedSteamRequest } from '@shared/steamApi'
import type { AccountDevice, AccountState, AccountUser, Game, HardwareInfo, SkinId } from '@shared/types'
import { identityKeys } from '@shared/gameIdentity'
import { log } from '../logger'
import { type CloudGame, type CloudPlan, type CloudSession, planCloudMerge } from './cloudLibrary'

/** The Orus server on Daniel's home network; any other can be set in Settings. */
export const DEFAULT_SERVER = 'http://192.168.20.188:3030'
export const DEFAULT_LANCACHE_IP = '192.168.20.197'
export const LANCACHE_HOST = 'lancache.steamcontent.com'

const SYNC_EVERY_MS = 5 * 60_000
const FIRST_SYNC_DELAY_MS = 8_000
const MAX_BACKOFF_MS = 15 * 60_000
const REQUEST_TIMEOUT_MS = 20_000
/** A session may still be growing when it is sent; anything that ended this close to the last sync goes again. */
const SESSION_OVERLAP_MS = 15 * 60_000

const KEYS = {
  server: 'account.server',
  user: 'account.user',
  deviceId: 'account.deviceId',
  sessionAck: 'account.sessionAck',
  lastSyncAt: 'account.lastSyncAt',
  removed: 'account.removed',
  cloudUser: 'account.cloudUser',
  lancacheIp: 'cache.lancacheIp'
} as const

export interface SessionRow {
  id: number
  gameId: number
  startedAt: string
  endedAt: string
  seconds: number
}

/** What the account needs from the rest of the app. Kept small so it can be tested without Electron. */
export interface AccountDeps {
  getSetting(key: string): string | null
  setSetting(key: string, value: string): void
  deleteSetting(key: string): void
  getToken(): string | null
  setToken(token: string | null): void
  listGames(): Game[]
  /** This PC's own games, with only the hours played on this PC: what the server is told. */
  listGamesForSync(): Game[]
  /**
   * Adds the account's games this PC lacks, brings the account's favorite and details into the games it has,
   * and drops cloud-only games that left the account, in one go. Returns the new games' ids, in order.
   */
  applyCloudLibrary(plan: CloudPlan): number[]
  /** Makes the other PCs' sessions here exactly these. */
  setCloudSessions(sessions: { cloudId: number; gameId: number; startedAt: string; endedAt: string; seconds: number }[]): void
  /** What came from another account goes. */
  forgetCloud(): void
  /** Covers of cloud games arrived: the library is shown again. */
  libraryChanged(): void
  sessionsSince(id: number, endedAfter: string | null): SessionRow[]
  /** The account's photo as kept on this PC. */
  photo: {
    cachedKey(): string | null
    store(key: string, data: Buffer): Promise<void>
    clear(): Promise<void>
    /** A photo chosen on this PC before the profile was the account. */
    legacyPath(): string | null
    dropLegacy(): Promise<void>
  }
  skin(): SkinId
  hardware(): HardwareInfo | null
  directories: { games: string; icons: string }
  appVersion: string
  deviceName: string
  fetch: (url: string, init?: RequestInit) => Promise<Response>
  onChange: (state: AccountState) => void
}

export class AccountError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

interface MediaInventory {
  games: Record<string, string[]>
  icons: string[]
}

interface SyncAnswer {
  syncedAt: string
  lastSessionId: number
  media: MediaInventory
}

interface CloudAnswer {
  library: CloudGame[]
  sessions: CloudSession[]
}

/** What the server needs to know which game was removed. */
type RemovedGame = Pick<Game, 'title' | 'platform' | 'launch'> & { metadata: Pick<NonNullable<Game['metadata']>, 'source' | 'externalId' | 'name'> | null }

export function normalizeServerUrl(raw: string): string {
  let url = raw.trim()
  if (!url) throw new Error('Type the address of your Orus server')
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`
  const parsed = new URL(url)
  return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`
}

/**
 * Signs this PC in to an Orus account. The account's library on the server is the source of truth:
 * every sync sends this PC's games and new play sessions, and takes back the account's whole library,
 * so a game of the account that is not on this PC shows up as not installed until the user locates it.
 * The PC only adds what the account does not have; the server merges copies of the same game.
 * Without a connection everything keeps working from the local database and the sync is retried,
 * waiting longer each time.
 */
export class AccountService {
  private online = false
  private syncing = false
  private error: string | null = null
  private failures = 0
  private again = false
  private timer: NodeJS.Timeout | null = null
  private stopped = false

  constructor(private readonly deps: AccountDeps) {}

  // ------------------------------------------------------------------ state

  serverUrl(): string {
    return this.deps.getSetting(KEYS.server) ?? DEFAULT_SERVER
  }

  user(): AccountUser | null {
    const raw = this.deps.getSetting(KEYS.user)
    if (!raw || !this.deps.getToken()) return null
    try {
      return JSON.parse(raw) as AccountUser
    } catch {
      return null
    }
  }

  deviceId(): string {
    let id = this.deps.getSetting(KEYS.deviceId)
    if (!id) {
      id = randomUUID()
      this.deps.setSetting(KEYS.deviceId, id)
    }
    return id
  }

  lancacheIp(): string {
    return this.deps.getSetting(KEYS.lancacheIp) ?? DEFAULT_LANCACHE_IP
  }

  state(): AccountState {
    return {
      serverUrl: this.serverUrl(),
      user: this.user(),
      deviceName: this.deps.deviceName,
      online: this.online,
      syncing: this.syncing,
      lastSyncAt: this.deps.getSetting(KEYS.lastSyncAt),
      pending: this.user() !== null && this.error !== null,
      error: this.error
    }
  }

  private emit(): AccountState {
    const state = this.state()
    this.deps.onChange(state)
    return state
  }

  // ------------------------------------------------------------------ signing in

  async setServer(raw: string): Promise<AccountState> {
    const url = normalizeServerUrl(raw)
    if (url !== this.serverUrl()) {
      await this.logout()
      this.deps.setSetting(KEYS.server, url)
    }
    this.error = null
    await this.refreshConfig()
    return this.emit()
  }

  async setup(): Promise<{ open: boolean }> {
    return (await this.call('GET', '/api/auth/setup', undefined, false)) as { open: boolean }
  }

  login(username: string, password: string): Promise<AccountState> {
    return this.signIn('/api/auth/login', username, password)
  }

  register(username: string, password: string): Promise<AccountState> {
    return this.signIn('/api/auth/register', username, password)
  }

  private async signIn(route: string, username: string, password: string): Promise<AccountState> {
    const answer = (await this.call(
      'POST',
      route,
      { username: username.trim(), password, client: 'launcher', deviceName: this.deps.deviceName },
      false
    )) as { user: AccountUser; token: string }
    this.deps.setToken(answer.token)
    this.deps.setSetting(KEYS.user, JSON.stringify(answer.user))
    // A new account starts from the first session.
    this.deps.setSetting(KEYS.sessionAck, '0')
    this.deps.deleteSetting(KEYS.removed)
    this.deps.deleteSetting(KEYS.lastSyncAt)
    this.online = true
    this.error = null
    await this.refreshConfig()
    this.emit()
    return this.syncNow()
  }

  async logout(): Promise<AccountState> {
    if (this.deps.getToken()) await this.call('POST', '/api/auth/logout').catch(() => undefined)
    this.deps.setToken(null)
    this.deps.deleteSetting(KEYS.user)
    this.deps.deleteSetting(KEYS.lastSyncAt)
    await this.deps.photo.clear()
    this.error = null
    this.clearTimer()
    return this.emit()
  }

  /** The cache's address on the network, from the server. Kept for when the server cannot be reached. */
  async refreshConfig(): Promise<void> {
    try {
      const config = (await this.call('GET', '/api/config', undefined, false)) as { lancacheIp: string }
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(config.lancacheIp)) this.deps.setSetting(KEYS.lancacheIp, config.lancacheIp)
    } catch (error) {
      log.warn('Could not read the server configuration', error)
    }
  }

  // ------------------------------------------------------------------ syncing

  start(): void {
    this.stopped = false
    if (this.user()) this.schedule(FIRST_SYNC_DELAY_MS)
    void this.refreshConfig()
  }

  stop(): void {
    this.stopped = true
    this.clearTimer()
  }

  /** Something changed (a game ended, covers arrived, a backup was imported): sync soon. */
  requestSync(delayMs = 20_000): void {
    if (!this.user() || this.stopped) return
    if (this.syncing) {
      this.again = true
      return
    }
    // A pending retry after a failure keeps its longer wait.
    if (this.failures > 0 && this.timer) return
    this.schedule(delayMs)
  }

  async syncNow(): Promise<AccountState> {
    this.clearTimer()
    await this.sync()
    return this.state()
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private schedule(delayMs: number): void {
    this.clearTimer()
    if (this.stopped) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.sync()
    }, delayMs)
  }

  private async sync(): Promise<void> {
    if (!this.user()) return
    if (this.syncing) {
      this.again = true
      return
    }
    this.syncing = true
    this.again = false
    this.emit()
    try {
      // The account is the source of truth: take it first, then tell it what changed here.
      await this.takeAccount()
      await this.takeCloudLibrary()
      const removed = this.removed()
      const answer = await this.sendLibrary(removed)
      this.deps.setSetting(KEYS.sessionAck, String(answer.lastSessionId))
      this.deps.setSetting(KEYS.lastSyncAt, answer.syncedAt)
      // Removals made while this sync was on its way go next time.
      this.deps.setSetting(KEYS.removed, JSON.stringify(this.removed().slice(removed.length)))
      await this.uploadMedia(answer.media)
      this.online = true
      this.error = null
      this.failures = 0
    } catch (error) {
      this.failures++
      this.error = error instanceof Error ? error.message : String(error)
      if (error instanceof AccountError && error.status === 401) {
        log.warn('The Orus server no longer accepts this login; signing out')
        this.deps.setToken(null)
        this.error = 'Your session ended. Sign in again.'
      } else {
        this.online = !(error instanceof AccountError && error.status === 0)
        log.warn('Sync failed', error)
      }
    } finally {
      this.syncing = false
      if (this.user()) {
        const retry = Math.min(MAX_BACKOFF_MS, 30_000 * 2 ** Math.max(0, this.failures - 1))
        this.schedule(this.again ? 2_000 : this.failures > 0 ? retry : SYNC_EVERY_MS)
      }
      this.emit()
    }
  }

  // ------------------------------------------------------------------ the profile: the account's name and photo

  private saveUser(user: AccountUser): void {
    this.deps.setSetting(KEYS.user, JSON.stringify(user))
  }

  /**
   * The account's username and photo, from the server. The photo is kept on this PC so it shows offline.
   * A photo chosen on this PC before the profile was the account goes to an account that has none.
   */
  private async takeAccount(): Promise<void> {
    let user = (await this.call('GET', '/api/auth/me')) as AccountUser
    if (!user || typeof user.username !== 'string') return
    const legacy = this.deps.photo.legacyPath()
    if (legacy) {
      let done = true
      if (!user.avatarFile && existsSync(legacy)) {
        const data = await fs.readFile(legacy).catch(() => null)
        try {
          if (data && data.length > 0) user = (await this.call('PUT', '/api/account/photo', data)) as AccountUser
        } catch (error) {
          // An older server cannot take it yet: it stays here and goes next time.
          if (error instanceof AccountError && error.status === 401) throw error
          log.warn('Could not send the old profile photo to the account', error)
          done = false
        }
      }
      if (done) await this.deps.photo.dropLegacy()
    }
    this.saveUser(user)
    await this.takePhoto(user)
    this.emit()
  }

  private async takePhoto(user: AccountUser): Promise<void> {
    const key = user.avatarFile ?? null
    if (!key) {
      if (this.deps.photo.cachedKey()) await this.deps.photo.clear()
      return
    }
    if (this.deps.photo.cachedKey() === key) return
    try {
      const response = await this.deps.fetch(`${this.serverUrl()}/api/media/profile/${encodeURIComponent(key)}`, {
        headers: { Authorization: `Bearer ${this.deps.getToken() ?? ''}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
      if (!response.ok) return
      const data = Buffer.from(await response.arrayBuffer())
      if (data.length > 0) await this.deps.photo.store(key, data)
    } catch (error) {
      log.warn('Could not download the profile photo', error)
    }
  }

  /** A new profile photo for the account, a PNG already cropped. Every PC and the web take it. */
  async setPhoto(png: Buffer): Promise<AccountState> {
    if (!this.user()) throw new Error('Sign in to your Orus account to add a profile photo')
    const user = (await this.call('PUT', '/api/account/photo', png)) as AccountUser
    this.saveUser(user)
    if (user.avatarFile) await this.deps.photo.store(user.avatarFile, png)
    return this.emit()
  }

  async removePhoto(): Promise<AccountState> {
    if (!this.user()) throw new Error('Sign in to your Orus account first')
    const user = (await this.call('DELETE', '/api/account/photo')) as AccountUser
    this.saveUser(user)
    await this.deps.photo.clear()
    return this.emit()
  }

  /** The game left the library on this PC: it leaves the account too, on every PC. */
  noteRemoved(game: Game): void {
    if (!this.user()) return
    const metadata = game.metadata ? { source: game.metadata.source, externalId: game.metadata.externalId, name: game.metadata.name } : null
    const entry: RemovedGame = { title: game.title, platform: game.platform, launch: game.launch?.type === 'uri' ? game.launch : null, metadata }
    this.deps.setSetting(KEYS.removed, JSON.stringify([...this.removed(), entry]))
    this.requestSync(3_000)
  }

  private removed(): RemovedGame[] {
    try {
      const list = JSON.parse(this.deps.getSetting(KEYS.removed) ?? '[]') as unknown
      return Array.isArray(list) ? (list as RemovedGame[]) : []
    } catch {
      return []
    }
  }

  /** Games on this PC for real, the ones it tells the server about. Cloud-only games came from the server. */
  private localGames(): Game[] {
    return this.deps.listGamesForSync()
  }

  /**
   * The account's library is the source of truth: every game of the account shows up here once, with its
   * favorite, details, covers, and the hours and sessions played on the other PCs.
   */
  private async takeCloudLibrary(): Promise<void> {
    const user = this.user()
    if (!user) return
    let cloud: CloudAnswer | null
    try {
      cloud = (await this.call('GET', `/api/sync/library?deviceId=${encodeURIComponent(this.deviceId())}`)) as CloudAnswer | null
    } catch (error) {
      // A server without this route is older than the launcher: it still takes what this PC sends.
      if (error instanceof AccountError && (error.status === 404 || error.status === 405)) {
        log.warn('The Orus server cannot send the account library yet; update the server')
        return
      }
      throw error
    }
    if (!cloud || !Array.isArray(cloud.library)) return
    if (this.deps.getSetting(KEYS.cloudUser) !== String(user.id)) {
      this.deps.forgetCloud()
      this.deps.setSetting(KEYS.cloudUser, String(user.id))
    }
    // A game removed here and not yet sent is not brought back.
    const removed = new Set(this.removed().flatMap((game) => identityKeys(game)))
    const library = (cloud.library ?? []).filter((game) => !(game.keys ?? identityKeys(game)).some((key) => removed.has(key)))
    const plan = planCloudMerge(this.deps.listGames(), library)
    const ids = this.deps.applyCloudLibrary(plan)

    const localOf = new Map<number, number>()
    for (const link of plan.links) localOf.set(link.cloud.id, link.localId)
    plan.inserts.forEach((insert, index) => {
      const id = ids[index]
      if (id !== undefined) localOf.set(insert.cloud.id, id)
    })
    const sessions = (cloud.sessions ?? []).flatMap((session) => {
      const gameId = localOf.get(session.gameId)
      return gameId === undefined ? [] : [{ cloudId: session.id, gameId, startedAt: session.startedAt, endedAt: session.endedAt, seconds: session.seconds }]
    })
    this.deps.setCloudSessions(sessions)
    log.info(`Account library: ${library.length} games (${plan.inserts.length} new here, ${plan.drop.length} dropped), ${sessions.length} sessions from other PCs`)
    this.deps.libraryChanged()

    const covers = [...plan.inserts.map((insert, index) => ({ id: ids[index], cloud: insert.cloud })), ...plan.links.map((link) => ({ id: link.localId, cloud: link.cloud }))]
    if (await this.downloadCovers(covers)) this.deps.libraryChanged()
  }

  /** Covers and artwork this PC lacks, from the server, so every game looks the same as on the PC that has it. */
  private async downloadCovers(games: { id: number | undefined; cloud: CloudGame }[]): Promise<boolean> {
    let any = false
    const local = new Map(this.deps.listGames().map((game) => [game.id, game]))
    for (const { id, cloud } of games) {
      const metadata = id === undefined ? null : local.get(id)?.metadata
      if (id === undefined || !metadata) continue
      const files = [metadata.coverFile, metadata.heroFile, metadata.logoFile, ...(metadata.screenshotFiles ?? [])]
      for (const file of new Set(files)) {
        if (this.stopped || !this.user()) return any
        if (!file || path.basename(file) !== file) continue
        const target = path.join(this.deps.directories.games, String(id), file)
        if (existsSync(target)) continue
        try {
          const response = await this.deps.fetch(`${this.serverUrl()}/api/media/games/${cloud.id}/${encodeURIComponent(file)}`, {
            headers: { Authorization: `Bearer ${this.deps.getToken() ?? ''}` },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
          })
          if (!response.ok) continue
          const data = Buffer.from(await response.arrayBuffer())
          if (data.length === 0) continue
          await fs.mkdir(path.dirname(target), { recursive: true })
          await fs.writeFile(target, data)
          any = true
        } catch (error) {
          log.warn(`Could not download ${file} of ${cloud.title}`, error)
        }
      }
    }
    return any
  }

  /** The body of a sync: everything about this PC's library, and the sessions the server may lack. */
  buildPayload(removed: RemovedGame[] = this.removed()): Record<string, unknown> {
    const ack = Number(this.deps.getSetting(KEYS.sessionAck) ?? '0') || 0
    const lastSync = this.deps.getSetting(KEYS.lastSyncAt)
    const endedAfter = lastSync ? new Date(new Date(lastSync).getTime() - SESSION_OVERLAP_MS).toISOString() : null
    return {
      device: { id: this.deviceId(), name: this.deps.deviceName, appVersion: this.deps.appVersion, hardware: this.deps.hardware() },
      // The name and photo are the account's own: only the look goes from here.
      profile: { skin: this.deps.skin() },
      games: this.localGames(),
      sessions: this.deps.sessionsSince(ack, endedAfter),
      removed
    }
  }

  private async sendLibrary(removed: RemovedGame[]): Promise<SyncAnswer> {
    return (await this.call('POST', '/api/sync', this.buildPayload(removed))) as SyncAnswer
  }

  /** Images on this PC the server does not have yet. */
  missingMedia(media: MediaInventory): { url: string; file: string }[] {
    const device = encodeURIComponent(this.deviceId())
    const uploads: { url: string; file: string }[] = []
    for (const game of this.localGames()) {
      const have = new Set(media.games[String(game.id)] ?? [])
      const metadata = game.metadata
      const files = metadata ? [metadata.coverFile, metadata.heroFile, metadata.logoFile, ...metadata.screenshotFiles] : []
      for (const file of new Set(files)) {
        if (!file || have.has(file)) continue
        uploads.push({ url: `/api/sync/media/${device}/games/${game.id}/${encodeURIComponent(file)}`, file: path.join(this.deps.directories.games, String(game.id), file) })
      }
      if (game.iconPath) {
        const icon = path.basename(game.iconPath)
        if (!media.icons.includes(icon)) uploads.push({ url: `/api/sync/media/${device}/icons/${encodeURIComponent(icon)}`, file: path.join(this.deps.directories.icons, icon) })
      }
    }
    // Icons can be shared by several games.
    return uploads.filter((upload, index) => uploads.findIndex((other) => other.url === upload.url) === index && existsSync(upload.file))
  }

  private async uploadMedia(media: MediaInventory): Promise<void> {
    for (const upload of this.missingMedia(media)) {
      if (this.stopped || !this.user()) return
      const data = await fs.readFile(upload.file).catch(() => null)
      if (!data || data.length === 0) continue
      await this.call('PUT', upload.url, data)
    }
  }

  async devices(): Promise<AccountDevice[]> {
    if (!this.user()) return []
    return (await this.call('GET', '/api/devices')) as AccountDevice[]
  }

  // ------------------------------------------------------------------ the Steam cache

  async steam(request: SteamRequest): Promise<unknown> {
    if (!isAllowedSteamRequest(request)) throw new Error('That Steam action is not allowed')
    if (!this.user()) throw new Error('Sign in to your Orus account to use the Steam cache')
    return this.call(request.method, `/api/steam/${request.path}`, request.body)
  }

  // ------------------------------------------------------------------ HTTP

  async call(method: string, route: string, body?: unknown, auth = true): Promise<unknown> {
    const headers: Record<string, string> = {}
    const token = this.deps.getToken()
    if (auth && token) headers['Authorization'] = `Bearer ${token}`
    let payload: Uint8Array | string | undefined
    if (Buffer.isBuffer(body)) {
      headers['Content-Type'] = 'application/octet-stream'
      payload = new Uint8Array(body)
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
      payload = JSON.stringify(body)
    }
    let response: Response
    try {
      response = await this.deps.fetch(`${this.serverUrl()}${route}`, { method, headers, body: payload as RequestInit['body'], signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    } catch {
      this.online = false
      throw new AccountError(0, `Could not reach the Orus server at ${this.serverUrl()}`)
    }
    this.online = true
    if (!response.ok) {
      const detail = await response
        .json()
        .then((json) => (json as { detail?: unknown } | null)?.detail)
        .catch(() => null)
      const message = typeof detail === 'string' ? detail : Array.isArray(detail) ? 'Check what you typed' : `The server answered ${response.status}`
      throw new AccountError(response.status, message)
    }
    if (response.status === 204) return null
    const text = await response.text()
    return text ? JSON.parse(text) : null
  }
}
