import { useEffect, useMemo, useState } from 'react'
import type { SteamApp, SteamAppState, SteamQueueItem, SteamStatus } from '@shared/types'
import { steamAppIdOf } from '@shared/steamGame'
import { formatBytes, formatDateTime, formatDuration, formatRelative, formatSpeed } from '../format'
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

function AppTile({ app, onPc }: { app: SteamApp; onPc: boolean }) {
  const { busy, run } = useAction()
  const queued = app.queue
  const inQueue = queued !== null
  const canDownload = !inQueue && (app.state === 'needs_download' || app.state === 'unknown')
  const canUpdate = !inQueue && (app.state === 'up_to_date' || app.state === 'downloaded')

  return (
    <div className="group flex flex-col">
      <div className="relative aspect-[2/3] overflow-hidden rounded-md bg-surface ring-accent-bright transition-[box-shadow,transform] duration-150 group-hover:scale-[1.02] group-hover:ring-2">
        <Art src={app.art?.cover} fallback={app.art?.header} className="absolute inset-0 h-full w-full" />
        <span className={`absolute left-2 top-2 rounded-sm px-1.5 py-0.5 text-[11px] font-semibold ${inQueue ? 'bg-accent-bright text-black' : STATE_COLORS[app.state]}`}>
          {queued?.where === 'current' ? 'Downloading' : inQueue ? 'In queue' : STATE_LABELS[app.state]}
        </span>
        {onPc && <span className="absolute right-2 top-2 rounded-sm bg-black/70 px-1.5 py-0.5 text-[11px] text-white">On this PC</span>}
        <div className="absolute inset-x-0 bottom-0 flex flex-col gap-1.5 bg-gradient-to-t from-black/90 via-black/60 to-transparent p-2 pt-10 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          {canDownload && (
            <button type="button" disabled={busy !== null} onClick={() => void run('download', () => window.api.steam.enqueue('games', app.app_id))} className="rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:bg-accent-bright hover:text-black">
              Download to server
            </button>
          )}
          {canUpdate && (
            <button type="button" disabled={busy !== null} onClick={() => void run('update', () => window.api.steam.enqueue('updates', app.app_id, true))} className="rounded-md bg-raised px-3 py-1.5 text-xs hover:bg-line">
              Check for an update
            </button>
          )}
          {inQueue && queued.where !== 'current' && (
            <button type="button" disabled={busy !== null} onClick={() => void run('remove', () => window.api.steam.remove(queued.id))} className="rounded-md bg-raised px-3 py-1.5 text-xs hover:bg-line">
              Take out of the queue
            </button>
          )}
        </div>
      </div>
      <span className="mt-2 line-clamp-2 text-sm leading-snug">{app.name}</span>
      <span className="text-xs text-muted">
        {app.bytes ? formatBytes(app.bytes) : ''}
        {app.last_downloaded_at ? `${app.bytes ? ', ' : ''}updated ${formatRelative(app.last_downloaded_at).toLowerCase()}` : ''}
      </span>
    </div>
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
        <div className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-x-3 sm:grid-cols-[repeat(auto-fill,minmax(150px,1fr))] sm:gap-x-5 gap-y-6">
          {apps.map((app) => (
            <AppTile key={app.app_id} app={app} onPc={onPc.has(app.app_id)} />
          ))}
        </div>
      )}
      {adding && <AddGames onClose={() => setAdding(false)} />}
    </section>
  )
}

function History({ status }: { status: SteamStatus }) {
  if (status.history.length === 0) return null
  const results: Record<string, string> = { done: 'Downloaded', up_to_date: 'Already up to date', updated: 'Updated', cancelled: 'Stopped', failed: 'Failed' }
  return (
    <section className="flex flex-col gap-3 rounded-lg bg-surface px-5 py-4">
      <h3 className="font-semibold">Recently</h3>
      <ul className="flex flex-col divide-y divide-line">
        {status.history.slice(0, 8).map((item) => (
          <li key={item.id} className="flex items-center justify-between gap-4 py-2 text-sm">
            <span className="min-w-0 truncate">{item.name}</span>
            <span className="shrink-0 text-xs text-muted">
              {results[item.result] ?? item.result}
              {item.bytes ? `, ${formatBytes(item.bytes)}` : ''}, {formatRelative(item.finished_at)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The Steam cache: what the server downloads, its queues, automatic updates and the account's games. */
export function SteamView() {
  const { account, steamStatus, steamError, loadSteam, openSettings } = useLauncher()
  const signedIn = account?.user != null
  const downloading = steamStatus?.current != null

  useEffect(() => {
    if (!signedIn) return
    void loadSteam()
    const libraryTimer = setInterval(() => void loadSteam('library'), 60_000)
    return () => clearInterval(libraryTimer)
  }, [signedIn, loadSteam])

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
      {steamStatus && <History status={steamStatus} />}
    </div>
  )
}
