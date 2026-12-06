import { useState } from 'react'
import { errorMessage, useLauncher } from '../store'
import { Avatar } from './Avatar'

/** The account's photo, clickable to change it, with a way to remove it. It syncs to every PC and the web. */
export function ProfilePhoto({ className = 'h-20 w-20', textClass = 'text-3xl' }: { className?: string; textClass?: string }) {
  const { profile, setProfile, setError } = useLauncher()
  const [busy, setBusy] = useState(false)

  async function run(task: () => Promise<void>) {
    setBusy(true)
    try {
      await task()
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const choose = () =>
    run(async () => {
      const next = await window.api.profile.choosePhoto()
      if (next) setProfile(next)
    })
  const remove = () => run(async () => setProfile(await window.api.profile.removePhoto()))

  return (
    <div className="flex shrink-0 flex-col items-center gap-1.5">
      <button type="button" onClick={() => void choose()} disabled={busy} className="group relative rounded-full" aria-label={profile?.avatarFile ? 'Change profile photo' : 'Add a profile photo'}>
        <Avatar profile={profile} className={className} textClass={textClass} />
        <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/55 text-center text-xs font-semibold text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
          {busy ? '…' : profile?.avatarFile ? 'Change' : 'Add photo'}
        </span>
      </button>
      {profile?.avatarFile && (
        <button type="button" onClick={() => void remove()} disabled={busy} className="text-[11px] text-muted hover:text-ink">
          Remove
        </button>
      )}
    </div>
  )
}
