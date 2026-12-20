import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const draftReads = vi.hoisted(() => [] as string[])
const cacheWriteControl = vi.hoisted(() => ({ blocked: false, attempts: 0 }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>): ReturnType<typeof actual.openSync> => {
      if (cacheWriteControl.blocked && typeof args[0] === 'string' && args[0].includes('.external-link-cache.json.') && args[1] === 'wx') {
        cacheWriteControl.attempts++
        throw Object.assign(new Error('Cache write denied'), { code: 'EACCES' })
      }
      return actual.openSync(...args)
    }
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readFile: (...args: Parameters<typeof actual.readFile>): ReturnType<typeof actual.readFile> => {
      if (typeof args[0] === 'string' && args[0].endsWith('.draft.md')) {
        draftReads.push(args[0])
        throw new Error('Draft content must not be read')
      }
      return actual.readFile(...args)
    }
  }
})

import { testCommand } from './test.js'

let directory: string
let previousExitCode: typeof process.exitCode
let events: string[]
let responses: Map<string, number | Error>
let unexpected: string[]

async function fixture(file: string, content: string): Promise<void> {
  const target = path.join(directory, file)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, content, 'utf8')
}

async function run(): Promise<void> {
  events = []
  process.exitCode = 0
  vi.mocked(fetch).mockClear()
  await testCommand(directory)
}

describe('persistent external link cache integration', () => {
  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'mdsite-cache-integration-'))
    previousExitCode = process.exitCode
    responses = new Map()
    unexpected = []
    draftReads.length = 0
    cacheWriteControl.attempts = 0
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk): boolean => { events.push(String(chunk)); return true })
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { events.push(`log:${args.join(' ')}`) })
    vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { events.push(`warn:${args.join(' ')}`) })
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { events.push(`error:${args.join(' ')}`) })
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = String(input)
      const response = responses.get(url)
      if (response === undefined || init?.method !== 'GET') {
        unexpected.push(`${init?.method} ${url}`)
        throw new Error(`Unexpected fetch: ${url}`)
      }
      if (response instanceof Error) throw response
      return { status: response, body: null } as Response
    }))
    await fixture('mdsite.yml', 'site:\n  name: Fixture\nmenu: []\n')
  })

  afterEach(async () => {
    process.exitCode = previousExitCode
    cacheWriteControl.blocked = false
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    await rm(directory, { recursive: true, force: true })
    expect(unexpected).toEqual([])
    expect(draftReads).toEqual([])
  })

  it('persists successes and counts occurrences with one dot per file on a stale hit', async () => {
    responses.set('https://example.test/shared', 200)
    await fixture('a.md', '[One](https://example.test/shared)\n[Two](https://example.test/shared)\n')
    await fixture('b.md', '[Three](https://example.test/shared)\n')
    await run()
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1)
    expect(events).toEqual(['.', '.', '\n', 'log:Successful links: 3; checked files: 2.'])

    responses.set('https://example.test/shared', 404)
    await run()
    expect(vi.mocked(fetch)).not.toHaveBeenCalled()
    expect(events).toEqual(['.', '.', '\n', 'log:Successful links: 3; checked files: 2.'])
    expect(process.exitCode).toBe(0)
  })

  it('rechecks changed and new documents despite an earlier shared URL cache hit', async () => {
    responses.set('https://example.test/shared', 200)
    responses.set('https://example.test/new', 204)
    await fixture('a.md', '[A](https://example.test/shared)\n')
    await fixture('b.md', '[B](https://example.test/shared)\n')
    await run()
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1)

    await fixture('b.md', '[B](https://example.test/shared)\n\nChanged.\n')
    await fixture('c.md', '[C](https://example.test/shared)\n[New](https://example.test/new)\n')
    await run()
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      'https://example.test/shared', 'https://example.test/new'
    ])
    expect(events).toEqual(['.', '.', '.', '\n', 'log:Successful links: 4; checked files: 3.'])
    await run()
    expect(vi.mocked(fetch)).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(0)
  })

  it('fetches a shared URL for a new document after an unchanged document hits cache', async () => {
    responses.set('https://example.test/shared', 200)
    await fixture('a.md', '[A](https://example.test/shared)\n')
    await run()
    await fixture('b.md', '[B](https://example.test/shared)\n')
    responses.set('https://example.test/shared', 404)
    await run()
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1)
    expect(events).toEqual([
      '.', '\n',
      'error:❌ b.md:1: https://example.test/shared: HTTP 404',
      'log:Successful links: 1; checked files: 2.'
    ])
    expect(process.exitCode).toBe(1)
  })

  it('prints a cached file dot before a later external request finishes', async () => {
    responses.set('https://example.test/cached', 200)
    await fixture('a.md', '[Cached](https://example.test/cached)\n')
    await run()
    await fixture('b.md', '[Pending](https://example.test/pending)\n')
    let started = (): void => {}
    let release = (_response: Response): void => {}
    const requestStarted = new Promise<void>(resolve => { started = resolve })
    const pendingResponse = new Promise<Response>(resolve => { release = resolve })
    vi.mocked(fetch).mockImplementation(async (input): Promise<Response> => {
      if (String(input) === 'https://example.test/pending') {
        started()
        return pendingResponse
      }
      unexpected.push(String(input))
      throw new Error(`Unexpected fetch: ${String(input)}`)
    })
    const validation = run()
    try {
      await requestStarted
      expect(events).toEqual(['.'])
      expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1)
    } finally {
      release(new Response(null, { status: 200 }))
      await validation
    }
    expect(events).toEqual(['.', '.', '\n', 'log:Successful links: 2; checked files: 2.'])
    expect(process.exitCode).toBe(0)
  })

  it('rechecks failures on every run while deduplicating repeated occurrences', async () => {
    responses.set('https://example.test/missing', 404)
    await fixture('a.md', '[One](https://example.test/missing)\n[Two](https://example.test/missing)\n')
    await fixture('b.md', '[Three](https://example.test/missing)\n')
    for (let i = 0; i < 2; i++) {
      await run()
      expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1)
      expect(events).toEqual([
        'error:❌ a.md:1: https://example.test/missing: HTTP 404',
        'error:❌ a.md:2: https://example.test/missing: HTTP 404',
        'error:❌ b.md:1: https://example.test/missing: HTTP 404',
        'log:Successful links: 0; checked files: 2.'
      ])
      expect(process.exitCode).toBe(1)
    }
  })

  it('retries network failures and reports their source on every run', async () => {
    responses.set('https://example.test/offline', new Error('offline'))
    responses.set('http://connectivitycheck.gstatic.com/generate_204', 204)
    await fixture('a.md', '[Offline](https://example.test/offline)\n')
    for (let i = 0; i < 2; i++) {
      await run()
      expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
        'https://example.test/offline', 'http://connectivitycheck.gstatic.com/generate_204'
      ])
      expect(events).toEqual([
        'error:❌ a.md:1: https://example.test/offline: Request to this URL failed: offline',
        'log:Successful links: 0; checked files: 1.'
      ])
      expect(process.exitCode).toBe(1)
    }
  })

  it('invalidates menu cache using exact mdsite.yml content without invalidating Markdown', async () => {
    responses.set('https://example.test/shared', 200)
    await fixture('a.md', '[A](https://example.test/shared)\n')
    await fixture('mdsite.yml', 'site:\n  name: Fixture\nmenu:\n  - https://example.test/shared\n')
    await run()
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1)
    await run()
    expect(vi.mocked(fetch)).not.toHaveBeenCalled()
    expect(events).toEqual(['.', '\n', 'log:Successful links: 2; checked files: 1.'])

    await fixture('mdsite.yml', 'site:\n  name: Fixture\nmenu:\n  - https://example.test/shared\n# changed\n')
    await run()
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1)
    expect(events).toEqual(['.', '\n', 'log:Successful links: 2; checked files: 1.'])
    expect(process.exitCode).toBe(0)
  })

  it('preserves warning and error diagnostics and progress on cached runs without reading drafts', async () => {
    responses.set('https://example.test/ok', 200)
    await fixture('a.md', '[OK](https://example.test/ok)\n[Draft](unpublished.md)\n')
    await fixture('b.md', '[Missing](missing.md)\n')
    await fixture('unpublished.draft.md', 'never read')
    await run()
    await run()
    expect(vi.mocked(fetch)).not.toHaveBeenCalled()
    expect(events).toEqual([
      '.', '\n',
      'warn:⚠️ a.md:2: unpublished.md: Target exists only as a draft.',
      'error:❌ b.md:1: missing.md: Target does not match a published Markdown route.',
      'log:Successful links: 1; checked files: 2.'
    ])
    expect(process.exitCode).toBe(1)
  })

  it('reports a draft warning with its source and exits successfully on a cache hit', async () => {
    responses.set('https://example.test/ok', 200)
    await fixture('a.md', '[OK](https://example.test/ok)\n[Draft](unpublished.md)\n')
    await fixture('unpublished.draft.md', 'never read')
    await run()
    await run()
    expect(vi.mocked(fetch)).not.toHaveBeenCalled()
    expect(events).toEqual([
      '.', '\n',
      'warn:⚠️ a.md:2: unpublished.md: Target exists only as a draft.',
      'log:Successful links: 1; checked files: 1.'
    ])
    expect(process.exitCode).toBe(0)
  })

  it('uses a cached document during an outage and retries skipped documents later', async () => {
    responses.set('https://example.test/cached', 200)
    await fixture('b.md', '[Cached](https://example.test/cached)\n')
    await run()
    responses.set('https://example.test/offline', new Error('offline'))
    responses.set('http://connectivitycheck.gstatic.com/generate_204', new Error('probe offline'))
    responses.set('https://example.test/later', 200)
    await fixture('a.md', '[Offline](https://example.test/offline)\n')
    await fixture('c.md', '[Later](https://example.test/later)\n')
    await run()
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      'https://example.test/offline', 'http://connectivitycheck.gstatic.com/generate_204'
    ])
    expect(events).toEqual([
      '.', '\n',
      'error:❌ a.md:1: https://example.test/offline: Request to this URL failed: offline; connectivity probe http://connectivitycheck.gstatic.com/generate_204 also failed: probe offline',
      'log:Successful links: 1; checked files: 3.'
    ])
    expect(process.exitCode).toBe(1)
    responses.set('https://example.test/offline', 200)
    await run()
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      'https://example.test/offline', 'https://example.test/later'
    ])
    expect(process.exitCode).toBe(0)
  })

  it('counts persistent hits in a mixed document after an outage without completing its progress dot', async () => {
    responses.set('https://example.test/cached', 200)
    responses.set('https://example.test/missing', 404)
    await fixture('b.md', '[Cached](https://example.test/cached)\n[Missing](https://example.test/missing)\n')
    await fixture('c.md', '[Cached](https://example.test/cached)\n')
    await run()
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2)

    await fixture('a.md', '[Offline](https://example.test/offline)\n')
    responses.set('https://example.test/offline', new Error('offline'))
    responses.set('http://connectivitycheck.gstatic.com/generate_204', new Error('probe offline'))
    await run()
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      'https://example.test/offline', 'http://connectivitycheck.gstatic.com/generate_204'
    ])
    expect(events).toEqual([
      '.', '\n',
      'error:❌ a.md:1: https://example.test/offline: Request to this URL failed: offline; connectivity probe http://connectivitycheck.gstatic.com/generate_204 also failed: probe offline',
      'log:Successful links: 2; checked files: 3.'
    ])
    expect(process.exitCode).toBe(1)
  })

  it('keys menu-only links by the selected alternate menu document', async () => {
    const menu = '- https://example.test/menu\n'
    responses.set('https://example.test/menu', 200)
    await fixture('_menu.yml', menu)
    await run()
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1)
    expect(events).toEqual(['log:Successful links: 1; checked files: 0.'])

    await run()
    expect(vi.mocked(fetch)).not.toHaveBeenCalled()
    expect(events).toEqual(['log:Successful links: 1; checked files: 0.'])

    await rm(path.join(directory, '_menu.yml'))
    await fixture('_menu.yaml', menu)
    responses.set('https://example.test/menu', 404)
    await run()
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1)
    expect(events).toEqual([
      'error:❌ _menu.yaml:1: https://example.test/menu: HTTP 404',
      'log:Successful links: 0; checked files: 0.'
    ])
    expect(process.exitCode).toBe(1)
  })

  it('separates dots, a warning, and an error with exactly one newline each', async () => {
    vi.mocked(console.log).mockImplementation((...args: unknown[]) => { events.push(`${args.join(' ')}\n`) })
    vi.mocked(console.warn).mockImplementation((...args: unknown[]) => { events.push(`${args.join(' ')}\n`) })
    vi.mocked(console.error).mockImplementation((...args: unknown[]) => { events.push(`${args.join(' ')}\n`) })
    await fixture('a.md', '[Draft](unpublished.md)\n')
    await fixture('b.md', '[Missing](missing.md)\n')
    await fixture('c.md', '# Completed\n')
    await fixture('unpublished.draft.md', 'never read')
    await run()
    expect(events.join('')).toBe(
      '..\n⚠️ a.md:1: unpublished.md: Target exists only as a draft.\n'
      + '❌ b.md:1: missing.md: Target does not match a published Markdown route.\n'
      + 'Successful links: 0; checked files: 3.\n'
    )
    expect(vi.mocked(fetch)).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(1)
  })

  it.each(['corrupt', 'unwritable'])('falls back to fetching when cache is %s', async (fault) => {
    responses.set('https://example.test/ok', 200)
    await fixture('a.md', '[OK](https://example.test/ok)\n')
    if (fault === 'corrupt') {
      await fixture('.mdsite/external-link-cache.json', '{broken')
    } else {
      cacheWriteControl.blocked = true
    }
    for (let i = 0; i < 2; i++) {
      await run()
      expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1)
      expect(events).toEqual(['.', '\n', 'log:Successful links: 1; checked files: 1.'])
      expect(process.exitCode).toBe(0)
    }
    if (fault === 'unwritable') expect(cacheWriteControl.attempts).toBe(2)
  })

  it.each([
    [199, false], [200, true], [299, true], [300, false]
  ])('caches HTTP %i only when successful', async (status, cached) => {
    responses.set('https://example.test/status', status)
    await fixture('a.md', '[Status](https://example.test/status)\n')
    await run()
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1)
    expect(process.exitCode).toBe(cached ? 0 : 1)
    await run()
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(cached ? 0 : 1)
    expect(process.exitCode).toBe(cached ? 0 : 1)
    expect(events).toEqual(cached
      ? ['.', '\n', 'log:Successful links: 1; checked files: 1.']
      : [`error:❌ a.md:1: https://example.test/status: HTTP ${status}`, 'log:Successful links: 0; checked files: 1.'])
  })
})
