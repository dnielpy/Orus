import { shell } from 'electron'
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Game } from '@shared/types'
import { log } from '../logger'
import { parseAppManifest } from '../scanner/sources/steam'

/** Splits a command-line argument string, keeping quoted parts together. */
export function splitArgs(args: string): string[] {
  const result: string[] = []
  const pattern = /"([^"]*)"|(\S+)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(args)) !== null) result.push(match[1] ?? match[2] ?? '')
  return result
}

export async function launchGame(game: Game): Promise<void> {
  const launch = game.launch
  if (!launch) throw new Error('This game has no executable selected yet')

  if (launch.type === 'uri') {
    await shell.openExternal(launch.uri)
    return
  }
  if (launch.type === 'rom') throw new Error('Console games start through their emulator')

  const kind = launchKind(launch.exePath)
  if (kind === 'script') {
    await spawnDetached('cmd.exe', ['/d', '/s', '/c', `"${batchCommand(launch.exePath, launch.args)}"`], launch.workingDir, true)
    return
  }
  if (kind === 'other') {
    // Shortcuts (.lnk, .url) and anything else: open it the way Explorer would.
    const error = await shell.openPath(launch.exePath)
    if (error) throw new Error(error)
    return
  }

  // Games installed through Steam (Call of Duty, most DRM games) do nothing when their exe starts on its own:
  // they need Steam to start them. Hand those to Steam, even when the exe was picked by hand.
  const steamUri = await steamUriForExe(launch.exePath, game.title)
  if (steamUri) {
    if (launch.args.trim()) log.warn(`Launch options are ignored for ${game.title}: Steam starts it`)
    log.info(`Starting ${game.title} through Steam (${steamUri})`)
    await shell.openExternal(steamUri)
    return
  }

  try {
    await spawnDetached(launch.exePath, splitArgs(launch.args), launch.workingDir, false)
  } catch (error) {
    // EACCES / error 740: the exe asks for administrator rights. Let Windows handle the UAC prompt.
    log.warn(`Direct launch failed for ${launch.exePath}, falling back to the shell`, (error as NodeJS.ErrnoException).code)
    const shellError = await shell.openPath(launch.exePath)
    if (shellError) throw new Error(shellError)
  }
}

/** The folder of a Steam library game that holds this exe: `<library>/steamapps/common/<installDir>`. */
export function steamInstallOf(exePath: string): { steamapps: string; installDir: string } | null {
  let folder = path.dirname(exePath)
  for (;;) {
    const parent = path.dirname(folder)
    const grandparent = path.dirname(parent)
    if (parent === folder || grandparent === parent) return null
    if (path.basename(parent).toLowerCase() === 'common' && path.basename(grandparent).toLowerCase() === 'steamapps') {
      return { steamapps: grandparent, installDir: path.basename(folder) }
    }
    folder = parent
  }
}

const normalizeTitle = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, '')

/**
 * `steam://rungameid/<appid>` when the exe lives in a Steam library game folder, or null.
 * The app id comes from the library's appmanifest files, then from a steam_appid.txt next to the exe.
 */
export async function steamUriForExe(exePath: string, title: string): Promise<string | null> {
  const install = steamInstallOf(exePath)
  if (!install) return null
  const appIds: { appId: string; name: string }[] = []
  try {
    const files = (await fs.readdir(install.steamapps)).filter((file) => /^appmanifest_\d+\.acf$/i.test(file))
    for (const file of files) {
      try {
        const manifest = parseAppManifest(await fs.readFile(path.join(install.steamapps, file), 'utf8'))
        if (manifest && manifest.installDir.toLowerCase() === install.installDir.toLowerCase()) appIds.push(manifest)
      } catch {
        continue
      }
    }
  } catch {
    // No readable steamapps folder: try steam_appid.txt below.
  }
  if (appIds.length > 0) {
    // Several apps can share one folder (Call of Duty HQ holds Warzone and the paid games): prefer the one named like the game.
    const wanted = normalizeTitle(title)
    const score = (name: string): number => {
      const normalized = normalizeTitle(name)
      if (!wanted || !normalized) return 0
      if (normalized === wanted) return 3
      if (normalized.includes(wanted)) return 2
      return wanted.includes(normalized) ? 1 : 0
    }
    const chosen = [...appIds].sort(
      (a, b) => score(b.name) - score(a.name) || normalizeTitle(b.name).length - normalizeTitle(a.name).length || Number(a.appId) - Number(b.appId)
    )[0]!
    return `steam://rungameid/${chosen.appId}`
  }
  try {
    const text = (await fs.readFile(path.join(path.dirname(exePath), 'steam_appid.txt'), 'utf8')).trim()
    if (/^\d+$/.test(text)) return `steam://rungameid/${text}`
  } catch {
    // No app id file.
  }
  return null
}

/** Starts a program with the given arguments, without a shell. */
export async function launchExecutable(exePath: string, args: string[], workingDir: string): Promise<void> {
  await spawnDetached(exePath, args, workingDir, false)
}

export type LaunchKind = 'exe' | 'script' | 'other'

/** Batch files run through cmd.exe; executables start directly; anything else opens through the shell. */
export function launchKind(filePath: string): LaunchKind {
  const extension = path.extname(filePath).toLowerCase()
  if (extension === '.exe' || extension === '.com') return 'exe'
  if (extension === '.bat' || extension === '.cmd') return 'script'
  return 'other'
}

/** The command line cmd.exe runs for a batch file: the quoted script path, then its arguments. */
export function batchCommand(scriptPath: string, args: string): string {
  const trimmed = args.trim()
  return trimmed.length > 0 ? `"${scriptPath}" ${trimmed}` : `"${scriptPath}"`
}

function spawnDetached(command: string, args: string[], workingDir: string, verbatim: boolean): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: workingDir || undefined,
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      windowsVerbatimArguments: verbatim
    })
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
    child.once('error', reject)
  })
}

export async function openGameFolder(game: Game): Promise<void> {
  const error = await shell.openPath(game.installPath)
  if (error) throw new Error(error)
}
