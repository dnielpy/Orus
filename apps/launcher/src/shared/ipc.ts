import type {
  Game,
  EmulatedPlatform,
  EmulationPlatformState,
  ExcludedPath,
  ExportSummary,
  GamePatch,
  ImportSummary,
  LibraryRoot,
  MetadataCandidate,
  MetadataProgress,
  MetadataSource,
  PendingInstaller,
  ProfileState,
  ScanProgress,
  ScanSummary,
  AppState,
  DayPlaytime,
  GameRequirements,
  HardwareInfo,
  ScanMode,
  SettingsState,
  SkinId,
  UpdateStatus,
  AccountDevice,
  AccountState,
  CacheEnableResult,
  CacheStatus,
  PlaySessionRecord,
  SteamLibrary,
  SteamLoginState,
  SteamPcDownload,
  SteamStatus
} from './types'

export const IpcChannels = {
  libraryList: 'library:list',
  libraryUpdate: 'library:update',
  libraryLaunch: 'library:launch',
  libraryOpenFolder: 'library:open-folder',
  libraryChanged: 'library:changed',
  libraryRemove: 'library:remove',
  libraryChooseLaunchFile: 'library:choose-launch-file',
  libraryRelocate: 'library:relocate',
  libraryDelete: 'library:delete',
  exclusionsList: 'exclusions:list',
  exclusionsPick: 'exclusions:pick',
  exclusionsAdd: 'exclusions:add',
  exclusionsRemove: 'exclusions:remove',
  emulationGet: 'emulation:get',
  emulationSetEnabled: 'emulation:set-enabled',
  emulationSetEmulator: 'emulation:set-emulator',
  settingsSetSteamGridDbKey: 'settings:set-steamgriddb-key',
  settingsSetSkin: 'settings:set-skin',
  profileGet: 'profile:get',
  profileChoosePhoto: 'profile:choose-photo',
  profileRemovePhoto: 'profile:remove-photo',
  dataExport: 'data:export',
  dataImport: 'data:import',
  emulatorsAdd: 'emulators:add',
  installersList: 'installers:list',
  rootsList: 'roots:list',
  rootsAdd: 'roots:add',
  rootsRemove: 'roots:remove',
  rootsSetEnabled: 'roots:set-enabled',
  scanStart: 'scan:start',
  scanCancel: 'scan:cancel',
  scanIsRunning: 'scan:is-running',
  scanProgress: 'scan:progress',
  scanFinished: 'scan:finished',
  metadataSearch: 'metadata:search',
  metadataAssign: 'metadata:assign',
  metadataClear: 'metadata:clear',
  metadataRefresh: 'metadata:refresh',
  metadataProgress: 'metadata:progress',
  metadataGetProgress: 'metadata:get-progress',
  settingsGet: 'settings:get',
  settingsSetRawgKey: 'settings:set-rawg-key',
  openExternal: 'app:open-external',
  appState: 'app:state',
  hardwareGet: 'hardware:get',
  statsDaily: 'stats:daily',
  metadataRequirements: 'metadata:requirements',
  appCompleteOnboarding: 'app:complete-onboarding',
  appIsOnline: 'app:is-online',
  appResetEverything: 'app:reset-everything',
  windowMinimize: 'window:minimize',
  windowToggleFullscreen: 'window:toggle-fullscreen',
  windowClose: 'window:close',
  windowFullscreenChanged: 'window:fullscreen-changed',
  settingsSetScanMode: 'settings:set-scan-mode',
  dataImportLastBackup: 'data:import-last-backup',
  updatesGet: 'updates:get',
  updatesCheck: 'updates:check',
  updatesDownload: 'updates:download',
  updatesCancel: 'updates:cancel',
  updatesInstall: 'updates:install',
  updatesStatus: 'updates:status',
  statsGame: 'stats:game',
  accountGet: 'account:get',
  accountSetServer: 'account:set-server',
  accountSetup: 'account:setup',
  accountLogin: 'account:login',
  accountRegister: 'account:register',
  accountLogout: 'account:logout',
  accountSyncNow: 'account:sync-now',
  accountChanged: 'account:changed',
  accountDevices: 'account:devices',
  steamRequest: 'steam:request',
  cacheStatus: 'cache:status',
  cacheEnable: 'cache:enable',
  cacheTest: 'cache:test'
} as const

/** A call to the Steam cache's engine, through the Orus server. */
export interface SteamRequest {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  path: string
  body?: unknown
}

/** Where the window.api object comes from: the Windows launcher or the web app. */
export type Platform = 'desktop' | 'web'

export type Unsubscribe = () => void

export interface LauncherApi {
  /** desktop: the Windows launcher. web: the Orus web app, which only reads what the launchers synced. */
  platform: Platform
  library: {
    list(): Promise<Game[]>
    update(id: number, patch: GamePatch): Promise<Game>
    launch(id: number): Promise<void>
    openFolder(id: number): Promise<void>
    /** Deletes entries added by hand; hides detected ones so the next scan does not bring them back. */
    remove(id: number): Promise<void>
    /** Opens a file picker in the game folder to choose what starts the game (.exe, .bat, .cmd, a shortcut...). Null when cancelled. */
    chooseLaunchFile(id: number): Promise<Game | null>
    /** Opens a folder picker to point the game at a new location (moved or reinstalled). Null when cancelled. */
    relocate(id: number): Promise<Game | null>
    /** Takes the game out of the library for good and excludes its location, so scans never bring it back. */
    delete(id: number): Promise<void>
    /** Fires when games change outside the renderer: new covers, finished play sessions. */
    onChanged(listener: (payload: { runningGameIds: number[] }) => void): Unsubscribe
  }
  exclusions: {
    list(): Promise<ExcludedPath[]>
    /** Opens a folder picker. Returns the chosen folder without excluding it yet; null when cancelled. */
    pick(): Promise<string | null>
    /** Excludes a folder. Games inside it leave the library. */
    add(path: string): Promise<void>
    /** Stops excluding a folder; the next scan looks there again. */
    remove(id: number): Promise<void>
  }
  emulation: {
    get(platform: EmulatedPlatform): Promise<EmulationPlatformState>
    /** Turning a console on starts a scan for its games. */
    setEnabled(platform: EmulatedPlatform, enabled: boolean): Promise<EmulationPlatformState>
    /** null goes back to picking the emulator automatically. */
    setEmulator(platform: EmulatedPlatform, emulatorId: number | null): Promise<EmulationPlatformState>
  }
  emulators: {
    /** Opens a file picker for the emulator's executable. Resolves to null when the user cancels. */
    add(): Promise<Game | null>
  }
  installers: {
    list(): Promise<PendingInstaller[]>
  }
  roots: {
    list(): Promise<LibraryRoot[]>
    /** Opens a folder picker. Resolves to null when the user cancels. */
    add(): Promise<LibraryRoot | null>
    remove(id: number): Promise<void>
    setEnabled(id: number, enabled: boolean): Promise<void>
  }
  scan: {
    start(): Promise<void>
    cancel(): Promise<void>
    isRunning(): Promise<boolean>
    onProgress(listener: (progress: ScanProgress) => void): Unsubscribe
    onFinished(listener: (result: { summary: ScanSummary | null; error: string | null }) => void): Unsubscribe
  }
  metadata: {
    /** With a game id, searches the catalogs that fit that game's platform. */
    search(query: string, gameId?: number): Promise<MetadataCandidate[]>
    /** The game's PC requirements, fetched once for details saved by older versions. */
    requirements(gameId: number): Promise<GameRequirements | null>
    assign(gameId: number, source: MetadataSource, externalId: string): Promise<Game>
    /** Removes the match and keeps the game without cover or info. */
    clear(gameId: number): Promise<Game>
    refresh(gameId: number): Promise<Game>
    getProgress(): Promise<MetadataProgress>
    onProgress(listener: (progress: MetadataProgress) => void): Unsubscribe
  }
  settings: {
    get(): Promise<SettingsState>
    setRawgKey(key: string | null): Promise<SettingsState>
    setSteamGridDbKey(key: string | null): Promise<SettingsState>
    setSkin(skin: SkinId): Promise<SettingsState>
    setScanMode(mode: ScanMode): Promise<SettingsState>
  }
  updates: {
    get(): Promise<UpdateStatus>
    check(): Promise<UpdateStatus>
    /** Starts the download. Progress arrives through onStatus. */
    download(): Promise<void>
    cancel(): Promise<void>
    /** Closes Orus and runs the downloaded installer. */
    install(): Promise<void>
    onStatus(listener: (status: UpdateStatus) => void): Unsubscribe
  }
  /** The profile is the Orus account: its username and its photo. */
  profile: {
    get(): Promise<ProfileState>
    /** Asks for a picture and makes it the account's photo, on every PC and the web. Null when cancelled. */
    choosePhoto(): Promise<ProfileState | null>
    removePhoto(): Promise<ProfileState>
  }
  data: {
    /** Asks where to save, then writes games, play time, images and profile to one file. Null when cancelled. */
    export(): Promise<ExportSummary | null>
    /** Asks for a file and merges it into this library. Null when cancelled. */
    import(): Promise<ImportSummary | null>
    /** Restores the backup Orus saved when everything was reset. */
    importLastBackup(): Promise<ImportSummary | null>
  }
  hardware: {
    /** What is inside this PC. Read once per start; the first call can take a few seconds. */
    get(): Promise<HardwareInfo>
  }
  stats: {
    /** Play time per day for the last `days` days, today last. */
    daily(days: number): Promise<DayPlaytime[]>
    /** Every play session of one game. */
    game(gameId: number): Promise<PlaySessionRecord[]>
  }
  account: {
    get(): Promise<AccountState>
    /** Changes the Orus server. Signs out of the old one. */
    setServer(url: string): Promise<AccountState>
    /** Whether the server still takes a new account (only the first one is allowed). */
    setup(): Promise<{ open: boolean }>
    login(username: string, password: string): Promise<AccountState>
    register(username: string, password: string): Promise<AccountState>
    logout(): Promise<AccountState>
    syncNow(): Promise<AccountState>
    /** Every PC signed in to the account. */
    devices(): Promise<AccountDevice[]>
    onChanged(listener: (state: AccountState) => void): Unsubscribe
  }
  /** The Steam cache on the server: its downloads, queues and the Steam account it uses. */
  steam: {
    status(): Promise<SteamStatus>
    library(): Promise<SteamLibrary>
    /** Looks for updates now. */
    check(): Promise<unknown>
    /** kind games: download a game to the server; updates: bring it up to date. */
    enqueue(kind: 'games' | 'updates', appId: number, front?: boolean): Promise<unknown>
    remove(itemId: string): Promise<unknown>
    front(itemId: string): Promise<unknown>
    /** Pauses a job: it stays in the queue until resumed. Pausing the running one stops it there. */
    pause(itemId: string): Promise<unknown>
    resume(itemId: string): Promise<unknown>
    cancelCurrent(): Promise<unknown>
    /** Deletes a game from the cache's disk. */
    deleteGame(appId: number): Promise<unknown>
    /** What the PCs downloaded through the cache. */
    pcDownloads(): Promise<{ downloads: SteamPcDownload[] }>
    settings(patch: { autoUpdate?: boolean; intervalMinutes?: number }): Promise<unknown>
    login: {
      status(): Promise<SteamLoginState>
      start(username: string, password: string): Promise<SteamLoginState>
      code(code: string): Promise<SteamLoginState>
      answer(text: string): Promise<SteamLoginState>
      cancel(): Promise<SteamLoginState>
      logout(): Promise<SteamLoginState>
    }
  }
  /** This PC's use of the cache (the hosts file line). Only works in the Windows launcher. */
  cache: {
    status(): Promise<CacheStatus>
    /** Adds the cache's line to the hosts file. Windows asks for administrator rights. */
    enable(): Promise<CacheEnableResult>
    /** Checks the name resolves to the cache and the cache answers. */
    test(): Promise<CacheStatus>
  }
  app: {
    state(): Promise<AppState>
    completeOnboarding(): Promise<void>
    isOnline(): Promise<boolean>
    /**
     * Saves a full backup to Documents\Orus backups, checks it can be read back, then deletes every game,
     * hour, cover, setting and the profile, and restarts Orus at the welcome screens.
     */
    resetEverything(): Promise<{ backupPath: string }>
  }
  window: {
    minimize(): Promise<void>
    toggleFullscreen(): Promise<void>
    close(): Promise<void>
    onFullscreenChanged(listener: (fullscreen: boolean) => void): Unsubscribe
  }
  openExternal(url: string): Promise<void>
}
