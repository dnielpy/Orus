import type { Game } from './types'

const STEAM_URI = /^steam:\/\/rungameid\/(\d+)/i

/** The Steam app id of a game installed through Steam, or null. */
export function steamAppIdOf(game: Pick<Game, 'launch' | 'sources'> & { steamAppId?: number | null }): number | null {
  if (game.steamAppId) return game.steamAppId
  if (game.launch?.type === 'uri') {
    const match = STEAM_URI.exec(game.launch.uri)
    if (match) return Number(match[1])
  }
  return null
}
