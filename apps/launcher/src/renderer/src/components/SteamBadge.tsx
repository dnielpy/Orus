import steamBadge from '../assets/steam-badge.svg'
import { useLauncher } from '../store'

/** True when the server's Steam cache has this game downloaded. */
export function useOnSteamCache(appId: number | null): boolean {
  return useLauncher((state) => {
    if (appId === null) return false
    const app = state.steamLibrary?.apps.find((item) => item.app_id === appId)
    return app !== undefined && (app.state === 'up_to_date' || app.state === 'downloaded')
  })
}

/** Marks games the server's Steam cache has, in the same place and size as the Switch badge. */
export function SteamBadge({ className = 'h-7 w-7' }: { className?: string }) {
  return (
    <img
      src={steamBadge}
      alt="On the Steam cache"
      title="Downloaded in the server's Steam cache"
      draggable={false}
      className={`rounded-full shadow-[0_2px_8px_rgba(0,0,0,0.45)] ${className}`}
    />
  )
}
