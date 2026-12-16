/** Where a detected game came from. A game can have several sources. */
/** minecraft: the Minecraft entry, started through SKlauncher or the official launcher. */
/** cloud: a game of the Orus account that is not on this PC (yet). */
export type DetectionSource = 'folder' | 'registry' | 'shortcut' | 'steam' | 'epic' | 'manual' | 'minecraft' | 'cloud'

/** Game engine inferred from files on disk. */
export type GameEngine = 'unity' | 'unreal' | 'gamemaker' | 'godot' | 'rpgmaker' | 'unknown'

/** Games go to the library, emulators to Emulators, launchers and utilities to Tools. */
export type GameCategory = 'game' | 'tool' | 'emulator'

/** How a library root should be treated by the classifier. */
export type RootCategory = 'games' | 'noisy'

export type RootKind = 'auto' | 'user'

export interface LibraryRoot {
  id: number
  path: string
  kind: RootKind
  category: RootCategory
  enabled: boolean
  available: boolean
  lastScannedAt: string | null
}

/** Consoles whose games Orus can find as files and start through an emulator. */
export type EmulatedPlatform = 'switch'
/** 'pc' for Windows games; the rest are emulated consoles. */
export type GamePlatform = 'pc' | EmulatedPlatform

export type LaunchTarget =
  | { type: 'exe'; exePath: string; args: string; workingDir: string }
  | { type: 'uri'; uri: string }
  /** A console game file, started with the emulator chosen for its platform. */
  | { type: 'rom'; romPath: string; platform: EmulatedPlatform }

export type GameStatus = 'installed' | 'missing' | 'unavailable'

export interface ExecutableCandidate {
  path: string
  score: number
  sizeBytes: number
}

export type MetadataSource = 'steam' | 'rawg' | 'steamgriddb'

/** Information about a game downloaded from a public catalog. */
export interface GameMetadata {
  source: MetadataSource
  externalId: string
  name: string
  shortDescription: string | null
  description: string | null
  releaseDate: string | null
  genres: string[]
  developers: string[]
  publishers: string[]
  /** 0 to 100. Share of positive reviews on Steam, or the RAWG rating scaled to 100. */
  rating: number | null
  ratingLabel: string | null
  ratingCount: number | null
  metacritic: number | null
  storeUrl: string | null
  /** Image files cached on disk, served as media://games/<id>/<file>. */
  coverFile: string | null
  heroFile: string | null
  logoFile: string | null
  screenshotFiles: string[]
  /** PC system requirements from the store. Undefined: not looked up yet (older details); null: none published. */
  requirements?: GameRequirements | null
}

/** One line of a requirements list, such as { label: 'Memory', value: '8 GB RAM' }. */
export interface RequirementItem {
  label: string
  value: string
}

export interface GameRequirements {
  minimum: RequirementItem[] | null
  recommended: RequirementItem[] | null
}

export interface HardwareGpu {
  name: string
  vramBytes: number | null
  driver: string | null
}

export interface HardwareMemoryModule {
  capacityBytes: number
  speedMhz: number | null
  manufacturer: string | null
  partNumber: string | null
}

export interface HardwareDisk {
  model: string
  sizeBytes: number
  /** SSD, HDD or null when Windows does not say. */
  mediaType: string | null
  /** NVMe, SATA, USB... */
  busType: string | null
}

/** What is inside this PC, read from Windows. Missing parts are null or empty. */
export interface HardwareInfo {
  cpu: { name: string; cores: number | null; threads: number | null; maxClockMhz: number | null } | null
  gpus: HardwareGpu[]
  memory: { totalBytes: number; modules: HardwareMemoryModule[] }
  motherboard: { manufacturer: string | null; product: string | null } | null
  disks: HardwareDisk[]
  os: string | null
  collectedAt: string
}

export interface DayPlaytime {
  /** Local date, YYYY-MM-DD. */
  date: string
  seconds: number
  /** The game played the longest that day, or null when nothing was played. */
  topGameId: number | null
}

/** pending: not looked up yet. matched: found. not_found: nothing matched. skipped: tools are never looked up. */
export type MetadataStatus = 'pending' | 'matched' | 'not_found' | 'skipped'

export interface Game {
  id: number
  installPath: string
  folderName: string
  title: string
  searchTitle: string
  launch: LaunchTarget | null
  sources: DetectionSource[]
  category: GameCategory
  platform: GamePlatform
  engine: GameEngine
  confidence: number
  needsReview: boolean
  exeCandidates: ExecutableCandidate[]
  sizeBytes: number
  status: GameStatus
  hidden: boolean
  favorite: boolean
  iconPath: string | null
  manualFields: ManualField[]
  metadata: GameMetadata | null
  metadataStatus: MetadataStatus
  playtimeSeconds: number
  lastPlayedAt: string | null
  sessionCount: number
  addedAt: string
  updatedAt: string
  lastSeenAt: string
  /** On the web: the PCs that have this game. Not set in the launcher. */
  devices?: GameDevice[]
  /** On the web: the Steam app id the server worked out. The launcher reads it from the launch target. */
  steamAppId?: number | null
}

/** One PC's copy of a game, as the web shows it. */
export interface GameDevice {
  id: string
  name: string
  status: GameStatus | null
  installPath: string | null
  playtimeSeconds: number
}

/** Fields the user changed by hand. A rescan never overwrites these. */
export type ManualField = 'title' | 'exe' | 'args' | 'category' | 'match' | 'location'

export interface PendingInstaller {
  id: number
  kind: 'installer' | 'update'
  path: string
  title: string
  sizeBytes: number
  detectedAt: string
}

export type ScanPhase = 'preparing' | 'sources' | 'folders' | 'executables' | 'saving' | 'icons' | 'done'

export interface ScanProgress {
  phase: ScanPhase
  message: string
  /** Folder being looked at right now, when there is one. */
  currentPath: string | null
  /** 0 to 1. */
  fraction: number
  foldersVisited: number
  gamesFound: number
}

export interface MetadataProgress {
  running: boolean
  done: number
  total: number
  currentTitle: string | null
}

/** One possible match shown when the user fixes a wrong cover or name. */
export interface MetadataCandidate {
  source: MetadataSource
  externalId: string
  name: string
  imageUrl: string | null
  released: string | null
}

export type SkinId = 'orus' | 'cinema' | 'mosaic'

/** auto: Orus looks all over the PC. manual: only in the folders the user chose. */
export type ScanMode = 'auto' | 'manual'

export interface SettingsState {
  hasRawgKey: boolean
  hasSteamGridDbKey: boolean
  skin: SkinId
  scanMode: ScanMode
}

export interface AppState {
  /** The welcome screens were completed (or skipped because a library already existed). */
  onboardingDone: boolean
  fullscreen: boolean
  /** A backup made when everything was reset, offered on the welcome screen. */
  lastBackupPath: string | null
}

/** A folder (or file) the scan never looks at. */
export interface ExcludedPath {
  id: number
  path: string
  /** Name of the game that was removed, when the exclusion came from removing it. */
  label: string | null
  addedAt: string
}

export interface EmulationPlatformState {
  platform: EmulatedPlatform
  enabled: boolean
  /** Emulator chosen by the user (a game id in the Emulators section); null picks one automatically. */
  emulatorId: number | null
  /** The emulator that will be used right now, after the automatic pick. */
  resolvedEmulatorId: number | null
  gameCount: number
}

export interface ScanSummary {
  added: number
  updated: number
  relinked: number
  missing: number
  installers: number
  errors: number
  durationMs: number
}

export interface GamePatch {
  title?: string
  exePath?: string
  launchArgs?: string
  hidden?: boolean
  favorite?: boolean
  category?: GameCategory
}

export type UpdateState = 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'downloaded' | 'installing' | 'error'

export interface UpdateStatus {
  state: UpdateState
  currentVersion: string
  latest: { version: string; notes: string | null; publishedAt: string | null; sizeBytes: number } | null
  download: { receivedBytes: number; totalBytes: number; bytesPerSecond: number } | null
  error: string | null
  checkedAt: string | null
}

/** The profile is the Orus account: its username and its photo. */
export interface ProfileState {
  /** True while signed in to an account. */
  created: boolean
  name: string
  /** Image file inside the profile folder, served as media://profile/<file>. */
  avatarFile: string | null
}

export interface ExportSummary {
  filePath: string
  games: number
  sessions: number
  images: number
  sizeBytes: number
}

export interface ImportSummary {
  gamesAdded: number
  gamesMerged: number
  sessionsAdded: number
  imagesRestored: number
  profileRestored: boolean
  exportedAt: string | null
}

/** A recorded play session. Day totals are worked out in local time from these. */
export interface PlaySessionRecord {
  gameId: number
  startedAt: string
  endedAt: string
  seconds: number
}

export interface AccountUser {
  id: number
  /** The account's one name, shown everywhere as the profile's name. */
  username: string
  displayName: string | null
  /** The account's profile photo on the server, served at /api/media/profile/<avatarFile>. */
  avatarFile?: string | null
}

/** The Orus account this PC syncs to. Without one, everything stays on this PC. */
export interface AccountState {
  serverUrl: string
  user: AccountUser | null
  /** The name this PC goes by on the server. */
  deviceName: string
  /** The server answered the last time it was asked. */
  online: boolean
  syncing: boolean
  lastSyncAt: string | null
  /** Changes are waiting to be sent (the last sync failed or a new one is due). */
  pending: boolean
  error: string | null
}

/** A PC signed in to the account, as the server last saw it. */
export interface AccountDevice {
  id: string
  name: string
  appVersion: string | null
  hardware: HardwareInfo | null
  lastSyncAt: string | null
}

/** Whether this PC downloads Steam games through the Orus cache. */
export interface CacheStatus {
  /** The cache only works on Windows, where the launcher edits the hosts file. */
  supported: boolean
  lancacheIp: string
  lancacheHost: string
  /** The hosts file has the cache's line. */
  hostsLine: boolean
  /** What the cache's name resolves to on this PC, or null when it does not resolve. */
  resolvedTo: string | null
  /** The cache answered its heartbeat. Null until tested. */
  reachable: boolean | null
  checkedAt: string | null
  error: string | null
}

export interface CacheEnableResult {
  ok: boolean
  /** declined: the person said no to the administrator prompt. */
  reason: 'declined' | 'failed' | null
  status: CacheStatus
}

export type SteamAppState = 'up_to_date' | 'needs_download' | 'downloaded' | 'unavailable' | 'unknown'

export interface SteamArt {
  cover: string
  cover_2x: string
  header: string
  hero: string
  logo: string
}

export interface SteamQueueRef {
  where: 'current' | 'updates' | 'games'
  id: string
  kind: string
  status?: string
}

/** A game of the Steam account the server downloads for. */
export interface SteamApp {
  app_id: number
  name: string
  bytes: number | null
  state: SteamAppState
  last_downloaded_at: string | null
  art: SteamArt | null
  queue: SteamQueueRef | null
  /** Being deleted from the cache right now; older engines leave it out. */
  deleting?: boolean
  delete_error?: string | null
}

export interface SteamLibrary {
  scanned_at: string | null
  scanning: boolean
  apps: SteamApp[]
}

export interface SteamQueueItem {
  id: string
  app_id: number
  name: string
  kind: 'update' | 'game' | string
  /** queued, paused, paused_for_update, retrying */
  status?: string
  paused?: boolean
  reason?: string | null
  retry_at?: string | null
  reached?: number
  bytes?: number | null
  added_at?: string
  art?: SteamArt | null
}

export interface SteamProgress {
  mode: string
  phase: string
  current: {
    name: string
    app_id: number | null
    started_at: string | null
    total_bytes: number | null
    downloaded_bytes: number
    percent: number | null
    /** After the first pass: the prefill retries the chunks that failed, without keeping them in the cache */
    retry?: { attempt: number; percent: number } | null
  } | null
  speed: { now_bytes_per_second: number; average_bytes_per_second: number; eta_seconds: number | null } | null
}

export interface SteamHistoryItem {
  id: string
  app_id: number
  name: string
  kind: string
  result: string
  bytes: number | null
  started_at: string | null
  finished_at: string | null
  duration_seconds: number | null
  reason: string | null
  art?: SteamArt | null
}

/** The last download or update of a game that brought something from the internet. */
export interface SteamLatestUpdate {
  app_id: number
  name: string
  kind: string
  started_at: string | null
  finished_at: string | null
  /** What came from the internet: the update's size. Null when it is not known. */
  downloaded_bytes: number | null
  game_bytes: number | null
  art?: SteamArt | null
}

/** A PC's download of a game through the cache. */
export interface SteamPcDownload {
  id: string
  client: string
  app_id: number | null
  name: string
  bytes: number
  /** What the cache already had; the rest came from the internet. */
  hit_bytes: number
  started_at: string
  finished_at: string
  active: boolean
  art?: SteamArt | null
}

export interface SteamStatus {
  active: boolean
  worker: 'idle' | 'scanning' | 'downloading' | 'blocked' | 'waiting_for_internet' | string
  current: (SteamQueueItem & { progress: SteamProgress | null }) | null
  updates: SteamQueueItem[]
  games: SteamQueueItem[]
  /** The one queue, in the order it runs: updates first, then games. Older engines leave it out. */
  queue?: SteamQueueItem[]
  history: SteamHistoryItem[]
  latest_updates?: SteamLatestUpdate[]
  settings: { auto_update: boolean; interval_minutes: number }
  last_check: { at: string | null; result: string | null; updates: unknown[]; error: string | null } | null
  next_check_at: string | null
  blocked: { reason?: string; message?: string } | string | null
  internet: { online: boolean | null; checked_at: string | null; break_at: string | null }
  cache: { bytes: number; measuring: boolean; limit_bytes: number; disk: { total: number; used: number; free: number } | null }
  logged_in: boolean
  service: { deployed: boolean; up: boolean; since: string | null; detail: string | null }
}

export type SteamLoginPhase = 'idle' | 'starting' | 'needs_code' | 'confirm_on_phone' | 'waiting' | 'done' | 'failed'

export interface SteamLoginState {
  state: SteamLoginPhase
  code_kind: 'app' | 'email' | null
  error: string | null
  prompt: string | null
  log: string[]
  started_at: number | null
  finished_at: number | null
  logged_in: boolean
}
