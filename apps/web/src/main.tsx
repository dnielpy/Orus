import './installApi'
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from '@renderer/App'
import { useLauncher } from '@renderer/store'
import type { AccountUser } from '@shared/types'
import '@renderer/styles.css'
import './web.css'
import { api, setUser } from './api'
import { SignIn } from './SignIn'

/** Checks the session first; the launcher's app only mounts once someone is signed in. */
function Root() {
  const [user, setSignedIn] = useState<AccountUser | null | undefined>(undefined)

  useEffect(() => {
    api<AccountUser>('GET', '/api/auth/me')
      .then((me) => signIn(me))
      .catch(() => setSignedIn(null))
  }, [])

  function signIn(me: AccountUser) {
    setUser(me)
    useLauncher.setState({ account: { serverUrl: window.location.origin, user: me, deviceName: 'Web', online: true, syncing: false, lastSyncAt: null, pending: false, error: null } })
    setSignedIn(me)
  }

  if (user === undefined) return null
  if (user === null) return <SignIn onSignedIn={signIn} />
  return <App />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>
)
