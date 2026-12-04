import { promises as dns } from 'node:dns'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { CacheEnableResult, CacheStatus } from '@shared/types'
import { log } from '../logger'
import { runPowerShell } from '../scanner/sources/registry'

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/
const HOSTNAME = /^[a-z0-9.-]+$/i

export function hostsPath(): string {
  return path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts')
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The hosts file sends the name to the cache: a line that is not a comment, with the IP and the name. */
export function hostsHasLine(content: string, ip: string, host: string): boolean {
  const pattern = new RegExp(`^\\s*${escapeRegExp(ip)}\\s+(?:[^#\\s]+\\s+)*${escapeRegExp(host)}(\\s|#|$)`, 'im')
  return pattern.test(content)
}

/** The PowerShell that rewrites the hosts file: drops old lines for the name, adds the cache's, refreshes DNS. */
export function enableScript(ip: string, host: string): string {
  if (!IPV4.test(ip) || !HOSTNAME.test(host)) throw new Error('The cache address is not valid')
  const hostPattern = escapeRegExp(host)
  return [
    "$ErrorActionPreference = 'Stop'",
    '$path = Join-Path $env:SystemRoot "System32\\drivers\\etc\\hosts"',
    `$lines = @(Get-Content -LiteralPath $path -ErrorAction SilentlyContinue | Where-Object { $_ -notmatch '^\\s*[0-9a-fA-F:.]+\\s+(.*\\s)?${hostPattern}(\\s|#|$)' })`,
    `$lines += '${ip} ${host} # Orus Steam cache'`,
    'Set-Content -LiteralPath $path -Value $lines -Encoding ASCII',
    'ipconfig /flushdns | Out-Null'
  ].join('\n')
}

/** Asks Windows to run the script as administrator. The UAC prompt is Windows' own. */
export function elevatedCommand(script: string): string {
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  return `Start-Process -FilePath powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${encoded}'`
}

export interface CacheDeps {
  lancacheIp(): string
  host: string
  fetch: (url: string, init?: RequestInit) => Promise<Response>
  readHosts?: () => Promise<string>
  resolve?: (host: string) => Promise<string | null>
  runElevated?: (script: string) => Promise<void>
  platform?: NodeJS.Platform
}

/**
 * Steam downloads go through the Orus cache when lancache.steamcontent.com points at it.
 * This checks the hosts file, the name and the cache itself, and adds the line when asked.
 */
export class CacheService {
  private last: CacheStatus | null = null

  constructor(private readonly deps: CacheDeps) {}

  private get supported(): boolean {
    return (this.deps.platform ?? process.platform) === 'win32'
  }

  private readHosts(): Promise<string> {
    return this.deps.readHosts ? this.deps.readHosts() : fs.readFile(hostsPath(), 'utf8').catch(() => '')
  }

  private async resolve(host: string): Promise<string | null> {
    if (this.deps.resolve) return this.deps.resolve(host)
    try {
      return (await dns.lookup(host, { family: 4 })).address
    } catch {
      return null
    }
  }

  async status(): Promise<CacheStatus> {
    const ip = this.deps.lancacheIp()
    const host = this.deps.host
    const base: CacheStatus = {
      supported: this.supported,
      lancacheIp: ip,
      lancacheHost: host,
      hostsLine: false,
      resolvedTo: null,
      reachable: this.last?.lancacheIp === ip ? this.last.reachable : null,
      checkedAt: new Date().toISOString(),
      error: null
    }
    if (!this.supported) return base
    const [content, resolvedTo] = await Promise.all([this.readHosts(), this.resolve(host)])
    this.last = { ...base, hostsLine: hostsHasLine(content, ip, host), resolvedTo }
    return this.last
  }

  async test(): Promise<CacheStatus> {
    const status = await this.status()
    let reachable = false
    let error: string | null = null
    try {
      const response = await this.deps.fetch(`http://${status.lancacheHost}/lancache-heartbeat`, { signal: AbortSignal.timeout(5000) })
      reachable = response.status === 204 || response.status === 200
      if (!reachable) error = `The cache answered ${response.status}`
    } catch {
      error = status.resolvedTo === status.lancacheIp ? 'The cache did not answer. Is the server on?' : `${status.lancacheHost} does not point at the cache yet`
    }
    this.last = { ...status, reachable, error, checkedAt: new Date().toISOString() }
    return this.last
  }

  async enable(): Promise<CacheEnableResult> {
    const before = await this.status()
    if (!before.supported) return { ok: false, reason: 'failed', status: { ...before, error: 'Only the Windows launcher can change the hosts file' } }
    if (before.hostsLine) return { ok: true, reason: null, status: await this.test() }
    let declined = false
    try {
      const script = enableScript(before.lancacheIp, before.lancacheHost)
      if (this.deps.runElevated) await this.deps.runElevated(script)
      else await runPowerShell(elevatedCommand(script), 120_000)
    } catch (error) {
      const text = error instanceof Error ? `${error.message} ${(error as { stderr?: string }).stderr ?? ''}` : String(error)
      declined = /cancel|1223/i.test(text)
      log.warn('Could not edit the hosts file', error)
    }
    const after = await this.test()
    if (after.hostsLine) return { ok: true, reason: null, status: after }
    return {
      ok: false,
      reason: declined ? 'declined' : 'failed',
      status: { ...after, error: declined ? 'Windows asked for permission and it was not given' : 'The hosts file could not be changed' }
    }
  }
}
