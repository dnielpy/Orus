import type { LauncherApi, SteamRequest } from '@shared/ipc'
import { dailyTotals } from '@shared/stats'
import { createSteamApi, isAllowedSteamRequest } from '@shared/steamApi'
import type { AccountDevice, AccountState, AccountUser, CacheStatus, Game, HardwareInfo, PlaySessionRecord, ProfileState, SettingsState, UpdateStatus } from '@shared/types'

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

/** Calls the Orus API with the session cookie. A lost session goes back to the sign-in screen. */
export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': body instanceof Blob ? 'application/octet-stream' : 'application/json' },
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body)
    })
  } catch {
    throw new ApiError(0, 'Could not reach the Orus server')
  }
  if (response.status === 401 && !path.startsWith('/api/auth/')) {
    window.location.reload()
    throw new ApiError(401, 'Not signed in')
  }
  if (!response.ok) {
    const detail = await response
      .json()
      .then((json) => (json as { detail?: unknown } | null)?.detail)
      .catch(() => null)
    throw new ApiError(response.status, typeof detail === 'string' ? detail : Array.isArray(detail) ? 'Check what you typed' : `The server answered ${response.status}`)
  }
  if (response.status === 204) return null as T
  const text = await response.text()
  return (text ? JSON.parse(text) : null) as T
}

/** Asks for a picture file. Null when the user closes the picker. */
function pickPicture(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/png,image/jpeg,image/webp,image/gif,image/bmp'
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null), { once: true })
    input.addEventListener('cancel', () => resolve(null), { once: true })
    input.click()
  })
}

/** The picture cropped to a centered square, as a small PNG: what the launcher makes too. */
async function squarePng(file: File, size = 256): Promise<Blob> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('That file is not a picture Orus can open')
  })
  const side = Math.min(bitmap.width, bitmap.height)
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This browser cannot prepare the picture')
  context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size)
  bitmap.close()
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not prepare the picture'))), 'image/png'))
}

const notHere = (what = 'This') => () => Promise.reject(new Error(`${what} is only available in the Orus launcher on your PC`))
const noop = () => () => {}

let me: AccountUser | null = null
let library: Promise<Game[]> | null = null

export function setUser(user: AccountUser | null): void {
  me = user
}

function loadLibrary(): Promise<Game[]> {
  library = api<Game[]>('GET', '/api/library')
  return library
}

function account(): AccountState {
  return {
    serverUrl: window.location.origin,
    user: me,
    deviceName: 'Web',
    online: true,
    syncing: false,
    lastSyncAt: null,
    pending: false,
    error: null
  }
}

async function cacheStatus(): Promise<CacheStatus> {
  const config = await api<{ lancacheIp: string; lancacheHost: string }>('GET', '/api/config')
  return {
    supported: false,
    lancacheIp: config.lancacheIp,
    lancacheHost: config.lancacheHost,
    hostsLine: false,
    resolvedTo: null,
    reachable: null,
    checkedAt: null,
    error: null
  }
}

const EMPTY_HARDWARE: HardwareInfo = { cpu: null, gpus: [], memory: { totalBytes: 0, modules: [] }, motherboard: null, disks: [], os: null, collectedAt: new Date(0).toISOString() }
const SETTINGS: SettingsState = { hasRawgKey: false, hasSteamGridDbKey: false, skin: 'cinema', scanMode: 'auto' }
const UPDATES: UpdateStatus = { state: 'idle', currentVersion: 'web', latest: null, download: null, error: null, checkedAt: null }

const steamCall = (call: SteamRequest) => {
  if (!isAllowedSteamRequest(call)) return Promise.reject(new Error('That Steam action is not allowed'))
  return api(call.method, `/api/steam/${call.path}`, call.body)
}

/** window.api for the browser: reads what the launchers synced; anything that changes a PC is refused. */
export function createWebApi(): LauncherApi {
  return {
    platform: 'web',
    library: {
      list: loadLibrary,
      update: notHere('Changing a game'),
      launch: notHere('Playing'),
      openFolder: notHere('Opening folders'),
      remove: notHere('Removing games'),
      chooseLaunchFile: notHere('Choosing files'),
      relocate: notHere('Moving games'),
      delete: notHere('Removing games'),
      // The launchers sync every few minutes; look again every minute.
      onChanged: (listener) => {
        const timer = setInterval(() => listener({ runningGameIds: [] }), 60_000)
        return () => clearInterval(timer)
      }
    },
    exclusions: { list: async () => [], pick: async () => null, add: notHere(), remove: notHere() },
    emulation: {
      get: async (platform) => ({ platform, enabled: false, emulatorId: null, resolvedEmulatorId: null, gameCount: 0 }),
      setEnabled: notHere(),
      setEmulator: notHere()
    },
    emulators: { add: async () => null },
    installers: { list: async () => [] },
    roots: { list: async () => [], add: async () => null, remove: notHere(), setEnabled: notHere() },
    scan: { start: async () => undefined, cancel: async () => undefined, isRunning: async () => false, onProgress: noop, onFinished: noop },
    metadata: {
      search: async () => [],
      requirements: async (gameId) => (await (library ?? loadLibrary())).find((game) => game.id === gameId)?.metadata?.requirements ?? null,
      assign: notHere(),
      clear: notHere(),
      refresh: notHere(),
      getProgress: async () => ({ running: false, done: 0, total: 0, currentTitle: null }),
      onProgress: noop
    },
    settings: {
      get: async () => SETTINGS,
      setRawgKey: async () => SETTINGS,
      setSteamGridDbKey: async () => SETTINGS,
      setSkin: async () => SETTINGS,
      setScanMode: async () => SETTINGS
    },
    updates: { get: async () => UPDATES, check: async () => UPDATES, download: async () => undefined, cancel: async () => undefined, install: async () => undefined, onStatus: noop },
    profile: {
      get: () => api<ProfileState>('GET', '/api/profile'),
      choosePhoto: async () => {
        const file = await pickPicture()
        if (!file) return null
        const png = await squarePng(file)
        setUser(await api<AccountUser>('PUT', '/api/account/photo', png))
        return api<ProfileState>('GET', '/api/profile')
      },
      removePhoto: async () => {
        setUser(await api<AccountUser>('DELETE', '/api/account/photo'))
        return api<ProfileState>('GET', '/api/profile')
      }
    },
    data: { export: notHere('Exporting'), import: notHere('Importing'), importLastBackup: async () => null },
    hardware: {
      get: async () => (await api<AccountDevice[]>('GET', '/api/devices')).find((device) => device.hardware)?.hardware ?? EMPTY_HARDWARE
    },
    stats: {
      daily: async (days) => {
        const sessions = await api<PlaySessionRecord[]>('GET', `/api/sessions?days=${days}`)
        return dailyTotals(sessions, days)
      },
      game: (gameId) => api<PlaySessionRecord[]>('GET', `/api/sessions?gameId=${gameId}`)
    },
    app: {
      state: async () => ({ onboardingDone: true, fullscreen: false, lastBackupPath: null }),
      completeOnboarding: async () => undefined,
      isOnline: async () => navigator.onLine,
      resetEverything: notHere('Starting over')
    },
    window: { minimize: async () => undefined, toggleFullscreen: async () => undefined, close: async () => undefined, onFullscreenChanged: noop },
    openExternal: async (url) => {
      if (/^(https:|mailto:)/.test(url)) window.open(url, '_blank', 'noopener,noreferrer')
    },
    account: {
      get: async () => account(),
      setServer: notHere(),
      setup: () => api<{ open: boolean }>('GET', '/api/auth/setup'),
      login: async () => account(),
      register: async () => account(),
      logout: async () => {
        await api('POST', '/api/auth/logout').catch(() => undefined)
        window.location.reload()
        return { ...account(), user: null }
      },
      syncNow: async () => account(),
      devices: () => api<AccountDevice[]>('GET', '/api/devices'),
      onChanged: noop
    },
    steam: createSteamApi(steamCall),
    cache: {
      status: cacheStatus,
      enable: async () => ({ ok: false, reason: 'failed', status: await cacheStatus() }),
      test: cacheStatus
    }
  }
}
