import type { LauncherApi, SteamRequest } from './ipc'

/**
 * The Steam part of window.api over any transport: the launcher sends these through the main process
 * (which adds the account's token), the web through fetch with its session cookie.
 */
export function createSteamApi(request: (call: SteamRequest) => Promise<any>): LauncherApi['steam'] {
  return {
    status: () => request({ method: 'GET', path: 'status' }),
    library: () => request({ method: 'GET', path: 'library' }),
    check: () => request({ method: 'POST', path: 'library/check' }),
    enqueue: (kind, appId, front = false) => request({ method: 'POST', path: `queue/${kind}`, body: { app_id: appId, front } }),
    remove: (itemId) => request({ method: 'DELETE', path: `queue/items/${encodeURIComponent(itemId)}` }),
    front: (itemId) => request({ method: 'POST', path: `queue/items/${encodeURIComponent(itemId)}/front` }),
    pause: (itemId) => request({ method: 'POST', path: `queue/items/${encodeURIComponent(itemId)}/pause` }),
    resume: (itemId) => request({ method: 'POST', path: `queue/items/${encodeURIComponent(itemId)}/resume` }),
    cancelCurrent: () => request({ method: 'POST', path: 'current/cancel' }),
    deleteGame: (appId) => request({ method: 'DELETE', path: `library/${Number(appId)}` }),
    pcDownloads: () => request({ method: 'GET', path: 'pc-downloads' }),
    settings: (patch) =>
      request({ method: 'PUT', path: 'settings', body: { auto_update: patch.autoUpdate, interval_minutes: patch.intervalMinutes } }),
    login: {
      status: () => request({ method: 'GET', path: 'login' }),
      start: (username, password) => request({ method: 'POST', path: 'login', body: { username, password } }),
      code: (code) => request({ method: 'POST', path: 'login/code', body: { code } }),
      answer: (text) => request({ method: 'POST', path: 'login/answer', body: { text } }),
      cancel: () => request({ method: 'POST', path: 'login/cancel' }),
      logout: () => request({ method: 'DELETE', path: 'login' })
    }
  }
}

/** Only these engine paths can be reached; anything else is refused before it leaves the PC. */
const ALLOWED = [
  /^GET (status|library|login|log|pc-downloads)$/,
  /^POST (library\/check|queue\/(games|updates)|queue\/items\/[0-9a-f]+\/(front|pause|resume)|current\/cancel|login|login\/code|login\/answer|login\/cancel)$/,
  /^PUT (settings|queue\/(games|updates))$/,
  /^DELETE (queue\/items\/[0-9a-f]+|login|library\/[0-9]+)$/
]

export function isAllowedSteamRequest(call: SteamRequest): boolean {
  return ALLOWED.some((pattern) => pattern.test(`${call.method} ${call.path}`))
}
