import { describe, expect, it } from 'vitest'
import { identityKeys, normalizeTitle } from '../src/shared/gameIdentity'
import type { Game } from '../src/shared/types'
import { CLOUD_PATH_PREFIX, linkScannedToCloud, planCloudMerge } from '../src/main/account/cloudLibrary'
import type { ScanCandidate } from '../src/main/scanner/types'

function local(id: number, title: string, extra: Partial<Game> = {}): Game {
  return { id, title, searchTitle: title, installPath: `C:\\Games\\${title}`, platform: 'pc', launch: null, metadata: null, category: 'game', ...extra } as Game
}

function candidate(title: string, extra: Partial<ScanCandidate> = {}): ScanCandidate {
  return { installPath: `D:\\${title}`, folderName: title, title, searchTitle: title, sources: ['folder'], category: 'game', engine: 'unknown', confidence: 80, needsReview: false, launch: null, exeCandidates: [], sizeBytes: 0, ...extra }
}

describe('identityKeys', () => {
  it('matches the server: Steam id, catalog match and titles', () => {
    expect(normalizeTitle('Pokémon: Legends Arceus!')).toBe('pokemon legends arceus')
    const keys = identityKeys({ title: 'Hades', launch: { type: 'uri', uri: 'steam://rungameid/1145360' }, metadata: { source: 'rawg', externalId: '42', name: 'HADES' } })
    expect(keys.sort()).toEqual(['rawg:42', 'steam:1145360', 'title:pc:hades'])
  })
})

describe('planCloudMerge', () => {
  it('adds the account games this PC lacks, as not installed, once', () => {
    const plan = planCloudMerge(
      [local(1, 'Celeste')],
      [
        { id: 10, title: 'Celeste', keys: ['rawg:42', 'title:pc:celeste'] },
        { id: 11, title: 'Hades', keys: ['steam:1145360', 'title:pc:hades'], launch: { type: 'uri', uri: 'steam://rungameid/1145360' }, metadata: { coverFile: 'cover.jpg' } as Game['metadata'] },
        { id: 12, title: 'Steam', keys: ['title:pc:steam'], category: 'tool' }
      ],
      '2026-12-04T00:00:00Z'
    )
    expect(plan.drop).toEqual([])
    expect(plan.links.map((link) => [link.cloud.id, link.localId])).toEqual([[10, 1]])
    expect(plan.inserts).toHaveLength(1)
    const hades = plan.inserts[0]!.game
    expect(hades).toMatchObject({ title: 'Hades', status: 'missing', sources: ['cloud'], launch: { type: 'uri' }, metadataStatus: 'matched' })
    expect(hades.installPath.startsWith(CLOUD_PATH_PREFIX)).toBe(true)
  })

  it('drops a cloud-only game once this PC has it for real, or when it left the account', () => {
    const plan = planCloudMerge(
      [local(1, 'Hades', { launch: { type: 'uri', uri: 'steam://rungameid/1145360' } }), local(2, 'Hades', { installPath: `${CLOUD_PATH_PREFIX}steam:1145360` }), local(3, 'Gone', { installPath: `${CLOUD_PATH_PREFIX}title:pc:gone` })],
      [{ id: 10, title: 'Hades', keys: ['steam:1145360', 'title:pc:hades'] }]
    )
    expect(plan.inserts).toEqual([])
    expect(plan.links.map((link) => link.localId)).toEqual([1])
    expect(plan.drop).toEqual([2, 3])
  })
})

describe('linkScannedToCloud', () => {
  it('fills in the account game instead of adding a second copy', () => {
    const cloudOnly = local(7, 'Hollow Knight', { installPath: `${CLOUD_PATH_PREFIX}title:pc:hollow knight` })
    const result = linkScannedToCloud([candidate('Hollow Knight'), candidate('Celeste')], [cloudOnly, local(1, 'Hades')])
    expect(result.links.map((link) => link.id)).toEqual([7])
    expect(result.inserts.map((c) => c.title)).toEqual(['Celeste'])
  })
})
