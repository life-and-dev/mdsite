import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { testCommand } from './test.js'

let directory: string
let previousExitCode: typeof process.exitCode
let logs: string[]
let warnings: string[]
let errors: string[]
let unexpectedRequests: string[]
let responses: Map<string, number | Error>

async function fixture(file: string, content: string): Promise<void> {
  const target = path.join(directory, file)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, content, 'utf8')
}

function deferred<T>(): { promise: Promise<T>, resolve: (value: T) => void, reject: (reason: Error) => void } {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

describe('mdsite test external links integration', () => {
  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'mdsite-external-test-'))
    previousExitCode = process.exitCode
    process.exitCode = 0
    logs = []
    warnings = []
    errors = []
    unexpectedRequests = []
    responses = new Map()
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { logs.push(args.join(' ')) })
    vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { warnings.push(args.join(' ')) })
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { errors.push(args.join(' ')) })
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = String(input)
      const response = responses.get(url)
      if (response === undefined || init?.method !== 'GET') {
        unexpectedRequests.push(`${init?.method ?? 'undefined'} ${url}`)
        throw new Error(`Unexpected fetch: ${url}`)
      }
      if (response instanceof Error) throw response
      return new Response(null, { status: response })
    }))
    await fixture('mdsite.yml', 'site:\n  name: Fixture\nmenu: []\n')
  })

  afterEach(async () => {
    process.exitCode = previousExitCode
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    await rm(directory, { recursive: true, force: true })
    expect(unexpectedRequests).toEqual([])
  })

  it('counts repeated successful occurrences while requesting each exact URL once', async () => {
    responses.set('https://example.test/ok', 200)
    responses.set('https://example.test/ok?variant=1', 204)
    await fixture('index.md', '# Home\n[One](https://example.test/ok)\n[Again](https://example.test/ok)\n[Other](https://example.test/ok?variant=1)\n')

    await testCommand(directory)

    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      'https://example.test/ok',
      'https://example.test/ok?variant=1'
    ])
    expect(logs).toEqual(['Successful links: 3; checked files: 1.'])
    expect(errors).toEqual([])
    expect(warnings).toEqual([])
    expect(process.exitCode).toBe(0)
  })

  it('reports each 403 and 404 occurrence with source and line while deduplicating requests', async () => {
    responses.set('https://example.test/private', 403)
    responses.set('https://example.test/missing', 404)
    await fixture('index.md', '# Home\n[Private](https://example.test/private)\n[Missing](https://example.test/missing)\n[Again](https://example.test/missing)\n')

    await testCommand(directory)

    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2)
    expect(errors).toEqual([
      '❌ index.md:2: https://example.test/private: HTTP 403',
      '❌ index.md:3: https://example.test/missing: HTTP 404',
      '❌ index.md:4: https://example.test/missing: HTTP 404'
    ])
    expect(errors[0].split('https://example.test/private')).toHaveLength(2)
    expect(errors[1].split('https://example.test/missing')).toHaveLength(2)
    expect(errors[2].split('https://example.test/missing')).toHaveLength(2)
    expect(errors.every((error) => !error.includes('for this URL'))).toBe(true)
    expect(logs).toEqual(['Successful links: 0; checked files: 1.'])
    expect(warnings).toEqual([])
    expect(process.exitCode).toBe(1)
  })

  it('reports one outage, skips later external checks, and preserves local diagnostics', async () => {
    responses.set('https://example.test/offline', new Error('target offline'))
    responses.set('http://connectivitycheck.gstatic.com/generate_204', new Error('probe offline'))
    await fixture('index.md', '# Home\n[Offline](https://example.test/offline)\n[Later](https://example.test/later)\n[Missing](missing.md)\n[Draft](unpublished.md)\n')
    await fixture('unpublished.draft.md', '# Unpublished\n')

    await testCommand(directory)

    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      'https://example.test/offline',
      'http://connectivitycheck.gstatic.com/generate_204'
    ])
    expect(errors).toHaveLength(2)
    expect(errors[0]).toBe('❌ index.md:4: missing.md: Target does not match a published Markdown route.')
    expect(errors[1]).toBe('❌ index.md:2: https://example.test/offline: Request to this URL failed: target offline; connectivity probe http://connectivitycheck.gstatic.com/generate_204 also failed: probe offline')
    expect(errors[1].split('https://example.test/offline')).toHaveLength(2)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toBe('⚠️ index.md:5: unpublished.md: Target exists only as a draft.')
    expect(logs).toEqual(['Successful links: 0; checked files: 1.'])
    expect(process.exitCode).toBe(1)
  })

  it('reports a network failure and continues when the connectivity probe responds', async () => {
    responses.set('https://example.test/offline', new Error('target offline'))
    responses.set('http://connectivitycheck.gstatic.com/generate_204', 503)
    responses.set('https://example.test/ok', 200)
    await fixture('index.md', '# Home\n[Offline](https://example.test/offline)\n[OK](https://example.test/ok)\n')

    await testCommand(directory)

    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      'https://example.test/offline',
      'http://connectivitycheck.gstatic.com/generate_204',
      'https://example.test/ok'
    ])
    expect(errors).toEqual([
      '❌ index.md:2: https://example.test/offline: Request to this URL failed: target offline'
    ])
    expect(errors[0].split('https://example.test/offline')).toHaveLength(2)
    expect(logs).toEqual(['Successful links: 1; checked files: 1.'])
    expect(warnings).toEqual([])
    expect(process.exitCode).toBe(1)
  })

  it('streams dots only after each file completes, including cached links and warnings', async () => {
    const shared = deferred<Response>()
    const sharedStarted = deferred<void>()
    const slow = deferred<Response>()
    const slowStarted = deferred<void>()
    const output: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk): boolean => { output.push(String(chunk)); return true })
    vi.mocked(console.log).mockImplementation((...args: unknown[]) => { output.push(`log:${args.join(' ')}`) })
    vi.mocked(console.warn).mockImplementation((...args: unknown[]) => { output.push(`warn:${args.join(' ')}`) })
    vi.mocked(console.error).mockImplementation((...args: unknown[]) => { output.push(`error:${args.join(' ')}`) })
    vi.mocked(fetch).mockImplementation(async (input): Promise<Response> => {
      const url = String(input)
      if (url === 'https://example.test/shared') {
        sharedStarted.resolve()
        return shared.promise
      }
      if (url === 'https://example.test/slow') {
        slowStarted.resolve()
        return slow.promise
      }
      unexpectedRequests.push(url)
      throw new Error(`Unexpected fetch: ${url}`)
    })
    await fixture('a.md', '# A\n[One](https://example.test/shared)\n[Again](https://example.test/shared)\n')
    await fixture('b.md', '# B\n[Shared](https://example.test/shared)\n[Slow](https://example.test/slow)\n')
    await fixture('c.md', '# C\n[Draft](unpublished.md)\n')
    await fixture('d.md', '# D\n[Missing](missing.md)\n')
    await fixture('e.md', '# E\n')
    await fixture('unpublished.draft.md', '# Unpublished\n')

    const pending = testCommand(directory)
    await sharedStarted.promise
    expect(output).toEqual(['.', '.'])
    shared.resolve(new Response(null, { status: 200 }))
    await slowStarted.promise
    expect(output).toEqual(['.', '.', '.'])
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      'https://example.test/shared', 'https://example.test/slow'
    ])
    slow.resolve(new Response(null, { status: 204 }))
    await pending

    expect(output.slice(0, 5)).toEqual(['.', '.', '.', '.', '\n'])
    expect(output.filter((entry) => entry === '.')).toHaveLength(4)
    expect(output.some((entry) => entry.startsWith('warn:⚠️ c.md:'))).toBe(true)
    expect(output.some((entry) => entry.startsWith('error:❌ d.md:'))).toBe(true)
    expect(output.at(-1)).toBe('log:Successful links: 4; checked files: 5.')
    expect(process.exitCode).toBe(1)
  })

  it('does not print dots for failed or connectivity-skipped files', async () => {
    const probe = deferred<Response>()
    const probeStarted = deferred<void>()
    const output: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk): boolean => { output.push(String(chunk)); return true })
    vi.mocked(console.log).mockImplementation((...args: unknown[]) => { output.push(`log:${args.join(' ')}`) })
    vi.mocked(console.error).mockImplementation((...args: unknown[]) => { output.push(`error:${args.join(' ')}`) })
    vi.mocked(fetch).mockImplementation(async (input): Promise<Response> => {
      const url = String(input)
      if (url === 'https://example.test/ok') return new Response(null, { status: 200 })
      if (url === 'https://example.test/offline') throw new Error('target offline')
      if (url === 'http://connectivitycheck.gstatic.com/generate_204') {
        probeStarted.resolve()
        return probe.promise
      }
      unexpectedRequests.push(url)
      throw new Error(`Unexpected fetch: ${url}`)
    })
    await fixture('a.md', '# A\n[OK](https://example.test/ok)\n')
    await fixture('b.md', '# B\n[Offline](https://example.test/offline)\n')
    await fixture('c.md', '# C\n[Cached](https://example.test/ok)\n')
    await fixture('d.md', '# D\n[Later](https://example.test/later)\n')

    const pending = testCommand(directory)
    await probeStarted.promise
    expect(output).toEqual(['.'])
    probe.reject(new Error('probe offline'))
    await pending

    expect(output[0]).toBe('.')
    expect(output[1]).toBe('\n')
    expect(output[2]).toContain('error:❌ b.md:2:')
    expect(output[3]).toBe('log:Successful links: 1; checked files: 4.')
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(3)
    expect(process.exitCode).toBe(1)
  })

  it('preserves a completed dot before an outage diagnostic without blank lines', async () => {
    const probe = deferred<Response>()
    const probeStarted = deferred<void>()
    const output: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk): boolean => { output.push(String(chunk)); return true })
    vi.mocked(console.log).mockImplementation((...args: unknown[]) => { output.push(`${args.join(' ')}\n`) })
    vi.mocked(console.warn).mockImplementation((...args: unknown[]) => { output.push(`${args.join(' ')}\n`) })
    vi.mocked(console.error).mockImplementation((...args: unknown[]) => { output.push(`${args.join(' ')}\n`) })
    vi.mocked(fetch).mockImplementation(async (input): Promise<Response> => {
      const url = String(input)
      if (url === 'https://example.test/ok') return new Response(null, { status: 200 })
      if (url === 'https://example.test/offline') throw new Error('target offline')
      if (url === 'http://connectivitycheck.gstatic.com/generate_204') {
        probeStarted.resolve()
        return probe.promise
      }
      unexpectedRequests.push(url)
      throw new Error(`Unexpected fetch: ${url}`)
    })
    await fixture('a.md', '# A\n[OK](https://example.test/ok)\n')
    await fixture('b.md', '# B\n[Offline](https://example.test/offline)\n')
    await fixture('c.md', '# C\n[Later](https://example.test/later)\n')
    await fixture('d.md', '# D\n[Cached](https://example.test/ok)\n')

    const pending = testCommand(directory)
    await probeStarted.promise
    expect(output.join('')).toBe('.')
    probe.reject(new Error('probe offline'))
    await pending

    expect(output.join('')).toBe(
      '.\n❌ b.md:2: https://example.test/offline: Request to this URL failed: target offline; connectivity probe http://connectivitycheck.gstatic.com/generate_204 also failed: probe offline\n'
      + 'Successful links: 1; checked files: 4.\n'
    )
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      'https://example.test/ok',
      'https://example.test/offline',
      'http://connectivitycheck.gstatic.com/generate_204'
    ])
    expect(process.exitCode).toBe(1)
  })

  it('keeps HTTP-failed files dotless while successful files finish', async () => {
    const slow = deferred<Response>()
    const started = deferred<void>()
    const output: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk): boolean => { output.push(String(chunk)); return true })
    vi.mocked(console.log).mockImplementation((...args: unknown[]) => { output.push(`log:${args.join(' ')}`) })
    vi.mocked(console.error).mockImplementation((...args: unknown[]) => { output.push(`error:${args.join(' ')}`) })
    vi.mocked(fetch).mockImplementation(async (input): Promise<Response> => {
      if (String(input) === 'https://example.test/missing') return new Response(null, { status: 404 })
      if (String(input) === 'https://example.test/slow') {
        started.resolve()
        return slow.promise
      }
      unexpectedRequests.push(String(input))
      throw new Error(`Unexpected fetch: ${String(input)}`)
    })
    await fixture('a.md', '# A\n[Missing](https://example.test/missing)\n[Slow](https://example.test/slow)\n')
    await fixture('b.md', '# B\n[Missing](https://example.test/missing)\n')
    await fixture('c.md', '# C\n[Slow](https://example.test/slow)\n')

    const pending = testCommand(directory)
    await started.promise
    expect(output).toEqual([])
    slow.resolve(new Response(null, { status: 200 }))
    await pending

    expect(output.slice(0, 2)).toEqual(['.', '\n'])
    expect(output.filter((entry) => entry.startsWith('error:❌'))).toHaveLength(2)
    expect(output.at(-1)).toBe('log:Successful links: 2; checked files: 3.')
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2)
    expect(process.exitCode).toBe(1)
  })
})
