import { nativeImage } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { AccountUser, ProfileState } from '@shared/types'
import type { Repository } from '../db/repository'

/** The account's photo as kept on this PC: the server's key and the local file. */
const PHOTO_KEY = 'profile.accountPhoto'
/** What Orus kept before the profile was the account. Read once to hand an old photo to the account. */
const LEGACY_NAME_KEY = 'profile.name'
const LEGACY_AVATAR_KEY = 'profile.avatar'
const AVATAR_SIZE = 256

interface CachedPhoto {
  key: string
  file: string
}

/** Crops the picture to a centered square and makes a small PNG. */
export function squarePhotoFromFile(source: string): Buffer {
  const image = nativeImage.createFromPath(source)
  if (image.isEmpty()) throw new Error('That file is not a picture Orus can open')
  const { width, height } = image.getSize()
  const side = Math.min(width, height)
  const square = image.crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side })
  return square.resize({ width: AVATAR_SIZE, height: AVATAR_SIZE, quality: 'best' }).toPNG()
}

/**
 * The profile is the Orus account: its username is the name, and its photo lives on the server.
 * This PC keeps a copy of the photo so it shows offline. Without an account there is no profile.
 */
export class ProfileService {
  constructor(
    private readonly repository: Repository,
    readonly directory: string,
    private readonly accountUser: () => AccountUser | null
  ) {}

  get(): ProfileState {
    const user = this.accountUser()
    if (!user) return { created: false, name: '', avatarFile: null }
    const cached = this.cached()
    const avatarFile = cached && user.avatarFile && cached.key === user.avatarFile ? cached.file : null
    return { created: true, name: user.username, avatarFile }
  }

  /** The server key of the photo this PC has a copy of. */
  cachedKey(): string | null {
    return this.cached()?.key ?? null
  }

  private cached(): CachedPhoto | null {
    try {
      const value = JSON.parse(this.repository.getSetting(PHOTO_KEY) ?? 'null') as CachedPhoto | null
      return value && typeof value.key === 'string' && typeof value.file === 'string' ? value : null
    } catch {
      return null
    }
  }

  /** Keeps the account's photo on this PC. A new file name each time avoids stale caches. */
  async storePhoto(key: string, data: Buffer): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true })
    const previous = this.cached()
    const extension = path.extname(key).toLowerCase().replace(/[^.a-z]/g, '') || '.png'
    const file = `account-${Date.now()}${extension}`
    await fs.writeFile(path.join(this.directory, file), data)
    this.repository.setSetting(PHOTO_KEY, JSON.stringify({ key, file } satisfies CachedPhoto))
    if (previous && previous.file !== file) await fs.rm(path.join(this.directory, path.basename(previous.file)), { force: true })
  }

  async clearPhoto(): Promise<void> {
    const previous = this.cached()
    this.repository.deleteSetting(PHOTO_KEY)
    if (previous) await fs.rm(path.join(this.directory, path.basename(previous.file)), { force: true })
  }

  /** A photo chosen on this PC before the profile was the account, if any. */
  legacyPhotoPath(): string | null {
    const file = this.repository.getSetting(LEGACY_AVATAR_KEY)
    return file ? path.join(this.directory, path.basename(file)) : null
  }

  async restoreLegacyPhoto(data: Buffer): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true })
    const previous = this.legacyPhotoPath()
    const file = `avatar-${Date.now()}.png`
    await fs.writeFile(path.join(this.directory, file), data)
    this.repository.setSetting(LEGACY_AVATAR_KEY, file)
    if (previous) await fs.rm(previous, { force: true })
  }

  /** The old local profile is gone once its photo reached the account (or the account already had one). */
  async dropLegacy(): Promise<void> {
    const photo = this.legacyPhotoPath()
    this.repository.deleteSetting(LEGACY_AVATAR_KEY)
    this.repository.deleteSetting(LEGACY_NAME_KEY)
    if (photo) await fs.rm(photo, { force: true })
  }

  /** The photo file shown now, for backups. */
  avatarPath(): string | null {
    const file = this.get().avatarFile
    return file ? path.join(this.directory, path.basename(file)) : null
  }
}
