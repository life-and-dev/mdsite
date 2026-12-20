import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { validateExternalLinks } from '../validation/external.js'
import { collectLocalValidation } from '../validation/local.js'
import { testCommand } from './test.js'

const guardedReads = vi.hoisted(() => ({ paths: new Set<string>(), attempts: [] as string[] }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readFile: (...args: Parameters<typeof actual.readFile>): ReturnType<typeof actual.readFile> => {
      const file = args[0]
      if (typeof file === 'string' && guardedReads.paths.has(file)) {
        guardedReads.attempts.push(file)
        return Promise.reject(new Error('Draft read blocked'))
      }
      return actual.readFile(...args)
    }
  }
})

vi.mock('../validation/external.js', () => ({ validateExternalLinks: vi.fn() }))
vi.mock('../validation/local.js', () => ({ collectLocalValidation: vi.fn() }))

const localMock = vi.mocked(collectLocalValidation)
const externalMock = vi.mocked(validateExternalLinks)
const localContext = {
  sourceContents: new Map<string, string>(),
  configDir: '/content',
  buildDir: '/content/.mdsite',
  outputDir: '/content/.output'
}
const externalOptions = {
  onOutcome: expect.any(Function),
  getCachedStatus: expect.any(Function),
  cacheSuccess: expect.any(Function)
}

describe('testCommand', () => {
  const originalExitCode = process.exitCode

  beforeEach(() => {
    vi.resetAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    process.exitCode = 0
  })

  afterEach(() => {
    vi.restoreAllMocks()
    guardedReads.paths.clear()
    guardedReads.attempts.length = 0
    process.exitCode = originalExitCode
  })

  it('streams dots only when each file finishes successfully, before reporting diagnostics', async () => {
    const events: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      events.push(`write:${String(chunk)}`)
      return true
    })
    vi.mocked(console.log).mockImplementation((message: unknown) => { events.push(`log:${String(message)}`) })
    vi.mocked(console.warn).mockImplementation((message: unknown) => { events.push(`warn:${String(message)}`) })
    vi.mocked(console.error).mockImplementation((message: unknown) => { events.push(`error:${String(message)}`) })

    const links = [
      { source: 'remote.md', line: 2, destination: 'https://example.com/one' },
      { source: 'remote.md', line: 3, destination: 'https://example.com/two' },
      { source: 'failed.md', line: 2, destination: 'https://example.com/fail' },
      { source: 'skipped.md', line: 2, destination: 'https://example.com/skipped' }
    ]
    localMock.mockImplementation(async (_dir, onFileChecked) => {
      onFileChecked?.('clean.md', false, 0)
      expect(events).toEqual(['write:.'])
      onFileChecked?.('warning.md', false, 0)
      onFileChecked?.('local-error.md', true, 0)
      onFileChecked?.('remote.md', false, 2)
      onFileChecked?.('failed.md', false, 1)
      onFileChecked?.('skipped.md', false, 1)
      expect(events).toEqual(['write:.', 'write:.'])
      return {
        ...localContext,
        diagnostics: [
          { level: 'error', source: 'local-error.md', line: 2, destination: 'missing.md', message: 'Missing.' },
          { level: 'warning', source: 'warning.md', line: 2, destination: 'draft.md', message: 'Draft.' }
        ],
        internalSuccessCount: 2,
        checkedFiles: 6,
        externalLinks: links
      }
    })
    externalMock.mockImplementation(async (_urls, options) => {
      const outcomes = [
        { url: links[0].destination, kind: 'ok' as const, status: 200 },
        { url: links[1].destination, kind: 'ok' as const, status: 200 },
        { url: links[2].destination, kind: 'http-error' as const, status: 404, message: 'HTTP 404' },
        { url: links[3].destination, kind: 'skipped' as const }
      ]
      options?.onOutcome?.(outcomes[0], 0)
      expect(events).toEqual(['write:.', 'write:.'])
      options?.onOutcome?.(outcomes[1], 1)
      expect(events).toEqual(['write:.', 'write:.', 'write:.'])
      options?.onOutcome?.(outcomes[2], 2)
      options?.onOutcome?.(outcomes[3], 3)
      expect(events).toEqual(['write:.', 'write:.', 'write:.'])
      return { outcomes, connectivityError: 'offline' }
    })

    await testCommand('/content')

    expect(events).toEqual([
      'write:.', 'write:.', 'write:.', 'write:\n',
      'error:❌ local-error.md:2: missing.md: Missing.',
      'warn:⚠️ warning.md:2: draft.md: Draft.',
      'error:❌ failed.md:2: https://example.com/fail: HTTP 404',
      'error:❌ skipped.md:2: https://example.com/skipped: offline',
      'log:Successful links: 4; checked files: 6.'
    ])
    expect(process.exitCode).toBe(1)
  })

  it('suppresses a locally failed file dot even when its external link succeeds', async () => {
    const events: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      events.push(`write:${String(chunk)}`)
      return true
    })
    vi.mocked(console.log).mockImplementation((message: unknown) => { events.push(`log:${String(message)}`) })
    vi.mocked(console.error).mockImplementation((message: unknown) => { events.push(`error:${String(message)}`) })
    const url = 'https://example.com/ok'
    localMock.mockImplementation(async (_dir, onFileChecked) => {
      onFileChecked?.('clean.md', false, 0)
      onFileChecked?.('broken.md', true, 1)
      return {
        ...localContext,
        diagnostics: [{ level: 'error', source: 'broken.md', line: 2, destination: 'missing.md', message: 'Missing.' }],
        internalSuccessCount: 0,
        checkedFiles: 2,
        externalLinks: [{ source: 'broken.md', line: 3, destination: url }]
      }
    })
    externalMock.mockImplementation(async (_urls, options) => {
      const outcome = { url, kind: 'ok' as const, status: 200 }
      options?.onOutcome?.(outcome, 0)
      return { outcomes: [outcome] }
    })

    await testCommand('/content')

    expect(events).toEqual([
      'write:.', 'write:\n',
      'error:❌ broken.md:2: missing.md: Missing.',
      'log:Successful links: 1; checked files: 2.'
    ])
    expect(console.warn).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(1)
  })

  it('does not read or count homepage aliases pointing to a draft', async (context) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'mdsite-draft-alias-'))
    try {
      const draft = path.join(dir, 'secret.draft.md')
      const readme = path.join(dir, 'README.md')
      const index = path.join(dir, 'index.md')
      await writeFile(draft, '# Draft\n[hidden](missing.md)\n')
      await writeFile(path.join(dir, 'mdsite.yml'), '{}\n')
      await writeFile(path.join(dir, 'guide.md'), '# Guide\n')
      try {
        await symlink(draft, readme, 'file')
        await symlink(draft, index, 'file')
      } catch (error) {
        if (['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP'].includes((error as NodeJS.ErrnoException).code ?? '')) {
          context.skip()
          return
        }
        throw error
      }
      for (const file of [draft, readme, index]) guardedReads.paths.add(file)

      const actual = await vi.importActual<typeof import('../validation/local.js')>('../validation/local.js')
      localMock.mockImplementation(actual.collectLocalValidation)
      externalMock.mockResolvedValue({ outcomes: [] })

      await testCommand(dir)

      expect(guardedReads.attempts).toEqual([])
      expect(externalMock).toHaveBeenCalledWith([], externalOptions)
      expect(console.log).toHaveBeenCalledWith('Successful links: 0; checked files: 1.')
      expect(console.error).not.toHaveBeenCalled()
      expect(console.warn).not.toHaveBeenCalled()
      expect(process.exitCode).toBe(0)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports combined successful link and file counts without per-link output', async () => {
    const url = 'https://example.com/ok'
    localMock.mockResolvedValue({
      ...localContext,
      diagnostics: [],
      internalSuccessCount: 3,
      checkedFiles: 2,
      externalLinks: [
        { source: 'index.md', line: 2, destination: url },
        { source: 'guide.md', line: 4, destination: url }
      ]
    })
    externalMock.mockResolvedValue({
      outcomes: [{ url, kind: 'ok', status: 200 }, { url, kind: 'ok', status: 200 }]
    })

    await testCommand('/content')

    expect(localMock).toHaveBeenCalledWith('/content', expect.any(Function))
    expect(externalMock).toHaveBeenCalledWith([url, url], externalOptions)
    expect(console.log).toHaveBeenCalledTimes(1)
    expect(console.log).toHaveBeenCalledWith('Successful links: 5; checked files: 2.')
    expect(console.warn).not.toHaveBeenCalled()
    expect(console.error).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(0)
  })

  it('reports HTTP and network errors at every occurrence and exits nonzero', async () => {
    const http = 'https://example.com/missing'
    const network = 'https://example.com/offline'
    localMock.mockResolvedValue({
      ...localContext,
      diagnostics: [],
      internalSuccessCount: 1,
      checkedFiles: 2,
      externalLinks: [
        { source: 'index.md', line: 2, destination: http },
        { source: 'index.md', line: 5, destination: network },
        { source: 'guide.md', line: 3, destination: http },
        { source: 'guide.md', line: 7, destination: network }
      ]
    })
    externalMock.mockResolvedValue({
      outcomes: [
        { url: http, kind: 'http-error', status: 404, message: 'HTTP 404' },
        { url: network, kind: 'network-error', message: 'connection refused' },
        { url: http, kind: 'http-error', status: 404, message: 'HTTP 404' },
        { url: network, kind: 'network-error', message: 'connection refused' }
      ]
    })

    await testCommand('/content')

    expect(externalMock).toHaveBeenCalledWith([http, network, http, network], externalOptions)
    expect(vi.mocked(console.error).mock.calls).toEqual([
      [`❌ index.md:2: ${http}: HTTP 404`],
      [`❌ index.md:5: ${network}: connection refused`],
      [`❌ guide.md:3: ${http}: HTTP 404`],
      [`❌ guide.md:7: ${network}: connection refused`]
    ])
    expect(console.log).toHaveBeenCalledWith('Successful links: 1; checked files: 2.')
    expect(process.exitCode).toBe(1)
  })

  it('deduplicates repeated literal URLs in HTTP and network messages while preserving context', async () => {
    const http = 'https://example.com/private?pattern=a.b+%5Btest%5D&mode=1'
    const network = 'https://example.com/offline?query=x.y+z'
    const probe = 'http://connectivitycheck.gstatic.com/generate_204'
    localMock.mockResolvedValue({
      ...localContext,
      diagnostics: [],
      internalSuccessCount: 2,
      checkedFiles: 2,
      externalLinks: [
        { source: 'index.md', line: 3, destination: http },
        { source: 'guide.md', line: 8, destination: http },
        { source: 'guide.md', line: 10, destination: network }
      ]
    })
    externalMock.mockResolvedValue({
      outcomes: [
        { url: http, kind: 'http-error', status: 403, message: `HTTP 403 for ${http}; redirect from ${http}` },
        { url: http, kind: 'http-error', status: 403, message: `HTTP 403 for ${http}; redirect from ${http}` },
        { url: network, kind: 'network-error', message: `Request to ${network} failed: retry ${network}; connectivity probe ${probe} also failed: probe offline` }
      ]
    })

    await testCommand('/content')

    expect(externalMock).toHaveBeenCalledWith([http, http, network], externalOptions)
    const errors = vi.mocked(console.error).mock.calls.map(([message]) => String(message))
    expect(errors).toEqual([
      `❌ index.md:3: ${http}: HTTP 403; redirect from this URL`,
      `❌ guide.md:8: ${http}: HTTP 403; redirect from this URL`,
      `❌ guide.md:10: ${network}: Request to this URL failed: retry this URL; connectivity probe ${probe} also failed: probe offline`
    ])
    expect(errors[0].split(http)).toHaveLength(2)
    expect(errors[1].split(http)).toHaveLength(2)
    expect(errors[2].split(network)).toHaveLength(2)
    expect(console.log).toHaveBeenCalledWith('Successful links: 2; checked files: 2.')
    expect(console.warn).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(1)
  })

  it('preserves distinct URLs extending the failed URL', async () => {
    const url = 'https://example.com/resource'
    const extended = [`${url}/child`, `${url}?variant=1`, `${url}#section`]
    localMock.mockResolvedValue({
      ...localContext,
      diagnostics: [],
      internalSuccessCount: 0,
      checkedFiles: 1,
      externalLinks: [{ source: 'index.md', line: 2, destination: url }]
    })
    externalMock.mockResolvedValue({
      outcomes: [{
        url,
        kind: 'http-error',
        status: 403,
        message: `HTTP 403 for ${url}; related: ${extended.join(', ')}; retry ${url}`
      }]
    })

    await testCommand('/content')

    expect(console.error).toHaveBeenCalledOnce()
    expect(console.error).toHaveBeenCalledWith(
      `❌ index.md:2: ${url}: HTTP 403; related: ${extended.join(', ')}; retry this URL`
    )
    expect(console.log).toHaveBeenCalledWith('Successful links: 0; checked files: 1.')
    expect(process.exitCode).toBe(1)
  })

  it.each([
    ['HTTP 403 for {url}', 'HTTP 403'],
    ['HTTP 404 for {url}', 'HTTP 404'],
    ['redirect from {url} => HTTP 403', 'redirect from this URL => HTTP 403'],
    ['redirect from this URL', 'redirect from this URL'],
    ['HTTP 40 for {url}', 'HTTP 40 for this URL'],
    ['HTTP 4030 for {url}', 'HTTP 4030 for this URL'],
    ['prefix HTTP 403 for {url}', 'prefix HTTP 403 for this URL'],
    ['HTTP 403 for {url}/child', 'HTTP 403 for {url}/child'],
    ['HTTP 403 for {url}?query=1', 'HTTP 403 for {url}?query=1'],
    ['HTTP 403 for {url}#anchor', 'HTTP 403 for {url}#anchor'],
    ['HTTP 403 for {url};variant=1', 'HTTP 403 for {url};variant=1'],
    ['HTTP 403 for {url}; retry {url}', 'HTTP 403; retry this URL'],
    ['HTTP 403 for {url}suffix', 'HTTP 403 for {url}suffix'],
    ['prefix{url} and ({url}), {url}.', 'prefix{url} and (this URL), this URL.']
  ])('formats external message "%s" as "%s"', async (message, expected) => {
    const url = 'https://example.com/resource'
    localMock.mockResolvedValue({
      ...localContext,
      diagnostics: [],
      internalSuccessCount: 0,
      checkedFiles: 1,
      externalLinks: [{ source: 'guide.md', line: 12, destination: url }]
    })
    externalMock.mockResolvedValue({
      outcomes: [{ url, kind: 'http-error', status: 403, message: message.replaceAll('{url}', url) }]
    })

    await testCommand('/content')

    expect(console.error).toHaveBeenCalledOnce()
    expect(console.error).toHaveBeenCalledWith(
      `❌ guide.md:12: ${url}: ${expected.replaceAll('{url}', url)}`
    )
    expect(process.exitCode).toBe(1)
  })

  it('preserves failure context when a target URL with a query ends before a space', async () => {
    const url = 'https://x.test/a?x=1'
    localMock.mockResolvedValue({
      ...localContext,
      diagnostics: [],
      internalSuccessCount: 0,
      checkedFiles: 1,
      externalLinks: [{ source: 'index.md', line: 2, destination: url }]
    })
    externalMock.mockResolvedValue({
      outcomes: [{ url, kind: 'network-error', message: `Request to ${url} failed` }]
    })

    await testCommand('/content')

    expect(console.error).toHaveBeenCalledOnce()
    const line = String(vi.mocked(console.error).mock.calls[0][0])
    expect(line).toBe(`❌ index.md:2: ${url}: Request to this URL failed`)
    expect(line.split(url)).toHaveLength(2)
    expect(console.log).toHaveBeenCalledWith('Successful links: 0; checked files: 1.')
    expect(process.exitCode).toBe(1)
  })

  it('reports an outage once at the first skipped link and exits nonzero', async () => {
    const ok = 'https://example.com/ok'
    const first = 'https://example.com/first'
    const second = 'https://example.com/second'
    localMock.mockResolvedValue({
      ...localContext,
      diagnostics: [],
      internalSuccessCount: 0,
      checkedFiles: 1,
      externalLinks: [
        { source: 'index.md', line: 1, destination: ok },
        { source: 'index.md', line: 3, destination: first },
        { source: 'index.md', line: 6, destination: second }
      ]
    })
    externalMock.mockResolvedValue({
      outcomes: [
        { url: ok, kind: 'ok', status: 200 },
        { url: first, kind: 'skipped' },
        { url: second, kind: 'skipped' }
      ],
      connectivityError: 'connectivity probe failed'
    })

    await testCommand('/content')

    expect(vi.mocked(console.error).mock.calls).toEqual([
      [`❌ index.md:3: ${first}: connectivity probe failed`]
    ])
    expect(console.log).toHaveBeenCalledWith('Successful links: 1; checked files: 1.')
    expect(process.exitCode).toBe(1)
  })

  it('prints progress, warning, and summary in order for warning-only validation', async () => {
    const events: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      events.push(`write:${String(chunk)}`)
      return true
    })
    vi.mocked(console.warn).mockImplementation((message: unknown) => { events.push(`warn:${String(message)}`) })
    vi.mocked(console.log).mockImplementation((message: unknown) => { events.push(`log:${String(message)}`) })
    vi.mocked(console.error).mockImplementation((message: unknown) => { events.push(`error:${String(message)}`) })
    localMock.mockImplementation(async (_dir, onFileChecked) => {
      onFileChecked?.('index.md', false, 0)
      return {
        ...localContext,
        diagnostics: [{
          level: 'warning',
          source: 'index.md',
          line: 4,
          destination: 'guide.md',
          message: 'Target exists only as a draft.'
        }],
        internalSuccessCount: 0,
        checkedFiles: 1,
        externalLinks: []
      }
    })
    externalMock.mockResolvedValue({ outcomes: [] })
    const exitCode = process.exitCode

    await testCommand('/content')

    expect(events).toEqual([
      'write:.',
      'write:\n',
      'warn:⚠️ index.md:4: guide.md: Target exists only as a draft.',
      'log:Successful links: 0; checked files: 1.'
    ])
    expect(console.error).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(exitCode)
  })

  it('prints local warnings without changing a zero exit code', async () => {
    localMock.mockResolvedValue({
      ...localContext,
      diagnostics: [{
        level: 'warning',
        source: 'index.md',
        line: 4,
        destination: 'guide.md',
        message: 'Target exists only as a draft.'
      }],
      internalSuccessCount: 0,
      checkedFiles: 1,
      externalLinks: []
    })
    externalMock.mockResolvedValue({ outcomes: [] })

    await testCommand('/content')

    expect(console.warn).toHaveBeenCalledOnce()
    expect(console.warn).toHaveBeenCalledWith('⚠️ index.md:4: guide.md: Target exists only as a draft.')
    expect(console.error).not.toHaveBeenCalled()
    expect(console.log).toHaveBeenCalledWith('Successful links: 0; checked files: 1.')
    expect(process.exitCode).toBe(0)
  })

  it('prints local errors and exits nonzero', async () => {
    localMock.mockResolvedValue({
      ...localContext,
      diagnostics: [{
        level: 'error',
        source: 'index.md',
        line: 2,
        destination: 'missing.md',
        message: 'Target does not match a published Markdown route.'
      }],
      internalSuccessCount: 0,
      checkedFiles: 1,
      externalLinks: []
    })
    externalMock.mockResolvedValue({ outcomes: [] })

    await testCommand('/content')

    expect(console.error).toHaveBeenCalledWith('❌ index.md:2: missing.md: Target does not match a published Markdown route.')
    expect(console.warn).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(1)
  })
})
