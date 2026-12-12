# Game Launcher

A local game library for Windows. It finds the games installed on your PC, shows them with box art, banners and details, starts them with one click and counts the hours you play.

## Features (phase 1)

- **Automatic discovery.** Checks common game folders on every drive (`Games`, `Juegos`, `GOG Games`, `XboxGames`...), `Program Files` with stricter rules, the Windows uninstall registry, desktop and Start menu shortcuts, and Steam and Epic libraries.
- **Backup and profile.** Export everything (games, hours, covers, details, profile) to one .orus file and import it on another PC. A local profile with your name, photo and play stats needs no account.
- **Welcome screens.** The first start asks for your name and an optional photo, then whether to scan the whole PC or only the folders you choose, and shows the first scan and cover download. Without internet it tells you to scan again later for covers.
- **Full screen.** Orus opens full screen; F11 or the buttons in the top bar leave it.
- **Controller navigation (1.3).** Use a standard Xbox/XInput controller, or a PlayStation controller recognized with the standard layout, across Cinema, Orus and Mosaic. Navigate the library, launch games, change settings and use an on-screen keyboard for text fields.
- **Start over.** Deleting the profile saves a full, verified backup to Documents\\Orus backups first, then clears everything and shows the welcome screens, where the backup can be restored.
- **Skins.** Cinema (the default: full-screen art and a shelf of covers, keyboard friendly), Orus (the original) and Mosaic (light, tiled Home).
- **Statistics and My hardware.** Your profile opens your stats (time per day for the last week, most played games) and a 3D model of a gaming PC with your real parts: turn it, click a part to zoom in and read its specs.
- **System requirements.** Each game shows its minimum and recommended specs in a card that turns green, yellow or red depending on how your PC compares.
- **Steam games start through Steam.** A game whose exe sits in a Steam library (`steamapps\common`) is started with `steam://rungameid/<appid>`, even when you picked the exe by hand: games like Call of Duty do nothing when their exe starts on its own.
- **Minecraft.** Found in %APPDATA%\\.minecraft and started through SKlauncher (or the official launcher). Play time counts while the game runs, not while the launcher is open.
- **Nintendo Switch games.** Turn it on under Emulated games: .nsp and .xci files show up in the library and start in your emulator (yuzu forks, Ryujinx). Covers and details come from RAWG and SteamGridDB once you add your free keys under *Settings, Covers and game details*.
- **Your own folders.** Add any folder under *Locations*; turn any location on or off, or exclude a folder. Removing a game from the library excludes its folder so it never comes back.
- **Engine-aware detection.** Recognizes Unity, Unreal, GameMaker, Godot, RPG Maker and Ren'Py layouts, and tells a game folder apart from a folder that holds several games.
- **Main executable picking.** Ignores uninstallers, redistributables, crash handlers and anti-cheat helpers. Shortcuts and registry icons anchor the choice; close calls are flagged so you can pick.
- **Clean titles.** Strips repack tags, versions, build numbers and DLC suffixes from folder names.
- **Pending installers.** Repack installers that are not installed yet are listed separately.
- **Safe rescans.** Scans run in a separate process and can be cancelled. Folder sizes are cached. Games that moved are relinked, games that disappeared are marked as not found, games on a disconnected drive are marked unavailable. Nothing you edited by hand is overwritten.

## Covers, details and play time (0.2)

- **Covers and details** come from the public Steam store (no key needed): vertical box art, hero banner, logo, description, genres, developer, release date, player review score and Metacritic. Images are cached in `%APPDATA%/Orus/media`.
- **RAWG** (descriptions, dates, ratings) and **SteamGridDB** (vertical covers, banners, logos) cover games that are not on Steam. Each user adds their own free keys under *Settings, Covers and game details*; Orus ships with no keys.
- **Official names**: when a game is matched, the catalog name replaces the folder name (unless you renamed it). Wrong match? *Manage → Search again*.
- **Tools**: launchers, emulators and utilities (MSI Afterburner, RivaTuner, Steam, yuzu...) go to their own section. Move anything between Tools and the library from *Manage*.
- **Updates and duplicates**: update packages (`Game update 1.2 - 1.3`) and self-extracting installers are listed under *Not installed*, not as games. Copies of the same game side by side are merged.
- **Play time**: after you press Play, the launcher watches the process list (`tasklist`) and records the session.

## Getting started

Requirements: Windows 10/11, Node.js 22+.

```bash
npm install        # also rebuilds better-sqlite3 for Electron
npm run dev        # start in development mode
npm test           # run the scanner test suite
npm run dist       # build a Windows installer into dist/
```

The first launch scans your PC automatically. Data lives in `%APPDATA%/Orus` (`library.db`, `icons/`, `logs/`).

## Using a controller

Connect the controller by USB or Bluetooth, bring Orus to the foreground and press a button to let the browser detect it. Release it, then navigate. No setting needs to be enabled.

| Control | Action |
| --- | --- |
| D-pad / left stick | Move focus between controls; scroll covers and grids into view |
| A / Cross (×) | Activate the focused control; on a game cover, open its details, then choose Play |
| B / Circle (○) | Close the top window, cancel a confirmation, go back from a settings module, or return Home |
| LB / RB (L1 / R1) | Previous / next main section (when no window is open) |
| Right stick up / down | Scroll the current page or window |
| Left / right on a dropdown | Previous / next option; A advances one option; up / down leaves the field |
| A on a text field | Open the on-screen keyboard; Done applies the text, B cancels |

The green/purple outline shows the current focus. Mouse and keyboard remain available; using either switches the focus display back to normal. Holding a direction repeats navigation; holding A or B activates only once. Input is suspended while Orus is in the background, including while playing a game. The controller reconnects automatically; release held controls before continuing.

Controllers must be exposed by Chromium's [Gamepad API with the standard mapping](https://developer.mozilla.org/en-US/docs/Web/API/Gamepad_API/Using_the_Gamepad_API). For a generic controller with an unknown layout, Orus shows a message instead of guessing which button confirms an action: use its Xbox/XInput mode or a compatible system mapping. Windows file/folder pickers and other system dialogs still use their own input support; the in-app keyboard covers Orus text fields. The 3D hardware model's rotation/zoom gestures still use the mouse; its part buttons and specifications are navigable with the controller.

## Publishing a release

The launcher lives in the `dnielpy/Orus` monorepo, in `apps/launcher`. The version is set in `package.json` and `package-lock.json` (`2.1.2`). Installers are built by GitHub Actions on Windows, not on a Mac.

1. Bump the version in both files, commit and push to `main`. The [Launcher workflow](https://github.com/dnielpy/Orus/actions) builds the installer and keeps it as the `orus-windows` artifact. Test that installer on Windows over the previous version.
2. Tag the tested commit with the same version and push the tag:

```bash
git tag -a v2.0.0 -m "Orus 2.0.0"
git push origin v2.0.0
```

The tag **must match** `apps/launcher/package.json`. The workflow then publishes a [GitHub Release](https://github.com/dnielpy/Orus/releases) with `Orus-Setup-2.0.0.exe`. Installed launchers check `dnielpy/Orus` releases shortly after startup and every six hours (**Settings → Updates**). Keep `appId: com.dnielpy.gamelauncher` unchanged so the installer upgrades the same application.

## Account, sync and the Steam cache

Settings → Account signs the PC in to an Orus server (`http://192.168.20.188:3030` by default). The launcher then sends its library, play sessions, profile and images to the server every five minutes and after each game; offline it keeps everything in SQLite and retries. The Steam tab talks to the server's Steam cache through that account (the token never reaches the renderer), and can add `<cache IP> lancache.steamcontent.com` to the Windows hosts file through a UAC prompt.

## Project layout

```
src/
  main/
    scanner/          scan engine (pure Node, fully tested)
      sources/        registry, Steam, Epic, default locations
      worker/         utility process entry point
    db/               SQLite schema, migrations, repository
    services/         scan orchestration, shortcuts, icons, launching
    ipc.ts            validated IPC handlers
  preload/            context bridge (window.api)
  renderer/           React UI
  shared/             types and IPC contract shared by both sides
tests/                Vitest suites with on-disk fixtures
```

## How the scanner decides

1. Every candidate folder is walked once (bounded depth and size) and turned into a `FolderInspection`.
2. `classifyFolder` scores it: engine markers, `steam_api` DLLs, redistributable folders, middleware DLLs, game archives, Inno Setup uninstallers and, for borderline folders, size on disk. Games folders need 30 points; `Program Files` needs 60.
3. `analyzeLayout` checks whether the folder is a single game, a collection or a doubled folder.
4. `pickExecutable` ranks executables by name similarity, depth, size, engine rules, shortcuts and registry icons.
5. Results from every source are merged by install path, and `reconcile` compares them with the stored library.

## Roadmap

- [x] Phase 0: project setup, database, IPC
- [x] Phase 1: scanner, library UI, basic launching
- [x] Phase 2: playtime tracking
- [x] Phase 3: Steam and RAWG metadata, match review
- [ ] Phase 4: full Xbox-style interface
- [ ] Phase 5: statistics
- [x] Phase 6: SteamGridDB art, gamepad navigation, installer
