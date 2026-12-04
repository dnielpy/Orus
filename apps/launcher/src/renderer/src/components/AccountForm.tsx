import { useEffect, useState } from 'react'
import { errorMessage, useLauncher } from '../store'

type Mode = 'login' | 'register'

/**
 * Server address, then sign in or create the account. The server only takes a new account
 * while it has none, so the form switches itself to signing in once one exists.
 */
export function AccountForm({ onDone, compact = false }: { onDone?: () => void; compact?: boolean }) {
  const account = useLauncher((state) => state.account)
  const [server, setServer] = useState(account?.serverUrl ?? '')
  const [mode, setMode] = useState<Mode | null>(null)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (account && !server) setServer(account.serverUrl)
  }, [account, server])

  async function check() {
    setBusy(true)
    setError(null)
    try {
      const state = await window.api.account.setServer(server)
      useLauncher.setState({ account: state })
      setServer(state.serverUrl)
      const { open } = await window.api.account.setup()
      setMode(open ? 'register' : 'login')
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    // Ask the saved server straight away; the address only needs typing when it is a different one.
    if (account && mode === null) void check()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account !== null])

  async function submit() {
    setBusy(true)
    setError(null)
    try {
      const state = mode === 'register' ? await window.api.account.register(username, password) : await window.api.account.login(username, password)
      useLauncher.setState({ account: state })
      setPassword('')
      onDone?.()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }

  const input = 'w-full rounded-md border border-line bg-canvas px-3 py-2.5 text-sm outline-none placeholder:text-muted/60 focus:border-accent-bright'
  const button = 'rounded-md bg-accent px-6 py-2.5 font-semibold text-white enabled:hover:bg-accent-bright enabled:hover:text-black disabled:opacity-50'

  return (
    <div className={`flex flex-col ${compact ? 'gap-3' : 'gap-4'} text-left`}>
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          void check()
        }}
      >
        <label htmlFor="account-server" className="text-sm font-semibold">
          Orus server
        </label>
        <div className="flex gap-2">
          <input id="account-server" value={server} onChange={(event) => setServer(event.target.value)} placeholder="http://192.168.20.188:3030" className={input} />
          <button type="submit" disabled={busy || !server.trim()} className="shrink-0 rounded-md bg-raised px-4 text-sm hover:bg-line disabled:opacity-40">
            {busy && mode === null ? 'Checking' : 'Connect'}
          </button>
        </div>
      </form>

      {mode && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            if (username.trim() && password) void submit()
          }}
        >
          <p className="text-sm text-muted">
            {mode === 'register'
              ? 'This server has no account yet. Create yours; it will be the only one.'
              : 'Sign in with your Orus account. Your library, hours and covers will show on the web.'}
          </p>
          <input value={username} onChange={(event) => setUsername(event.target.value)} placeholder="User name" autoComplete="username" className={input} />
          <input
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder={mode === 'register' ? 'Password, 8 characters or more' : 'Password'}
            type="password"
            autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
            className={input}
          />
          <button type="submit" disabled={busy || !username.trim() || !password || (mode === 'register' && password.length < 8)} className={`${button} self-start`}>
            {busy ? 'One moment…' : mode === 'register' ? 'Create account' : 'Sign in'}
          </button>
        </form>
      )}

      {error && (
        <p role="alert" className="rounded-md bg-danger/15 px-3 py-2 text-sm">
          {error}
        </p>
      )}
    </div>
  )
}
