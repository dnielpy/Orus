import type { GameMetadata, GamePlatform, LaunchTarget } from './types'

/** The parts of a game that say which game it is, wherever it is installed. */
export interface GameIdentity {
  title: string
  searchTitle?: string | null
  platform?: GamePlatform | null
  launch?: LaunchTarget | null
  metadata?: Pick<GameMetadata, 'source' | 'externalId' | 'name'> | null
}

const STEAM_URI = /^steam:\/\/rungameid\/(\d+)/i

/** The same as the server's normalize_title: no accents, lower case, words split by single spaces. */
export function normalizeTitle(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[^\x00-\x7f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/**
 * Every name a game goes by: its Steam app id, its catalog match and its titles. Two games that share any
 * of them are the same game. Kept in step with identity_keys on the server.
 */
export function identityKeys(game: GameIdentity): string[] {
  const keys = new Set<string>()
  if (game.launch?.type === 'uri') {
    const match = STEAM_URI.exec(game.launch.uri)
    if (match) keys.add(`steam:${Number(match[1])}`)
  }
  const metadata = game.metadata
  if (metadata?.source === 'steam' && /^\d+$/.test(String(metadata.externalId))) keys.add(`steam:${Number(metadata.externalId)}`)
  if (metadata?.source && metadata.externalId) keys.add(`${metadata.source}:${metadata.externalId}`)
  const platform = game.platform || 'pc'
  for (const title of [game.title, game.searchTitle, metadata?.name]) {
    const name = normalizeTitle(String(title ?? ''))
    if (name) keys.add(`title:${platform}:${name}`)
  }
  return [...keys]
}
