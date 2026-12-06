import { useEffect, useMemo } from 'react'
import { computeProfileStats, formatTotalHours } from '@shared/profileStats'
import { useLauncher } from '../store'
import { AccountForm } from './AccountForm'
import { ProfilePhoto } from './ProfilePhoto'

/** Without an account there is no profile: the name and photo are the account's. */
function SignInPrompt() {
  return (
    <div className="flex flex-col items-center gap-6 px-5 py-8 sm:px-8 sm:py-10">
      <div className="text-center">
        <h2 className="font-display text-2xl font-semibold">Sign in to your Orus account</h2>
        <p className="mt-2 max-w-sm text-sm text-muted">Your profile is your account: its username is your name, and the photo you add there shows on every PC and on the web.</p>
      </div>
      <div className="w-full max-w-md">
        <AccountForm compact />
      </div>
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-canvas px-5 py-4 text-center">
      <div className="whitespace-nowrap font-display text-3xl font-semibold leading-none">{value}</div>
      <div className="mt-2 text-xs text-muted">{label}</div>
    </div>
  )
}

const MENU: { id: 'settings' | 'stats' | 'hardware'; label: string; hint: string; icon: string }[] = [
  { id: 'settings', label: 'Settings', hint: 'Skins, locations, backups and more', icon: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z' },
  { id: 'stats', label: 'Statistics', hint: 'Time per day and your most played games', icon: 'M4 20V10M10 20V4M16 20v-7M22 20H2' },
  { id: 'hardware', label: 'My hardware', hint: 'Your gaming PC, part by part', icon: 'M4 5h16v11H4zM8 20h8M12 16v4M8 9h3v3H8z' }
]

function ProfileOverview() {
  const { profile, games, openProfile, setView } = useLauncher()
  const stats = useMemo(() => computeProfileStats(games), [games])

  function open(id: (typeof MENU)[number]['id']) {
    openProfile(false)
    if (id === 'settings') setView('settings')
    else if (id === 'stats') useLauncher.setState({ statsOpen: true })
    else useLauncher.setState({ hardwareOpen: true })
  }

  return (
    <div className="flex flex-col gap-7 px-5 py-6 sm:px-8 sm:py-8">
      <div className="flex items-center gap-5">
        <ProfilePhoto className="h-20 w-20" textClass="text-3xl" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-display text-3xl font-semibold">{profile?.name}</h2>
          <p className="text-sm text-muted">Your Orus account. Your stats on all your PCs.</p>
        </div>
      </div>

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">Your stats</h3>
          <button type="button" onClick={() => open('stats')} className="text-sm font-semibold text-accent-bright underline-offset-4 hover:underline">
            View
          </button>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Stat label="Time played" value={formatTotalHours(stats.totalSeconds)} />
          <Stat label="Games played" value={String(stats.gamesPlayed)} />
          <Stat label="Play sessions" value={String(stats.sessions)} />
        </div>
      </section>

      <ul className="flex flex-col divide-y divide-line overflow-hidden rounded-lg bg-canvas">
        {MENU.map((item) => (
          <li key={item.id}>
            <button type="button" onClick={() => open(item.id)} className="group flex w-full items-center gap-4 px-4 py-3.5 text-left transition-colors hover:bg-raised">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-raised text-accent-bright group-hover:bg-surface">
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d={item.icon} />
                </svg>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{item.label}</span>
                <span className="block text-sm text-muted">{item.hint}</span>
              </span>
              <svg viewBox="0 0 24 24" className="h-4 w-4 text-muted transition-transform group-hover:translate-x-0.5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M9 6l6 6-6 6" />
              </svg>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function ProfileModal() {
  const { profile, profileOpen, openProfile } = useLauncher()

  useEffect(() => {
    if (!profileOpen) return
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && openProfile(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [profileOpen, openProfile])

  if (!profileOpen) return null

  return (
    <div data-gamepad-scope="40" className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-3 backdrop-blur-sm sm:p-6" onClick={() => openProfile(false)}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Profile"
        onClick={(event) => event.stopPropagation()}
        className="relative max-h-[90vh] w-full max-w-[640px] overflow-y-auto rounded-xl bg-surface shadow-[0_30px_120px_rgba(0,0,0,0.6)]"
      >
        <button type="button" onClick={() => openProfile(false)} className="absolute right-4 top-4 flex h-9 w-9 items-center justify-center rounded-full bg-black/40 text-lg hover:bg-black/70" data-gamepad-back aria-label="Close">
          ✕
        </button>
        {profile?.created ? <ProfileOverview /> : <SignInPrompt />}
      </div>
    </div>
  )
}
