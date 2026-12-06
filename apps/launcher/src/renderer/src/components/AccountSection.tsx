import { useEffect, useState } from 'react'
import type { AccountDevice } from '@shared/types'
import { formatDateTime, formatRelative } from '../format'
import { isWeb } from '../platform'
import { errorMessage, useLauncher } from '../store'
import { AccountForm } from './AccountForm'
import { CacheCard } from './CacheCard'
import { ProfilePhoto } from './ProfilePhoto'

function Devices() {
  const [devices, setDevices] = useState<AccountDevice[] | null>(null)
  useEffect(() => {
    void window.api.account.devices().then(setDevices).catch(() => setDevices([]))
  }, [])
  if (!devices || devices.length === 0) return null
  return (
    <section className="flex flex-col gap-3 rounded-lg bg-surface px-6 py-5">
      <h2 className="font-semibold">Your PCs</h2>
      <ul className="flex flex-col divide-y divide-line">
        {devices.map((device) => (
          <li key={device.id} className="flex items-center justify-between gap-4 py-2.5 text-sm">
            <span className="min-w-0">
              <span className="block truncate font-semibold">{device.name}</span>
              <span className="block truncate text-xs text-muted">{[device.hardware?.cpu?.name, device.hardware?.gpus[0]?.name].filter(Boolean).join(', ') || 'Orus launcher'}</span>
            </span>
            <span className="shrink-0 text-right text-xs text-muted">
              Synced {formatRelative(device.lastSyncAt).toLowerCase()}
              {device.appVersion && <span className="block">Orus {device.appVersion}</span>}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Settings > Account: the Orus account, what was synced and, on Windows, this PC's use of the Steam cache. */
export function AccountSection() {
  const { account, setError } = useLauncher()
  const [busy, setBusy] = useState<'sync' | 'logout' | null>(null)
  const web = isWeb()

  async function run(what: 'sync' | 'logout') {
    setBusy(what)
    try {
      const state = what === 'sync' ? await window.api.account.syncNow() : await window.api.account.logout()
      useLauncher.setState({ account: state })
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <h1 className="font-display text-3xl font-semibold">Account</h1>
      <section className="flex flex-col gap-4 rounded-lg bg-surface px-6 py-5">
        {account?.user ? (
          <>
            <div className="flex items-center justify-between gap-4">
              <ProfilePhoto className="h-16 w-16" textClass="text-2xl" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-display text-xl font-semibold">{account.user.username}</p>
                <p className="text-xs text-muted">Your name and photo, on every PC and on the web. Click the photo to change it.</p>
                <p className="truncate text-sm text-muted">{web ? window.location.host : `${account.serverUrl}, this PC is “${account.deviceName}”`}</p>
              </div>
              <button type="button" disabled={busy !== null} onClick={() => void run('logout')} className="shrink-0 rounded-md bg-raised px-4 py-2 text-sm hover:bg-line disabled:opacity-50">
                {busy === 'logout' ? 'Signing out' : 'Sign out'}
              </button>
            </div>
            {!web && (
              <div className="flex items-center justify-between gap-4 border-t border-line pt-4 text-sm">
                <span className="flex items-center gap-2">
                  <span className={`h-2.5 w-2.5 rounded-full ${account.syncing ? 'animate-pulse bg-accent-bright' : account.error ? 'bg-warn' : 'bg-[#35c46a]'}`} aria-hidden />
                  {account.syncing
                    ? 'Syncing…'
                    : account.error
                      ? `Not synced: ${account.error}. Orus keeps working and tries again.`
                      : `Synced ${account.lastSyncAt ? formatDateTime(account.lastSyncAt) : 'not yet'}`}
                </span>
                <button type="button" disabled={busy !== null || account.syncing} onClick={() => void run('sync')} className="shrink-0 rounded-md bg-raised px-4 py-2 hover:bg-line disabled:opacity-50">
                  Sync now
                </button>
              </div>
            )}
            {!web && <p className="text-xs text-muted">Your library, hours and covers are sent to the server every few minutes and after each game, so the web shows them. Everything still works without it.</p>}
          </>
        ) : (
          <>
            <p className="text-sm text-muted">Without an account everything stays on this PC. With one, the web shows your library from any device, every PC adds to it, and you can use the Steam cache.</p>
            <AccountForm />
          </>
        )}
      </section>

      {account?.user && <Devices />}

      {account?.user && (
        <section className="flex flex-col gap-4 rounded-lg bg-surface px-6 py-5">
          <div>
            <h2 className="font-semibold">Steam cache {web ? '' : 'on this PC'}</h2>
            <p className="text-sm text-muted">Steam downloads go through the server when lancache.steamcontent.com points at it.</p>
          </div>
          <CacheCard />
        </section>
      )}
    </div>
  )
}
