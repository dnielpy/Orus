import { type ReactNode, useEffect, useMemo, useState } from 'react'
import type { SteamApp, SteamAppState, SteamArt, SteamPcDownload, SteamQueueItem, SteamStatus } from '@shared/types'
import { steamAppIdOf } from '@shared/steamGame'
import { formatBytes, formatDateTime, formatDuration, formatSpeed } from '../format'
import { isWeb } from '../platform'
import { errorMessage, useLauncher } from '../store'

const STATE_LABELS: Record<SteamAppState, string> = {
  up_to_date: 'Up to date',
  downloaded: 'On the server',
  needs_download: 'Not on the server',
  unavailable: 'Unavailable',
  unknown: 'Not checked yet'
}

const STATE_COLORS: Record<SteamAppState, string> = {
  up_to_date: 'bg-[#35c46a] text-black',
  downloaded: 'bg-[#35c46a]/80 text-black',
  needs_download: 'bg-raised text-ink',
  unavailable: 'bg-danger/80 text-white',
  unknown: 'bg-raised text-muted'
}

type Filter = 'all' | 'queued' | 'pc'

function useAction() {
  const { setError, loadSteam } = useLauncher()
  const [busy, setBusy] = useState<string | null>(null)
  async function run(key: string, task: () => Promise<unknown>) {
    setBusy(key)
    try {
      await task()
      await loadSteam()
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setBusy(null)
    }
  }
  return { busy, run }
}

function Art({ src, fallback, className }: { src: string | undefined; fallback?: string; className: string }) {
  const [failed, setFailed] = useState(0)
  const url = failed === 0 ? src : failed === 1 ? fallback : undefined
  if (!url) return <div className={`${className} bg-gradient-to-br from-[#1b2838] to-[#2a475e]`} />
  return <img src={url} alt="" draggable={false} onError={() => setFailed((value) => value + 1)} className={`${className} object-cover`} />
}

function ProgressBar({ percent }: { percent: number | null }) {
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-raised">
      <div
        className={`h-full rounded-full bg-accent-bright shadow-[0_0_12px_var(--color-accent-bright)] transition-[width] duration-700 ${percent === null ? 'w-1/3 animate-pulse' : ''}`}
        style={percent === null ? undefined : { width: `${Math.max(1, percent)}%` }}
      />
    </div>
  )
}

const KIND_LABELS: Record<string, string> = { update: 'Update', game: 'Download' }

function itemStatus(item: SteamQueueItem): { text: string; tone: string } {
  if (item.paused || item.status === 'paused') return { text: 'Paused', tone: 'bg-warn/20 text-warn' }
  if (item.status === 'paused_for_update') return { text: 'Paused for an update', tone: 'bg-warn/20 text-warn' }
  if (item.status === 'retrying') return { text: item.retry_at ? `Retrying ${formatDateTime(item.retry_at)}` : 'Retrying', tone: 'bg-danger/20 text-danger' }
  return { text: 'Waiting', tone: 'bg-raised text-muted' }
}

function RowButton({ label, onClick, disabled, danger = false, primary = false }: { label: string; onClick: () => void; disabled: boolean; danger?: boolean; primary?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`rounded-md px-3 py-1.5 text-xs font-semibold disabled:opacity-50 ${primary ? 'bg-accent text-white enabled:hover:bg-accent-bright enabled:hover:text-black' : danger ? 'bg-raised text-muted enabled:hover:text-danger' : 'bg-raised text-ink enabled:hover:bg-line'}`}
    >
      {label}
    </button>
  )
}

/** The job running, with its progress, speed and time left. */
function CurrentRow({ status, size }: { status: SteamStatus; size: number | null }) {
  const { busy, run } = useAction()
  const current = status.current!
  const progress = current.progress
  const live = progress?.current
  const percent = live?.percent ?? null
  const stopping = Boolean((current as { stopping?: string | null }).stopping)

  return (
    <li className="relative overflow-hidden rounded-lg bg-canvas">
      <Art src={current.art?.hero} fallback={current.art?.header} className="absolute inset-0 h-full w-full opacity-20" />
      <div className="absolute inset-0 bg-gradient-to-r from-canvas via-canvas/85 to-canvas/40" />
      <div className="relative flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:gap-5 sm:p-5">
        <Art src={current.art?.cover} fallback={current.art?.header} className="hidden h-28 w-[75px] shrink-0 rounded-md shadow-lg sm:block" />
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wider text-accent-bright">{stopping ? 'Pausing…' : progress?.phase === 'retrying' ? `Retrying the chunks that failed · ${live?.retry?.percent ?? 0}%` : current.kind === 'update' ? 'Updating now' : 'Downloading now'}</p>
              <h3 className="truncate font-display text-xl font-semibold sm:text-2xl">{live?.name ?? current.name}</h3>
            </div>
            <span className="shrink-0 font-display text-2xl font-semibold tabular-nums sm:text-3xl">{percent !== null ? `${Math.floor(percent)}%` : ''}</span>
          </div>
          <ProgressBar percent={percent} />
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted">
            {live ? (
              <span>
                {formatBytes(live.downloaded_bytes)} of {live.total_bytes ? formatBytes(live.total_bytes) : size ? formatBytes(size) : '…'}
              </span>
            ) : (
              <span>Getting ready…</span>
            )}
            {progress?.speed && <span>{formatSpeed(progress.speed.now_bytes_per_second || progress.speed.average_bytes_per_second)}</span>}
            {progress?.speed?.eta_seconds != null && <span>{formatDuration(progress.speed.eta_seconds)} left</span>}
          </div>
        </div>
        <div className="flex shrink-0 gap-2 sm:flex-col">
          <RowButton label={busy === 'pause' ? 'Pausing' : 'Pause'} disabled={busy !== null || stopping} onClick={() => void run('pause', () => window.api.steam.pause(current.id))} />
          <RowButton label="Remove" danger disabled={busy !== null || stopping} onClick={() => void run('remove', () => window.api.steam.remove(current.id))} />
        </div>
      </div>
    </li>
  )
}

function QueueRow({ item, canMoveUp, size }: { item: SteamQueueItem; canMoveUp: boolean; size: number | null }) {
  const { busy, run } = useAction()
  const paused = item.paused || item.status === 'paused'
  const state = itemStatus(item)
  return (
    <li className="flex flex-wrap items-center gap-3 rounded-lg bg-canvas p-2.5 sm:flex-nowrap">
      <Art src={item.art?.header} className="h-10 w-[86px] shrink-0 rounded-sm" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">{item.name}</span>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
          <span>{KIND_LABELS[item.kind] ?? item.kind}</span>
          {size ? <span>· {formatBytes(size)}</span> : null}
          <span className={`rounded-sm px-1.5 py-0.5 font-semibold ${state.tone}`}>{state.text}</span>
        </span>
      </span>
      <span className="flex w-full justify-end gap-2 sm:w-auto">
        {paused ? (
          <RowButton label="Resume" primary disabled={busy !== null} onClick={() => void run('resume', () => window.api.steam.resume(item.id))} />
        ) : (
          <RowButton label="Pause" disabled={busy !== null} onClick={() => void run('pause', () => window.api.steam.pause(item.id))} />
        )}
        {canMoveUp && !paused && <RowButton label="Next" disabled={busy !== null} onClick={() => void run('front', () => window.api.steam.front(item.id))} />}
        <RowButton label="Remove" danger disabled={busy !== null} onClick={() => void run('remove', () => window.api.steam.remove(item.id))} />
      </span>
    </li>
  )
}

/**
 * The one queue: what downloads now, then everything waiting in the order it will run. Updates always go
 * first and pause a game download; one job at a time. Paused or stopped jobs stay until resumed or removed.
 */
function Queue({ status }: { status: SteamStatus }) {
  const { steamLibrary } = useLauncher()
  const items = status.queue ?? [...status.updates, ...status.games]
  const sizes = useMemo(() => new Map((steamLibrary?.apps ?? []).map((app) => [app.app_id, app.bytes])), [steamLibrary])
  const current = status.current && status.current.kind !== 'scan' ? status.current : null
  const count = items.length + (current ? 1 : 0)
  const waiting = status.worker === 'waiting_for_internet'
  const blocked = status.worker === 'blocked'
  const allPaused = !current && items.length > 0 && items.every((item) => item.paused || item.status === 'paused')

  const line = blocked
    ? typeof status.blocked === 'object' && status.blocked?.message
      ? status.blocked.message
      : 'The Steam login on the server stopped working. Link Steam again.'
    : waiting
      ? 'Waiting for the internet to come back'
      : status.current?.kind === 'scan'
        ? 'Checking the library for updates…'
        : allPaused
          ? 'Everything in the queue is paused'
          : !current && items.length === 0
            ? status.settings.auto_update && status.next_check_at
              ? `Nothing to download. Next update check ${formatDateTime(status.next_check_at)}`
              : 'Nothing to download'
            : 'One at a time. Updates go first and pause a download.'

  return (
    <section className="flex flex-col gap-4 rounded-lg bg-surface p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-xl font-semibold">
          Queue {count > 0 && <span className="ml-1 text-base font-normal text-muted">{count}</span>}
        </h2>
        <p className={`text-sm ${waiting || blocked ? 'text-warn' : 'text-muted'}`}>{line}</p>
      </div>
      {count > 0 && (
        <ol className="flex flex-col gap-2">
          {current && <CurrentRow status={status} size={sizes.get(current.app_id) ?? null} />}
          {items.map((item, index) => (
            <QueueRow key={item.id} item={item} canMoveUp={index > 0} size={sizes.get(item.app_id) ?? null} />
          ))}
        </ol>
      )}
    </section>
  )
}

/** One line of a list: the game's picture and name on the left, what it says on the right. */
function GameRow({ art, name, children, actions }: { art: SteamArt | null | undefined; name: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <li className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:gap-5">
      <div className="flex min-w-0 shrink-0 items-center gap-3 sm:w-[300px]">
        <Art src={art?.header} fallback={art?.cover} className="h-[54px] w-[116px] shrink-0 rounded-md" />
        <span className="min-w-0 truncate font-semibold">{name}</span>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1 text-sm">{children}</div>
      {actions && <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>}
    </li>
  )
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <span className="flex gap-2">
      <span className="w-24 shrink-0 text-muted">{label}</span>
      <span className="min-w-0 truncate tabular-nums">{value}</span>
    </span>
  )
}

function AppRow({ app, onPc }: { app: SteamApp; onPc: boolean }) {
  const { confirm } = useLauncher()
  const { busy, run } = useAction()
  const queued = app.queue
  const inQueue = queued !== null
  const downloading = queued?.where === 'current'
  const canUpdate = !inQueue && (app.state === 'up_to_date' || app.state === 'downloaded')
  const paused = queued?.status === 'paused'
  const badge = app.deleting ? 'Deleting…' : downloading ? 'Downloading' : paused ? 'Paused' : inQueue ? 'In queue' : STATE_LABELS[app.state]
  const tone = app.deleting ? 'bg-danger/20 text-danger' : paused ? 'bg-warn/20 text-warn' : inQueue ? 'bg-accent-bright text-black' : STATE_COLORS[app.state]

  async function remove() {
    const ok = await confirm({
      title: `Delete ${app.name} from the server?`,
      message: `Its files${app.bytes ? ` (${formatBytes(app.bytes)})` : ''} are deleted from the Lancache disk${inQueue ? ' and it leaves the queue' : ''}. The server stops updating it, and a PC that installs it afterwards downloads it from the internet.\n\nYou can add it again with Add a game.`,
      confirmLabel: 'Delete from the server',
      danger: true
    })
    if (ok) await run('delete', () => window.api.steam.deleteGame(app.app_id))
  }

  return (
    <GameRow
      art={app.art}
      name={app.name}
      actions={
        <>
          {canUpdate && !app.deleting && <RowButton label="Check for an update" disabled={busy !== null} onClick={() => void run('update', () => window.api.steam.enqueue('updates', app.app_id, true))} />}
          {inQueue && !downloading && <RowButton label="Take out of the queue" disabled={busy !== null} onClick={() => void run('remove', () => window.api.steam.remove(queued.id))} />}
          <RowButton label={app.deleting || busy === 'delete' ? 'Deleting' : 'Delete'} danger disabled={busy !== null || Boolean(app.deleting) || downloading || !app.app_id} onClick={() => void remove()} />
        </>
      }
    >
      <span className="flex flex-wrap items-center gap-2">
        <span className={`rounded-sm px-1.5 py-0.5 text-[11px] font-semibold ${tone}`}>{badge}</span>
        {onPc && <span className="rounded-sm bg-raised px-1.5 py-0.5 text-[11px]">On this PC</span>}
      </span>
      <Detail label="Size" value={app.bytes ? formatBytes(app.bytes) : 'Not known yet'} />
      {app.delete_error && <span className="text-xs text-danger">Could not delete it: {app.delete_error}</span>}
    </GameRow>
  )
}

/** Games of the account the person added to the server: on it, queued or downloading. */
function isAdded(app: SteamApp): boolean {
  return app.queue !== null || app.state === 'up_to_date' || app.state === 'downloaded'
}

/** The rest of the Steam account, to pick a game to keep on the server. */
function AddGames({ onClose }: { onClose: () => void }) {
  const { steamLibrary } = useLauncher()
  const { busy, run } = useAction()
  const [query, setQuery] = useState('')
  const text = query.trim().toLowerCase()
  const candidates = (steamLibrary?.apps ?? [])
    .filter((app) => !isAdded(app) && app.state !== 'unavailable')
    .filter((app) => !text || app.name.toLowerCase().includes(text))
    .sort((a, b) => a.name.localeCompare(b.name))

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div data-gamepad-scope="45" className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-3 backdrop-blur-sm sm:p-6" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Add a game" onClick={(event) => event.stopPropagation()} className="relative flex max-h-[85vh] w-full max-w-[640px] flex-col gap-4 rounded-xl bg-surface px-5 py-6 sm:px-7 sm:py-7 shadow-[0_30px_120px_rgba(0,0,0,0.6)]">
        <button type="button" onClick={onClose} data-gamepad-back aria-label="Close" className="absolute right-4 top-4 flex h-9 w-9 items-center justify-center rounded-full bg-black/40 text-lg hover:bg-black/70">
          ✕
        </button>
        <div>
          <h2 className="font-display text-2xl font-semibold">Add a game</h2>
          <p className="mt-1 text-sm text-muted">Games of the Steam account that are not on the server. The server downloads the one you add and keeps it up to date.</p>
        </div>
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search" autoFocus className="rounded-md border border-line bg-canvas px-3 py-2 text-sm outline-none placeholder:text-muted/60 focus:border-accent-bright" />
        <ul className="flex min-h-0 flex-col gap-2 overflow-y-auto">
          {candidates.length === 0 && <li className="text-sm text-muted">{text ? 'No games match.' : 'Every game of the account is already on the server.'}</li>}
          {candidates.map((app) => (
            <li key={app.app_id} className="flex items-center gap-3 rounded-md bg-canvas px-2 py-2">
              <Art src={app.art?.header} className="h-10 w-[86px] shrink-0 rounded-sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{app.name}</span>
                {app.bytes ? <span className="block text-xs text-muted">{formatBytes(app.bytes)}</span> : null}
              </span>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void run(`add-${app.app_id}`, () => window.api.steam.enqueue('games', app.app_id))}
                className="shrink-0 rounded-md bg-accent px-4 py-1.5 text-sm font-semibold text-white enabled:hover:bg-accent-bright enabled:hover:text-black disabled:opacity-50"
              >
                {busy === `add-${app.app_id}` ? 'Adding' : 'Add'}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function Library() {
  const { steamLibrary, games, loadSteam } = useLauncher()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [adding, setAdding] = useState(false)
  const onPc = useMemo(() => new Set(isWeb() ? [] : games.map((game) => steamAppIdOf(game)).filter((id): id is number => id !== null)), [games])
  const added = useMemo(() => (steamLibrary?.apps ?? []).filter(isAdded), [steamLibrary])

  const apps = useMemo(() => {
    const text = query.trim().toLowerCase()
    return added
      .filter((app) => !text || app.name.toLowerCase().includes(text))
      .filter((app) => {
        if (filter === 'queued') return app.queue !== null
        if (filter === 'pc') return onPc.has(app.app_id)
        return true
      })
      .sort((a, b) => Number(b.queue !== null) - Number(a.queue !== null) || a.name.localeCompare(b.name))
  }, [added, query, filter, onPc])

  const filters: { id: Filter; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'queued', label: 'In queue' },
    ...(isWeb() ? [] : [{ id: 'pc' as const, label: 'On this PC' }])
  ]

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-display text-xl font-semibold">Games on the server</h2>
        <span className="text-sm text-muted">{steamLibrary ? `${added.length} ${added.length === 1 ? 'game' : 'games'}` : ''}</span>
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search" className="w-full rounded-md sm:ml-auto sm:w-56 border border-line bg-canvas px-3 py-2 text-sm outline-none placeholder:text-muted/60 focus:border-accent-bright" />
        <button type="button" onClick={() => void loadSteam('library')} className="rounded-md bg-raised px-3 py-2 text-sm hover:bg-line" title="Reload the list">
          Refresh
        </button>
        <button type="button" disabled={!steamLibrary} onClick={() => setAdding(true)} className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white enabled:hover:bg-accent-bright enabled:hover:text-black disabled:opacity-50">
          Add a game
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        {filters.map((item) => (
          <button key={item.id} type="button" onClick={() => setFilter(item.id)} className={`rounded-full px-3.5 py-1.5 text-sm ${filter === item.id ? 'bg-ink text-canvas' : 'bg-raised text-muted hover:text-ink'}`}>
            {item.label}
          </button>
        ))}
      </div>
      {!steamLibrary ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : added.length === 0 ? (
        <p className="rounded-md bg-surface px-5 py-4 text-sm text-muted">{steamLibrary.scanning ? 'The server is reading the Steam library…' : 'No games on the server yet. Use Add a game to pick one from the Steam account.'}</p>
      ) : apps.length === 0 ? (
        <p className="text-sm text-muted">No games match.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-lg bg-surface px-4 sm:px-5">
          {apps.map((app) => (
            <AppRow key={app.app_id} app={app} onPc={onPc.has(app.app_id)} />
          ))}
        </ul>
      )}
      {adding && <AddGames onClose={() => setAdding(false)} />}
    </section>
  )
}

/** The last download or update of each game: when it started and ended, and what it brought from the internet. */
function LatestUpdates({ status }: { status: SteamStatus }) {
  const updates = status.latest_updates ?? []
  return (
    <section className="flex flex-col gap-2 rounded-lg bg-surface px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-xl font-semibold">Latest updates</h2>
        <p className="text-sm text-muted">The last time the server downloaded each game</p>
      </div>
      {updates.length === 0 ? (
        <p className="py-2 text-sm text-muted">No updates recorded yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {updates.map((item) => (
            <GameRow key={item.app_id} art={item.art} name={item.name}>
              <span className="text-xs font-semibold uppercase tracking-wider text-accent-bright">{item.kind === 'update' ? 'Update' : 'Download'}</span>
              <Detail label="Started" value={formatDateTime(item.started_at)} />
              <Detail label="Finished" value={formatDateTime(item.finished_at)} />
              <Detail label="Size" value={item.downloaded_bytes != null ? formatBytes(item.downloaded_bytes) : 'Not known'} />
            </GameRow>
          ))}
        </ul>
      )}
    </section>
  )
}

/** When a PC got a game from the server's cache: when it started and ended, and how much. */
function CacheUsed() {
  const { account } = useLauncher()
  const [downloads, setDownloads] = useState<SteamPcDownload[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const signedIn = account?.user != null

  useEffect(() => {
    if (!signedIn) return
    let alive = true
    const load = () =>
      window.api.steam
        .pcDownloads()
        .then((body) => alive && (setDownloads(body.downloads), setError(null)))
        .catch((reason) => alive && setError(errorMessage(reason)))
    void load()
    const timer = setInterval(load, 30_000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [signedIn])

  return (
    <section className="flex flex-col gap-2 rounded-lg bg-surface px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-xl font-semibold">Cache used</h2>
        <p className="text-sm text-muted">Each time a PC got a game from the server</p>
      </div>
      {error ? (
        <p className="py-2 text-sm text-danger">{error}</p>
      ) : downloads === null ? (
        <p className="py-2 text-sm text-muted">Loading…</p>
      ) : downloads.length === 0 ? (
        <p className="py-2 text-sm text-muted">No PC has downloaded a game from the server yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {downloads.map((item) => {
            const fromInternet = Math.max(0, item.bytes - item.hit_bytes)
            return (
              <GameRow key={item.id} art={item.art} name={item.name}>
                <span className="flex flex-wrap items-center gap-2 text-xs">
                  {item.active && <span className="rounded-sm bg-accent-bright px-1.5 py-0.5 font-semibold text-black">Downloading now</span>}
                  <span className="text-muted">PC {item.client}</span>
                </span>
                <Detail label="Started" value={formatDateTime(item.started_at)} />
                <Detail label={item.active ? 'Last chunk' : 'Finished'} value={formatDateTime(item.finished_at)} />
                <Detail
                  label="Size"
                  value={`${formatBytes(item.bytes)}${fromInternet > 0 ? ` (${formatBytes(item.hit_bytes)} from the cache, ${formatBytes(fromInternet)} from the internet)` : ', all from the cache'}`}
                />
              </GameRow>
            )
          })}
        </ul>
      )}
    </section>
  )
}

/** The Steam cache: what the server downloads, its queues, automatic updates and the account's games. */
export function SteamView() {
  const { account, steamStatus, steamLibrary, steamError, loadSteam, openSettings } = useLauncher()
  const signedIn = account?.user != null
  const downloading = steamStatus?.current != null

  useEffect(() => {
    if (!signedIn) return
    void loadSteam()
    const libraryTimer = setInterval(() => void loadSteam('library'), 60_000)
    return () => clearInterval(libraryTimer)
  }, [signedIn, loadSteam])

  // While a game is being deleted from the cache, the list follows it closely so it leaves as soon as it is done
  const deleting = steamLibrary?.apps.some((app) => app.deleting) ?? false
  useEffect(() => {
    if (!signedIn || !deleting) return
    const timer = setInterval(() => void loadSteam('library'), 3_000)
    return () => clearInterval(timer)
  }, [signedIn, deleting, loadSteam])

  // The list's badges (Downloading, Paused, In queue) come with the library: reload it as soon as the job running or
  // the queue changes, so a paused or finished job never keeps saying Downloading for up to a minute
  const queueKey = steamStatus
    ? [
        steamStatus.current?.id ?? '',
        ...(steamStatus.queue ?? [...steamStatus.updates, ...steamStatus.games]).map((item) => `${item.id}:${item.status}`)
      ].join(',')
    : null
  useEffect(() => {
    if (!signedIn || queueKey === null) return
    void loadSteam('library')
  }, [signedIn, queueKey, loadSteam])

  useEffect(() => {
    if (!signedIn) return
    const timer = setInterval(() => void loadSteam('status'), downloading ? 2_000 : 8_000)
    return () => clearInterval(timer)
  }, [signedIn, downloading, loadSteam])

  useEffect(() => {
    // The first time, the guide opens by itself.
    if (steamStatus && !steamStatus.logged_in) useLauncher.setState({ steamGuideOpen: true })
  }, [steamStatus?.logged_in])

  const header = (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="font-display text-3xl font-semibold">Steam</h1>
        <p className="mt-1 text-sm text-muted">Your Steam games, kept on the server. PCs install and update them from there.</p>
      </div>
      {signedIn && (
        <button type="button" onClick={() => useLauncher.setState({ steamGuideOpen: true })} className="rounded-md bg-raised px-4 py-2 text-sm hover:bg-line">
          Set-up guide
        </button>
      )}
    </div>
  )

  if (!signedIn) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 pb-10">
        {header}
        <section className="flex flex-col items-start gap-3 rounded-lg bg-surface px-6 py-6">
          <p className="font-semibold">Sign in to your Orus account to use the Steam cache</p>
          <p className="text-sm text-muted">The cache lives on the Orus server, so it needs the account this PC syncs to.</p>
          <button type="button" onClick={() => openSettings('account')} className="rounded-md bg-accent px-5 py-2.5 text-sm font-semibold text-white hover:bg-accent-bright hover:text-black">
            Go to Account
          </button>
        </section>
      </div>
    )
  }

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 pb-10">
      {header}
      {steamError && (
        <section className="flex items-center justify-between gap-4 rounded-lg bg-danger/15 px-5 py-4 text-sm">
          <span>{steamError}</span>
          <button type="button" onClick={() => void loadSteam()} className="rounded-md bg-raised px-3 py-1.5 hover:bg-line">
            Try again
          </button>
        </section>
      )}
      {steamStatus && !steamStatus.logged_in && (
        <section className="flex flex-col items-start justify-between gap-4 rounded-lg bg-surface px-5 py-5 sm:flex-row sm:items-center sm:px-6">
          <div>
            <p className="font-semibold">Link a Steam account</p>
            <p className="text-sm text-muted">The server needs to be signed in to Steam to download and update games.</p>
          </div>
          <button type="button" onClick={() => useLauncher.setState({ steamGuideOpen: true })} className="shrink-0 rounded-md bg-accent px-5 py-2.5 text-sm font-semibold text-white hover:bg-accent-bright hover:text-black">
            Link Steam
          </button>
        </section>
      )}
      {steamStatus && (
        <>
          <Queue status={steamStatus} />
        </>
      )}
      <Library />
      {steamStatus && <LatestUpdates status={steamStatus} />}
      <CacheUsed />
    </div>
  )
}
