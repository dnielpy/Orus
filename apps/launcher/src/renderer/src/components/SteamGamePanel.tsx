import { useEffect, useState } from 'react'
import type { Game } from '@shared/types'
import { steamAppIdOf } from '@shared/steamGame'
import { formatDateTime } from '../format'
import { errorMessage, useLauncher } from '../store'

/**
 * The game on the server's Steam cache. Orus never updates the game on the PC: “up to date” means the
 * server has Steam's latest version, so Steam updates it from the network instead of the internet.
 */
export function SteamGamePanel({ game }: { game: Game }) {
  const { account, steamLibrary, steamStatus, loadSteam, setError } = useLauncher()
  const appId = steamAppIdOf(game)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (appId && account?.user && !steamLibrary) void loadSteam()
  }, [appId, account?.user, steamLibrary, loadSteam])

  if (!appId) return null
  const app = steamLibrary?.apps.find((item) => item.app_id === appId)
  const current = steamStatus?.current?.app_id === appId ? steamStatus.current : null
  const percent = current?.progress?.current?.percent ?? null

  async function enqueue(kind: 'games' | 'updates') {
    setBusy(true)
    try {
      await window.api.steam.enqueue(kind, appId!, true)
      await loadSteam()
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  let state: { dot: string; text: string }
  if (!account?.user) state = { dot: 'bg-line', text: 'Sign in to your Orus account to see it on the server' }
  else if (!steamLibrary) state = { dot: 'bg-line', text: 'Asking the server…' }
  else if (!app) state = { dot: 'bg-line', text: 'Not in the server’s Steam account' }
  else if (current || app.queue?.where === 'current') state = { dot: 'animate-pulse bg-accent-bright', text: `Downloading on the server${percent !== null ? `, ${Math.floor(percent)}%` : ''}` }
  else if (app.queue) state = { dot: 'bg-accent-bright', text: app.queue.kind === 'update' ? 'Update waiting on the server' : 'Waiting to download on the server' }
  else if (app.state === 'up_to_date' || app.state === 'downloaded') state = { dot: 'bg-[#35c46a]', text: 'Up to date on the server' }
  else if (app.state === 'needs_download') state = { dot: 'bg-warn', text: 'Not on the server yet' }
  else state = { dot: 'bg-line', text: app.state === 'unavailable' ? 'Steam does not offer it right now' : 'Not checked yet' }

  return (
    <section className="flex flex-col gap-2.5 rounded-lg bg-canvas px-4 py-3.5 text-sm">
      <h3 className="font-semibold">Steam cache</h3>
      <p className="flex items-center gap-2">
        <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${state.dot}`} aria-hidden />
        {state.text}
      </p>
      {app?.last_downloaded_at && <p className="text-xs text-muted">Last updated on the server {formatDateTime(app.last_downloaded_at)}</p>}
      {app && !app.queue && account?.user && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void enqueue(app.state === 'needs_download' || app.state === 'unknown' ? 'games' : 'updates')}
          className="self-start text-sm font-semibold text-accent-bright underline-offset-4 hover:underline disabled:opacity-50"
        >
          {app.state === 'needs_download' || app.state === 'unknown' ? 'Download to the server' : 'Check for an update now'}
        </button>
      )}
    </section>
  )
}
