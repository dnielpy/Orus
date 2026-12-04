import { isWeb } from '../platform'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Game } from '@shared/types'
import { Cover } from '../components/GameArt'
import { formatPlaytime, formatRelative, heroUrl, logoUrl, releaseYear } from '../format'
import { useLauncher } from '../store'
import { EmptyHome } from './HomeView'
import { playGame, useHomeData, useOverlayOpen } from './homeData'

type Shelf = 'recent' | 'favorites' | 'all'

const SHELVES: { id: Shelf; label: string }[] = [
  { id: 'recent', label: 'Recent' },
  { id: 'favorites', label: 'Favorites' },
  { id: 'all', label: 'All games' }
]

/** The focused game's art fills the screen; each change fades in over the previous one with a slow push-in. */
function Backdrop({ game }: { game: Game }) {
  const [layers, setLayers] = useState<Game[]>([game])
  useEffect(() => {
    setLayers((previous) => [...previous.filter((item) => item.id !== game.id).slice(-1), game])
  }, [game])

  return (
    <div className="absolute inset-0 overflow-hidden bg-canvas">
      {layers.map((layer, index) => {
        const url = heroUrl(layer)
        const top = index === layers.length - 1
        return (
          <div key={layer.id} className={`absolute inset-0 ${top ? 'animate-[backdrop-in_700ms_ease-out_both]' : ''}`}>
            {url ? (
              <img src={url} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover motion-safe:animate-[ken-burns_14s_ease-out_both]" />
            ) : (
              <div className="absolute inset-0" style={{ background: 'radial-gradient(90% 90% at 70% 30%, #262626, #111111 70%)' }} />
            )}
          </div>
        )
      })}
      {/* Darken where text and the shelf sit, keep the art bright in the upper right. */}
      <div className="absolute inset-0 bg-black/25" />
      <div className="absolute inset-0 bg-gradient-to-r from-[#0b0b0b]/95 via-[#0b0b0b]/60 to-transparent" />
      <div className="absolute inset-0 bg-gradient-to-t from-[#0b0b0b] via-[#0b0b0b]/40 to-transparent" />
    </div>
  )
}

function GameInfo({ game }: { game: Game }) {
  const { select, runningGameIds } = useLauncher()
  const logo = logoUrl(game)
  const running = runningGameIds.includes(game.id)
  const facts = [game.platform === 'switch' ? 'Nintendo Switch' : null, game.metadata?.genres.slice(0, 2).join(' · '), releaseYear(game)].filter(Boolean)

  return (
    <div key={game.id} className="flex max-w-[560px] flex-col gap-3 sm:gap-5 motion-safe:animate-[rise-in_450ms_cubic-bezier(.2,.8,.2,1)_both]">
      {logo ? (
        <img src={logo} alt={game.title} className="max-h-20 max-w-[min(460px,75vw)] object-contain sm:max-h-36 object-left drop-shadow-[0_6px_24px_rgba(0,0,0,0.8)]" />
      ) : (
        <h1 className="font-display text-4xl font-semibold sm:text-6xl uppercase leading-[0.95] tracking-tight text-white drop-shadow-[0_4px_20px_rgba(0,0,0,0.6)]">{game.title}</h1>
      )}
      {facts.length > 0 && <p className="font-display text-sm uppercase tracking-[0.18em] text-white/60">{facts.join('   /   ')}</p>}
      {game.metadata?.shortDescription && <p className="line-clamp-2 text-[15px] leading-relaxed text-white/80 [@media(max-height:640px)]:hidden">{game.metadata.shortDescription}</p>}
      <div className="flex flex-wrap items-center gap-3">
        {!isWeb() && (
        <button
          type="button"
          disabled={running || game.launch === null}
          onClick={() => void playGame(game)}
          className="group flex items-center gap-3 rounded-full bg-accent-bright py-3 pl-5 pr-8 font-display text-lg font-semibold text-black transition-transform duration-150 enabled:hover:scale-[1.04] enabled:active:scale-95 disabled:opacity-60"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-black/85 text-accent-bright">
            <svg viewBox="0 0 24 24" className="ml-0.5 h-3.5 w-3.5" fill="currentColor" aria-hidden>
              <path d="M7 4.5v15l12.5-7.5z" />
            </svg>
          </span>
          {running ? 'Playing' : game.lastPlayedAt ? 'Resume' : 'Play'}
        </button>
        )}
        <button
          type="button"
          onClick={() => select(game.id)}
          className="flex h-[52px] w-[52px] items-center justify-center rounded-full border border-white/25 bg-white/10 text-white backdrop-blur transition-colors hover:bg-white/20"
          aria-label="Details"
          title="Details (I)"
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
            <circle cx="5" cy="12" r="1" />
            <circle cx="12" cy="12" r="1" />
            <circle cx="19" cy="12" r="1" />
          </svg>
        </button>
        <div className="flex gap-6 text-white/70 sm:ml-4">
          <div>
            <div className="font-display text-xl text-white">{game.playtimeSeconds > 0 ? formatPlaytime(game.playtimeSeconds) : '0 h'}</div>
            <div className="text-xs uppercase tracking-widest">Played</div>
          </div>
          <div>
            <div className="font-display text-xl text-white">{formatRelative(game.lastPlayedAt)}</div>
            <div className="text-xs uppercase tracking-widest">Last session</div>
          </div>
        </div>
      </div>
    </div>
  )
}

/** Cinema Home: one game at a time on a full-screen stage, a shelf of covers along the bottom. Arrow keys move, Enter plays. */
export function CinemaHome() {
  const { select, loaded } = useLauncher()
  const data = useHomeData()
  const overlayOpen = useOverlayOpen()
  const [shelf, setShelf] = useState<Shelf>('recent')
  const [focusId, setFocusId] = useState<number | null>(null)
  const tileRefs = useRef(new Map<number, HTMLButtonElement>())
  const shelfRef = useRef<HTMLDivElement>(null)
  const scrollOnFocus = useRef(false)

  const list = useMemo(() => {
    if (shelf === 'favorites') return data.favorites
    if (shelf === 'all') return [...data.visible].sort((a, b) => a.title.localeCompare(b.title))
    const played = new Set(data.recentlyPlayed.map((game) => game.id))
    return [...data.recentlyPlayed, ...data.recentlyAdded.filter((game) => !played.has(game.id))]
  }, [shelf, data])

  const index = Math.max(0, list.findIndex((game) => game.id === focusId))
  const focused = list[index] ?? data.recentlyPlayed[0] ?? data.visible[0]

  // The tile lights up at once; the big art and text follow a beat later, so sweeping the mouse
  // across the shelf does not start a fade for every cover it crosses.
  const [shown, setShown] = useState<Game | undefined>(focused)
  useEffect(() => {
    if (!focused) return
    if (!shown || shown.id === focused.id) {
      setShown(focused)
      return
    }
    const timer = setTimeout(() => setShown(focused), 90)
    return () => clearTimeout(timer)
  }, [focused, shown])

  const move = (step: number) => {
    if (list.length === 0) return
    const next = list[Math.min(list.length - 1, Math.max(0, index + step))]!
    scrollOnFocus.current = true
    setFocusId(next.id)
  }

  // Only keyboard moves scroll the shelf. With the mouse the shelf stays put under the cursor.
  useEffect(() => {
    if (!focused || !scrollOnFocus.current) return
    scrollOnFocus.current = false
    tileRefs.current.get(focused.id)?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
  }, [focused])

  // The mouse wheel scrolls the shelf sideways.
  useEffect(() => {
    const element = shelfRef.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      const delta = Math.abs(event.deltaY) > Math.abs(event.deltaX) ? event.deltaY : event.deltaX
      if (delta === 0) return
      event.preventDefault()
      element.scrollBy({ left: delta * (event.deltaMode === 1 ? 40 : 1.4), behavior: 'auto' })
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  })

  useEffect(() => {
    if (overlayOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return
      // Keep Enter-to-play on covers; other buttons must not also start the featured game.
      if (event.key === 'Enter' && event.target instanceof HTMLElement && event.target.closest('button:not([role="option"]), a, summary')) return
      if (event.key === 'ArrowRight') move(1)
      else if (event.key === 'ArrowLeft') move(-1)
      else if (event.key === 'Home') move(-list.length)
      else if (event.key === 'End') move(list.length)
      else if (event.key === 'Enter' && focused) void playGame(focused)
      else if ((event.key === 'i' || event.key === 'I') && focused) select(focused.id)
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (data.visible.length === 0) return loaded ? <div className="h-full pt-24"><EmptyHome /></div> : null
  if (!focused) return null

  return (
    <div className="relative h-full overflow-hidden">
      <Backdrop game={shown ?? focused} />

      {/* The game's details take the space left above the shelf, so the two never overlap on short screens. */}
      <div className="relative z-10 flex h-full flex-col">
      <div className="flex min-h-0 flex-1 flex-col justify-end overflow-hidden px-5 pb-2 pt-[88px] sm:px-14">
        <GameInfo game={shown ?? focused} />
      </div>

      <div className="shrink-0 pb-5 sm:pb-9">
        <div className="mb-1 flex items-center gap-4 px-5 sm:mb-3 sm:gap-6 sm:px-14">
          {SHELVES.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setShelf(item.id)
                setFocusId(null)
              }}
              className={`font-display text-sm uppercase tracking-[0.2em] transition-colors ${shelf === item.id ? 'text-accent-bright' : 'text-white/50 hover:text-white'}`}
            >
              {item.label}
            </button>
          ))}
          <span className="ml-auto text-xs uppercase tracking-[0.2em] text-white/40">
            {list.length > 0 ? `${index + 1} / ${list.length}` : ''}
          </span>
        </div>

        {list.length === 0 ? (
          <p className="px-5 py-10 text-white/50 sm:px-14 sm:py-16">No favorites yet. Open a game and add it to your favorites.</p>
        ) : (
          <div
            key={shelf}
            ref={shelfRef}
            className="no-scrollbar flex items-end gap-3 overflow-x-auto px-5 pb-4 pt-8 sm:gap-5 sm:px-14 sm:pt-14 motion-safe:animate-[rise-in_350ms_ease-out_both]"
            role="listbox"
            aria-label="Games"
          >
            {list.map((game) => {
              const active = game.id === focused.id
              return (
                <button
                  key={game.id}
                  ref={(element) => {
                    if (element) tileRefs.current.set(game.id, element)
                    else tileRefs.current.delete(game.id)
                  }}
                  type="button"
                  role="option"
                  data-gamepad-autofocus={active ? true : undefined}
                  aria-selected={active}
                  aria-label={game.title}
                  onMouseEnter={() => setFocusId(game.id)}
                  onFocus={() => setFocusId(game.id)}
                  onClick={() => select(game.id)}
                  onDoubleClick={() => void playGame(game)}
                  // Every slot keeps its width; the focused cover grows with a transform, so nothing shifts under the mouse.
                  className={`relative w-[96px] shrink-0 origin-bottom sm:w-[140px] overflow-hidden rounded-lg transition-[transform,box-shadow,opacity] duration-200 ease-[cubic-bezier(.2,.8,.2,1)] focus-visible:outline-none ${
                    active
                      ? 'z-10 scale-[1.22] opacity-100 shadow-[0_0_0_3px_var(--color-accent-bright),0_18px_50px_rgba(0,0,0,0.7),0_0_40px_color-mix(in_srgb,var(--color-accent-bright)_35%,transparent)]'
                      : 'opacity-75'
                  }`}
                >
                  <div className="aspect-[2/3] w-full">
                    <Cover game={game} />
                  </div>
                </button>
              )
            })}
          </div>
        )}
        {!isWeb() && <p className="hidden px-14 text-xs text-white/35 md:block">Hover or ← → to choose · wheel to scroll · click for details · Enter or double-click to play</p>}
      </div>
      </div>
    </div>
  )
}
