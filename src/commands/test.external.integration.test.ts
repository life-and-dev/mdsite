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
})
