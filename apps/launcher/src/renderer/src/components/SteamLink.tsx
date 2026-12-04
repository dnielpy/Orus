import { useEffect, useRef, useState } from 'react'
import type { SteamLoginState } from '@shared/types'
import { errorMessage } from '../store'

const input = 'w-full rounded-md border border-line bg-canvas px-3 py-2.5 text-sm outline-none placeholder:text-muted/60 focus:border-accent-bright'
const primary = 'rounded-md bg-accent px-6 py-2.5 font-semibold text-white enabled:hover:bg-accent-bright enabled:hover:text-black disabled:opacity-50'

function Spinner() {
  return <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-accent-bright border-t-transparent" aria-hidden />
}

/**
 * Signs the server in to the Steam account it downloads for. The server runs Steam's own login
 * and this shows what it asks: the password, then a Steam Guard code or a tap on the phone.
 */
export function SteamLink({ onLinked }: { onLinked?: () => void }) {
  const [login, setLogin] = useState<SteamLoginState | null>(null)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const linkedRef = useRef(false)

  const running = login !== null && ['starting', 'needs_code', 'confirm_on_phone', 'waiting'].includes(login.state)

  useEffect(() => {
    void window.api.steam.login.status().then(setLogin).catch((failure) => setError(errorMessage(failure)))
  }, [])

  // Follow the login while the server works on it.
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => {
      void window.api.steam.login.status().then(setLogin).catch(() => undefined)
    }, 1500)
    return () => clearInterval(timer)
  }, [running])

  useEffect(() => {
    if ((login?.state === 'done' || login?.logged_in) && !linkedRef.current) {
      linkedRef.current = true
      onLinked?.()
    }
  }, [login, onLinked])

  async function act(task: () => Promise<SteamLoginState>) {
    setBusy(true)
    setError(null)
    try {
      setLogin(await task())
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }

  if (!login) return <p className="text-sm text-muted">{error ?? 'Asking the server…'}</p>

  if (login.logged_in && !running) {
    return (
      <div className="flex flex-col gap-3">
        <p className="flex items-center gap-2 text-sm">
          <span className="h-2.5 w-2.5 rounded-full bg-[#35c46a]" aria-hidden />
          The server is signed in to Steam. It downloads and updates that account’s games.
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            linkedRef.current = false
            void act(() => window.api.steam.login.logout())
          }}
          className="self-start text-sm text-muted underline-offset-4 hover:text-danger hover:underline disabled:opacity-50"
        >
          Unlink this Steam account
        </button>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {login.state === 'needs_code' && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            if (code.trim()) void act(() => window.api.steam.login.code(code.trim()))
          }}
        >
          <p className="text-sm">
            {login.code_kind === 'email' ? 'Steam sent a code to the account’s e-mail. Type it here.' : 'Open the Steam app on your phone and type the Steam Guard code it shows.'}
          </p>
          <input value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} placeholder="Code" autoFocus maxLength={10} className={`${input} max-w-[200px] text-center font-mono text-lg tracking-[0.3em]`} />
          <button type="submit" disabled={busy || !code.trim()} className={`${primary} self-start`}>
            Send code
          </button>
        </form>
      )}

      {login.state === 'confirm_on_phone' && (
        <p className="flex items-center gap-3 text-sm">
          <Spinner />
          Steam sent a sign-in request to the Steam app on your phone. Approve it there.
        </p>
      )}

      {(login.state === 'starting' || login.state === 'waiting') && (
        <p className="flex items-center gap-3 text-sm text-muted">
          <Spinner />
          {login.state === 'starting' ? 'Starting Steam on the server…' : 'Signing in…'}
        </p>
      )}

      {login.prompt && running && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            void act(() => window.api.steam.login.answer(answer)).then(() => setAnswer(''))
          }}
        >
          <p className="text-sm">Steam asks: <span className="text-muted">{login.prompt}</span></p>
          <div className="flex gap-2">
            <input value={answer} onChange={(event) => setAnswer(event.target.value)} className={input} />
            <button type="submit" disabled={busy} className="rounded-md bg-raised px-4 text-sm hover:bg-line">
              Answer
            </button>
          </div>
        </form>
      )}

      {!running && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            if (username.trim() && password) void act(() => window.api.steam.login.start(username.trim(), password)).then(() => setPassword(''))
          }}
        >
          <p className="text-sm text-muted">
            The account whose games the server keeps. One Steam account serves every PC. The password goes to the server only, which keeps Steam’s login token, not the password.
          </p>
          <input value={username} onChange={(event) => setUsername(event.target.value)} placeholder="Steam account name" autoComplete="off" className={input} />
          <input value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Steam password" type="password" autoComplete="off" className={input} />
          <button type="submit" disabled={busy || !username.trim() || !password} className={`${primary} self-start`}>
            {busy ? 'Starting…' : 'Link Steam'}
          </button>
        </form>
      )}

      {running && (
        <button type="button" disabled={busy} onClick={() => void act(() => window.api.steam.login.cancel())} className="self-start text-sm text-muted hover:text-ink">
          Cancel
        </button>
      )}

      {(error || login.error) && (
        <p role="alert" className="rounded-md bg-danger/15 px-3 py-2 text-sm">
          {error ?? login.error}
        </p>
      )}
    </div>
  )
}
