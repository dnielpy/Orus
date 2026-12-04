import { useEffect, useState } from 'react'
import { OrusMark } from '@renderer/components/OrusMark'
import type { AccountUser } from '@shared/types'
import { api, ApiError } from './api'

/** The web's own door: sign in, or create the only account while the server has none. */
export function SignIn({ onSignedIn }: { onSignedIn: (user: AccountUser) => void }) {
  const [open, setOpen] = useState<boolean | null>(null)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api<{ open: boolean }>('GET', '/api/auth/setup')
      .then(({ open }) => setOpen(open))
      .catch((failure) => setError(failure instanceof Error ? failure.message : String(failure)))
  }, [])

  async function submit() {
    setBusy(true)
    setError(null)
    try {
      const answer = await api<{ user: AccountUser }>('POST', open ? '/api/auth/register' : '/api/auth/login', { username, password, client: 'web' })
      onSignedIn(answer.user)
    } catch (failure) {
      setError(failure instanceof ApiError || failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }

  const input = 'w-full rounded-md border border-line bg-canvas px-4 py-3 outline-none placeholder:text-muted/60 focus:border-accent-bright'

  return (
    <div className="relative flex h-full items-center justify-center overflow-hidden bg-canvas px-4">
      <div aria-hidden className="pointer-events-none absolute -left-1/4 -top-1/3 h-[90vh] w-[90vh] rounded-full bg-[#1467e0]/20 blur-[120px]" />
      <div aria-hidden className="pointer-events-none absolute -bottom-1/3 -right-1/4 h-[80vh] w-[80vh] rounded-full bg-[#3d8bff]/10 blur-[120px]" />
      <form
        className="relative flex w-full max-w-sm flex-col items-center gap-5 text-center"
        onSubmit={(event) => {
          event.preventDefault()
          if (username.trim() && password) void submit()
        }}
      >
        <OrusMark className="h-20 w-20 drop-shadow-[0_20px_40px_rgba(61,139,255,0.35)]" />
        <div>
          <h1 className="font-display text-4xl font-semibold tracking-tight">{open ? 'Create your account' : 'Welcome back'}</h1>
          <p className="mt-2 text-sm text-muted">{open ? 'The first account is the only one this server takes.' : 'Your games, hours and the Steam cache, from any device.'}</p>
        </div>
        <input value={username} onChange={(event) => setUsername(event.target.value)} placeholder="User name" autoComplete="username" autoFocus className={input} />
        <input
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          type="password"
          placeholder={open ? 'Password, 8 characters or more' : 'Password'}
          autoComplete={open ? 'new-password' : 'current-password'}
          className={input}
        />
        <button
          type="submit"
          disabled={busy || open === null || !username.trim() || !password || (open === true && password.length < 8)}
          className="w-full rounded-full bg-[#1467e0] px-8 py-3.5 font-semibold text-white transition-colors enabled:hover:bg-[#3d8bff] disabled:opacity-40"
        >
          {busy ? 'One moment…' : open ? 'Create account' : 'Sign in'}
        </button>
        {error && (
          <p role="alert" className="w-full rounded-md bg-danger/15 px-3 py-2 text-sm">
            {error}
          </p>
        )}
      </form>
    </div>
  )
}
