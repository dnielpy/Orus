import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const { CacheService, enableScript, hostsHasLine } = await import('../src/main/cache/cacheService')

const HOST = 'lancache.steamcontent.com'

describe('hostsHasLine', () => {
  it('finds the line and ignores comments and other addresses', () => {
    expect(hostsHasLine('127.0.0.1 localhost\n192.168.20.197 lancache.steamcontent.com\n', '192.168.20.197', HOST)).toBe(true)
    expect(hostsHasLine('192.168.20.197\tother lancache.steamcontent.com # Orus\n', '192.168.20.197', HOST)).toBe(true)
    expect(hostsHasLine('# 192.168.20.197 lancache.steamcontent.com\n', '192.168.20.197', HOST)).toBe(false)
    expect(hostsHasLine('10.0.0.1 lancache.steamcontent.com\n', '192.168.20.197', HOST)).toBe(false)
    expect(hostsHasLine('192.168.20.197 lancache.steamcontent.com.evil\n', '192.168.20.197', HOST)).toBe(false)
  })
})

describe('enableScript', () => {
  it('writes the cache line and refuses odd addresses', () => {
    const script = enableScript('192.168.20.197', HOST)
    expect(script).toContain("'192.168.20.197 lancache.steamcontent.com # Orus Steam cache'")
    expect(script).toContain('ipconfig /flushdns')
    expect(() => enableScript("1.2.3.4'; Remove-Item C:\\", HOST)).toThrow()
  })
})

describe('CacheService', () => {
  function service(options: { hosts?: string; resolved?: string | null; heartbeat?: number | Error; platform?: NodeJS.Platform; elevated?: () => Promise<void> }) {
    let hosts = options.hosts ?? ''
    return new CacheService({
      lancacheIp: () => '192.168.20.197',
      host: HOST,
      platform: options.platform ?? 'win32',
      readHosts: async () => hosts,
      resolve: async () => (hostsHasLine(hosts, '192.168.20.197', HOST) ? '192.168.20.197' : (options.resolved ?? null)),
      fetch: async () => {
        if (options.heartbeat instanceof Error) throw options.heartbeat
        return new Response(null, { status: options.heartbeat ?? 204 })
      },
      runElevated:
        options.elevated ??
        (async () => {
          hosts += '\n192.168.20.197 lancache.steamcontent.com # Orus Steam cache'
        })
    })
  }

  it('is not supported outside Windows', async () => {
    expect((await service({ platform: 'darwin' }).status()).supported).toBe(false)
  })

  it('adds the line and checks the cache answers', async () => {
    const result = await service({}).enable()
    expect(result.ok).toBe(true)
    expect(result.status.hostsLine).toBe(true)
    expect(result.status.resolvedTo).toBe('192.168.20.197')
    expect(result.status.reachable).toBe(true)
  })

  it('says when the administrator prompt was declined', async () => {
    const result = await service({
      heartbeat: new Error('offline'),
      elevated: async () => {
        throw new Error('This operation was canceled by the user')
      }
    }).enable()
    expect(result).toMatchObject({ ok: false, reason: 'declined' })
    expect(result.status.reachable).toBe(false)
  })
})
