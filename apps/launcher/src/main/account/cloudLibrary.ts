import { identityKeys } from '@shared/gameIdentity'
import type { Game } from '@shared/types'
import type { ScanCandidate } from '../scanner/types'

/**
 * The account's library on the server is the source of truth. A game of the account that is not on this PC
 * is kept here with this made-up location until the user points it at its folder (Locate game) or a scan finds it.
 */
export const CLOUD_PATH_PREFIX = 'orus-cloud://'

export function isCloudOnly(game: Pick<Game, 'installPath'>): boolean {
  return game.installPath.startsWith(CLOUD_PATH_PREFIX)
}

/** A game of the account as the server sends it: one per game, whatever PCs have it. */
export type CloudGame = Partial<Game> & Pick<Game, 'id' | 'title'> & { keys?: string[] }

/** A game ready for Repository.insertBackupGame. */
export type CloudOnlyGame = Omit<Game, 'id' | 'playtimeSeconds' | 'lastPlayedAt' | 'sessionCount'>

export interface CloudPlan {
  /** Games of the account this PC does not have yet. */
  inserts: { cloud: CloudGame; game: CloudOnlyGame }[]
  /** Games this PC already has: they take the account's favorite and details where they lack them. */
  links: { cloud: CloudGame; localId: number; game: CloudOnlyGame }[]
  /** Cloud-only games that left the account, or that this PC now has for real. */
  drop: number[]
}

/** A play session of another PC, as the server sends it. */
export interface CloudSession {
  id: number
  gameId: number
  startedAt: string
  endedAt: string
  seconds: number
}

function cloudKeys(cloud: CloudGame): string[] {
  return cloud.keys && cloud.keys.length > 0 ? cloud.keys : identityKeys({ title: cloud.title, searchTitle: cloud.searchTitle, platform: cloud.platform, launch: cloud.launch, metadata: cloud.metadata })
}

export function cloudOnlyGame(cloud: CloudGame, keys: string[], now: string): CloudOnlyGame {
  const metadata = cloud.metadata ?? null
  return {
    installPath: `${CLOUD_PATH_PREFIX}${[...keys].sort()[0] ?? cloud.id}`,
    folderName: cloud.title,
    title: cloud.title,
    searchTitle: cloud.searchTitle || cloud.title,
    // A Steam game starts through Steam on any PC; a path from another PC means nothing here.
    launch: cloud.launch?.type === 'uri' ? cloud.launch : null,
    sources: ['cloud'],
    category: 'game',
    platform: cloud.platform ?? 'pc',
    engine: cloud.engine ?? 'unknown',
    confidence: cloud.confidence ?? 0,
    needsReview: false,
    exeCandidates: [],
    sizeBytes: cloud.sizeBytes ?? 0,
    status: 'missing',
    hidden: false,
    favorite: cloud.favorite ?? false,
    iconPath: null,
    manualFields: (cloud.manualFields ?? []).filter((field) => field === 'title' || field === 'match'),
    metadata,
    metadataStatus: metadata ? (cloud.metadataStatus ?? 'matched') : 'pending',
    addedAt: cloud.addedAt ?? now,
    updatedAt: now,
    lastSeenAt: now
  }
}

/**
 * What this PC must add or drop so its library is the account's: every game of the account shows up,
 * and a game this PC already has (installed or not) is never added twice.
 */
export function planCloudMerge(local: Game[], cloud: CloudGame[], now = new Date().toISOString()): CloudPlan {
  const real = local.filter((game) => !isCloudOnly(game)).map((game) => ({ game, keys: new Set(identityKeys(game)) }))
  const placeholders = local.filter(isCloudOnly).map((game) => ({ game, keys: new Set(identityKeys(game)) }))
  const kept = new Set<number>()
  const taken = new Set<string>()
  const plan: CloudPlan = { inserts: [], links: [], drop: [] }

  for (const game of cloud) {
    const keys = cloudKeys(game)
    if (keys.some((key) => taken.has(key))) continue
    for (const key of keys) taken.add(key)
    const shared = (entry: { keys: Set<string> }) => keys.some((key) => entry.keys.has(key))
    // Every game this PC has, installed or not, is linked: its hours on other PCs come with it.
    const mine = real.find(shared)
    if (mine) {
      plan.links.push({ cloud: game, localId: mine.game.id, game: cloudOnlyGame(game, keys, now) })
      continue
    }
    // Programs and emulators belong to the PC they were found on.
    if ((game.category ?? 'game') !== 'game' || game.hidden) continue
    const placeholder = placeholders.find((entry) => !kept.has(entry.game.id) && shared(entry))
    if (placeholder) {
      kept.add(placeholder.game.id)
      plan.links.push({ cloud: game, localId: placeholder.game.id, game: cloudOnlyGame(game, keys, now) })
      continue
    }
    plan.inserts.push({ cloud: game, game: cloudOnlyGame(game, keys, now) })
  }

  plan.drop = placeholders.filter((entry) => !kept.has(entry.game.id)).map((entry) => entry.game.id)
  return plan
}

/**
 * Splits a scan's new games: those that are a cloud-only game of the account fill that game in (it becomes
 * installed here) instead of adding a second copy; only the rest are new.
 */
export function linkScannedToCloud(inserts: ScanCandidate[], local: Game[]): { inserts: ScanCandidate[]; links: { id: number; candidate: ScanCandidate }[] } {
  const placeholders = local.filter(isCloudOnly).map((game) => ({ id: game.id, keys: new Set(identityKeys(game)) }))
  const used = new Set<number>()
  const result: { inserts: ScanCandidate[]; links: { id: number; candidate: ScanCandidate }[] } = { inserts: [], links: [] }
  for (const candidate of inserts) {
    if (candidate.category !== 'game') {
      result.inserts.push(candidate)
      continue
    }
    const keys = identityKeys({ title: candidate.title, searchTitle: candidate.searchTitle, platform: candidate.platform, launch: candidate.launch })
    const match = placeholders.find((entry) => !used.has(entry.id) && keys.some((key) => entry.keys.has(key)))
    if (match) {
      used.add(match.id)
      result.links.push({ id: match.id, candidate })
    } else {
      result.inserts.push(candidate)
    }
  }
  return result
}
