import { useEffect, useState } from 'react'
import type { CacheStatus } from '@shared/types'
import { isWeb } from '../platform'
import { errorMessage, useLauncher } from '../store'

function Check({ ok, label, detail }: { ok: boolean | null; label: string; detail?: string | null }) {
  const color = ok === null ? 'bg-line' : ok ? 'bg-[#35c46a]' : 'bg-danger'
  return (
    <li className="flex items-start gap-3">
      <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${color}`} aria-hidden />
      <span className="min-w-0">
        <span className="block text-sm">{label}</span>
        {detail && <span className="block text-xs text-muted">{detail}</span>}
      </span>
    </li>
  )
}

/** How to add the line by hand, for when the administrator prompt is declined or on another PC. */
export function ManualHosts({ ip, host }: { ip: string; host: string }) {
  const line = `${ip} ${host}`
  const [copied, setCopied] = useState(false)
  return (
    <div className="flex flex-col gap-2 rounded-md bg-canvas px-4 py-3 text-sm">
      <p className="font-semibold">Do it by hand</p>
      <ol className="ml-4 list-decimal space-y-1 text-muted">
        <li>Open the Start menu, type Notepad, right-click it and choose Run as administrator.</li>
        <li>
          In Notepad, open <code className="text-ink">C:\Windows\System32\drivers\etc\hosts</code> (choose All files in the file type).
        </li>
        <li>Add this line at the end and save:</li>
      </ol>
      <div className="flex items-center gap-2">
        <code className="flex-1 rounded-sm bg-raised px-3 py-2 font-mono text-ink">{line}</code>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(line).then(() => {
              setCopied(true)
              setTimeout(() => setCopied(false), 1500)
            })
          }}
          className="rounded-md bg-raised px-3 py-2 text-xs hover:bg-line"
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <p className="text-muted">
        Then open a command prompt and run <code className="text-ink">ipconfig /flushdns</code>, or restart the PC.
      </p>
    </div>
  )
}

/** This PC's use of the Steam cache: the hosts line, where the name points and whether the cache answers. */
export function CacheCard({ onReady }: { onReady?: () => void }) {
  const setError = useLauncher((state) => state.setError)
  const [status, setStatus] = useState<CacheStatus | null>(null)
  const [busy, setBusy] = useState<'enable' | 'test' | null>(null)
  const [declined, setDeclined] = useState(false)

  useEffect(() => {
    void window.api.cache.status().then(setStatus)
  }, [])

  async function run(what: 'enable' | 'test') {
    setBusy(what)
    try {
      if (what === 'enable') {
        const result = await window.api.cache.enable()
        setStatus(result.status)
        setDeclined(!result.ok)
        if (result.ok && result.status.reachable) onReady?.()
      } else {
        const next = await window.api.cache.test()
        setStatus(next)
        if (next.hostsLine && next.reachable) onReady?.()
      }
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setBusy(null)
    }
  }

  if (isWeb()) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted">Each Windows PC turns the cache on from the Steam tab of the Orus launcher, which does it for you. On a PC without Orus:</p>
        {status && <ManualHosts ip={status.lancacheIp} host={status.lancacheHost} />}
      </div>
    )
  }
  if (!status) return <p className="text-sm text-muted">Checking this PC…</p>
  if (!status.supported) return <p className="text-sm text-muted">The cache is turned on from the Windows launcher.</p>

  const pointsAtCache = status.resolvedTo === status.lancacheIp
  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col gap-2.5">
        <Check ok={status.hostsLine} label={status.hostsLine ? 'The hosts file sends Steam downloads to the cache' : 'The hosts file does not have the cache yet'} />
        <Check
          ok={status.resolvedTo === null ? false : pointsAtCache}
          label={`${status.lancacheHost} points at ${status.resolvedTo ?? 'nothing'}`}
          detail={pointsAtCache ? null : `It should point at ${status.lancacheIp}`}
        />
        <Check ok={status.reachable} label={status.reachable === null ? 'Not tested yet' : status.reachable ? 'The cache answers' : 'The cache does not answer'} detail={status.error} />
      </ul>
      <div className="flex flex-wrap gap-2">
        {!status.hostsLine && (
          <button type="button" disabled={busy !== null} onClick={() => void run('enable')} className="rounded-md bg-accent px-5 py-2.5 text-sm font-semibold text-white enabled:hover:bg-accent-bright enabled:hover:text-black disabled:opacity-50">
            {busy === 'enable' ? 'Waiting for Windows…' : 'Turn on the cache'}
          </button>
        )}
        <button type="button" disabled={busy !== null} onClick={() => void run('test')} className="rounded-md bg-raised px-5 py-2.5 text-sm hover:bg-line disabled:opacity-50">
          {busy === 'test' ? 'Testing…' : 'Test the connection'}
        </button>
      </div>
      {!status.hostsLine && <p className="text-xs text-muted">Windows asks for administrator permission to change its hosts file. Nothing else is touched.</p>}
      {declined && !status.hostsLine && <ManualHosts ip={status.lancacheIp} host={status.lancacheHost} />}
    </div>
  )
}
