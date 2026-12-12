import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ shell: {} }))
vi.mock('../src/main/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const { batchCommand, launchKind, splitArgs } = await import('../src/main/services/launcher')

describe('launchKind', () => {
  it('tells executables, scripts and other files apart', () => {
    expect(launchKind('D:\\Games\\Foo\\foo.EXE')).toBe('exe')
    expect(launchKind('D:\\Games\\Foo\\Start Game.bat')).toBe('script')
    expect(launchKind('D:\\Games\\Foo\\run.cmd')).toBe('script')
    expect(launchKind('C:\\Users\\me\\Desktop\\Foo.lnk')).toBe('other')
  })
})

describe('batchCommand', () => {
  it('quotes the script path and keeps the arguments', () => {
    expect(batchCommand('D:\\My Games\\Foo\\start.bat', '')).toBe('"D:\\My Games\\Foo\\start.bat"')
    expect(batchCommand('D:\\My Games\\Foo\\start.bat', ' -windowed ')).toBe('"D:\\My Games\\Foo\\start.bat" -windowed')
  })
})

describe('splitArgs', () => {
  it('keeps quoted arguments together', () => {
    expect(splitArgs('-a "two words" -b')).toEqual(['-a', 'two words', '-b'])
  })
})

describe('steamUriForExe', async () => {
  const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises')
  const os = await import('node:os')
  const path = await import('node:path')
  const { steamInstallOf, steamUriForExe } = await import('../src/main/services/launcher')

  const manifest = (appId: string, name: string, installDir: string): string =>
    `"AppState"\n{\n\t"appid"\t\t"${appId}"\n\t"name"\t\t"${name}"\n\t"StateFlags"\t\t"4"\n\t"installdir"\t\t"${installDir}"\n}\n`

  async function library(): Promise<string> {
    const root = await mkdtemp(path.join(os.tmpdir(), 'orus-steam-'))
    await mkdir(path.join(root, 'SteamLibrary', 'steamapps', 'common', 'Call of Duty HQ', 'sp23'), { recursive: true })
    return path.join(root, 'SteamLibrary', 'steamapps')
  }

  it('finds the Steam library folder above an exe', () => {
    const steamapps = path.join('/x', 'SteamLibrary', 'steamapps')
    expect(steamInstallOf(path.join(steamapps, 'common', 'Game', 'bin', 'game.exe'))).toEqual({ steamapps, installDir: 'Game' })
    expect(steamInstallOf(path.join('/x', 'Games', 'Game', 'game.exe'))).toBeNull()
  })

  it('picks the app named like the game when several share the folder', async () => {
    const steamapps = await library()
    await writeFile(path.join(steamapps, 'appmanifest_1938090.acf'), manifest('1938090', 'Call of Duty®', 'Call of Duty HQ'))
    await writeFile(path.join(steamapps, 'appmanifest_1962663.acf'), manifest('1962663', 'Call of Duty®: Warzone™', 'Call of Duty HQ'))
    await writeFile(path.join(steamapps, 'appmanifest_620.acf'), manifest('620', 'Portal 2', 'Portal 2'))
    const exe = path.join(steamapps, 'common', 'Call of Duty HQ', 'cod.exe')
    expect(await steamUriForExe(exe, 'Call of Duty: Warzone')).toBe('steam://rungameid/1962663')
    expect(await steamUriForExe(exe, 'Call of Duty')).toBe('steam://rungameid/1938090')
  })

  it('falls back to steam_appid.txt, and leaves games outside Steam alone', async () => {
    const steamapps = await library()
    const folder = path.join(steamapps, 'common', 'Call of Duty HQ')
    await writeFile(path.join(folder, 'steam_appid.txt'), '1962663\n')
    expect(await steamUriForExe(path.join(folder, 'cod.exe'), 'Warzone')).toBe('steam://rungameid/1962663')
    expect(await steamUriForExe(path.join(os.tmpdir(), 'Games', 'Foo', 'foo.exe'), 'Foo')).toBeNull()
  })
})
