import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const draftReads = vi.hoisted(() => [] as string[])
const readControl = vi.hoisted(() => ({
  blocked: '',
  unread: '',
  started: undefined as (() => void) | undefined,
  release: undefined as Promise<void> | undefined
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readFile: (...args: Parameters<typeof actual.readFile>): ReturnType<typeof actual.readFile> => {
      const file = args[0]
      if (typeof file === 'string' && file.endsWith('.draft.md')) {
        draftReads.push(file)
        throw new Error('Draft content must not be read')
      }
      if (file === readControl.unread) return Promise.reject(new Error('Read blocked'))
      if (file === readControl.blocked && readControl.release) {
        readControl.started?.()
        return readControl.release.then(() => actual.readFile(...args)) as ReturnType<typeof actual.readFile>
      }
      return actual.readFile(...args)
    }
  }
})

import { testCommand } from './test.js'

let directory: string
let previousExitCode: typeof process.exitCode
let output: string[]
let events: string[]

async function fixture(file: string, content: string): Promise<void> {
  const target = path.join(directory, file)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, content, 'utf8')
}

async function validate(): Promise<string> {
  await testCommand(directory)
  return output.join('\n')
}

describe('mdsite test integration', () => {
  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'mdsite-test-'))
    previousExitCode = process.exitCode
    process.exitCode = 0
    draftReads.length = 0
    output = []
    events = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      events.push(`write:${String(chunk)}`)
      return true
    })
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { output.push(args.join(' ')); events.push(`log:${args.join(' ')}`) })
    vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { output.push(args.join(' ')); events.push(`warn:${args.join(' ')}`) })
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { output.push(args.join(' ')); events.push(`error:${args.join(' ')}`) })
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network disabled in test')))
  })

  afterEach(async () => {
    process.exitCode = previousExitCode
    readControl.blocked = ''
    readControl.unread = ''
    readControl.started = undefined
    readControl.release = undefined
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    await rm(directory, { recursive: true, force: true })
  })

  it('prints a completed file dot before a later Markdown read finishes', async () => {
    await fixture('mdsite.yml', '{}\n')
    await fixture('a.md', '# First\n')
    await fixture('b.md', '# Second\n')
    let release = (): void => {}
    let started = (): void => {}
    const readStarted = new Promise<void>(resolve => { started = resolve })
    readControl.release = new Promise<void>(resolve => { release = resolve })
    readControl.started = started
    readControl.blocked = path.join(directory, 'b.md')

    const validation = testCommand(directory)
    try {
      await readStarted
      expect(events).toEqual(['write:.'])
    } finally {
      release()
      await validation
    }

    expect(events).toEqual([
      'write:.', 'write:.', 'write:\n',
      'log:Successful links: 0; checked files: 2.'
    ])
    expect(process.exitCode).toBe(0)
  })

  it('excludes unread and draft files and separates dots from local errors', async () => {
    await fixture('mdsite.yml', '{}\n')
    await fixture('a.md', '# First\n')
    await fixture('b.md', '# Second\n')
    await fixture('broken.md', '# Broken\n[Missing](missing.md)\n')
    await fixture('unread.md', '# Unread\n')
    await fixture('secret.draft.md', '# Draft\n')
    readControl.unread = path.join(directory, 'unread.md')

    await validate()

    expect(events).toEqual([
      'write:.', 'write:.', 'write:\n',
      'error:❌ broken.md:2: missing.md: Target does not match a published Markdown route.',
      'error:❌ unread.md:1: : Cannot read or parse Markdown: Error: Read blocked',
      'log:Successful links: 0; checked files: 3.'
    ])
    expect(draftReads).toEqual([])
    expect(process.exitCode).toBe(1)
  })

  it('prints no progress or extra newline when no files are validated', async () => {
    await fixture('mdsite.yml', '{}\n')
    await fixture('secret.draft.md', '# Draft\n')

    await validate()

    expect(events).toEqual(['log:Successful links: 0; checked files: 0.'])
    expect(draftReads).toEqual([])
    expect(process.exitCode).toBe(0)
  })

  it('separates a warning from its validated file dot with exactly one newline', async () => {
    await fixture('mdsite.yml', '{}\n')
    await fixture('index.md', '# Home\n[Draft](unpublished.md)\n')
    await fixture('unpublished.draft.md', '# Draft\n')

    await validate()

    expect(events).toEqual([
      'write:.', 'write:\n',
      'warn:⚠️ index.md:2: unpublished.md: Target exists only as a draft.',
      'log:Successful links: 0; checked files: 1.'
    ])
    expect(draftReads).toEqual([])
    expect(process.exitCode).toBe(0)
  })

  it('reports multiple local failures with source locations and a nonzero exit status', async () => {
    await fixture('mdsite.yml', 'site:\n  name: Fixture\nmenu: []\n')
    await fixture('index.md', '# Home\n[First](missing-one.md)\n\n[Second](missing-two.md)\n')

    const report = await validate()

    expect(events).toEqual([
      'error:❌ index.md:2: missing-one.md: Target does not match a published Markdown route.',
      'error:❌ index.md:4: missing-two.md: Target does not match a published Markdown route.',
      'log:Successful links: 0; checked files: 1.'
    ])
    expect(report).toContain('❌ index.md:2: missing-one.md: Target does not match a published Markdown route.')
    expect(report).toContain('❌ index.md:4: missing-two.md: Target does not match a published Markdown route.')
    expect(report).toMatch(/index\.md[^\n]*\b2\b/i)
    expect(report).toMatch(/index\.md[^\n]*\b4\b/i)
    expect(Number(process.exitCode)).not.toBe(0)
  })

  it('reports nested menu errors alongside Markdown errors and draft warnings', async () => {
    await fixture('mdsite.yml', [
      'site:',
      '  name: Fixture',
      'paths:',
      '  input: docs',
      'menu:',
      '  - guide:',
      '      - missing-child',
      '      - draft-child',
      '  - Missing: absent',
      ''
    ].join('\n'))
    await fixture('docs/index.md', '# Home\n[Missing](missing-page.md)\n')
    await fixture('docs/guide.md', '# Guide\n')
    await fixture('docs/guide/draft-child.draft.md', '# Draft\n')

    const report = await validate()

    expect(report).toContain('❌ docs/index.md:2: missing-page.md: Target does not match a published Markdown route.')
    expect(report).toContain('❌ mdsite.yml:7: missing-child: Target does not match a published Markdown route.')
    expect(report).toContain('⚠️ mdsite.yml:8: draft-child: Target exists only as a draft.')
    expect(report).toContain('❌ mdsite.yml:9: absent: Target does not match a published Markdown route.')
    expect(output.filter(line => line.startsWith('❌ ') || line.startsWith('⚠️ '))).toHaveLength(4)
    expect(draftReads).toEqual([])
    expect(Number(process.exitCode)).not.toBe(0)
  })

  it('reports draft-only Markdown and menu targets as warnings without failing', async () => {
    await fixture('mdsite.yml', 'site:\n  name: Fixture\nmenu:\n  - unpublished\n')
    await fixture('index.md', '# Home\n[Draft](unpublished.md)\n[Explicit](unpublished.draft.md)\n')
    await fixture('unpublished.draft.md', '# Draft\n[Hidden](missing.md)\n')

    const report = await validate()

    expect(events).toEqual([
      'write:.', 'write:\n',
      'warn:⚠️ index.md:2: unpublished.md: Target exists only as a draft.',
      'warn:⚠️ index.md:3: unpublished.draft.md: Target exists only as a draft.',
      'warn:⚠️ mdsite.yml:4: unpublished: Target exists only as a draft.',
      'log:Successful links: 0; checked files: 1.'
    ])
    expect(output).toHaveLength(4)
    expect(output).toContain('⚠️ index.md:2: unpublished.md: Target exists only as a draft.')
    expect(output).toContain('⚠️ index.md:3: unpublished.draft.md: Target exists only as a draft.')
    expect(output).toContain('⚠️ mdsite.yml:4: unpublished: Target exists only as a draft.')
    expect(output).toContain('Successful links: 0; checked files: 1.')
    expect(report).not.toContain('❌')
    expect(report).not.toContain('missing.md')
    expect(draftReads).toEqual([])
    expect(Number(process.exitCode)).toBe(0)
    expect(report).toMatch(/successful links:\s*0\b/i)
    expect(report).toMatch(/checked files:\s*1\b/i)
  })

  it('counts successful link occurrences and checked published files without individual successes', async () => {
    await fixture('mdsite.yml', 'site:\n  name: Fixture\nmenu:\n  - published\n')
    await fixture('index.md', '# Home\n[Published](published.md)\n[Again](published.md)\n')
    await fixture('published.md', '# Published\n')
    await fixture('secret.draft.md', '# Draft\n[Broken](draft-only-missing.md)\n')

    const report = await validate()

    expect(events).toEqual([
      'write:.', 'write:.', 'write:\n',
      'log:Successful links: 3; checked files: 2.'
    ])
    expect(draftReads).toEqual([])
    expect(report).not.toContain('draft-only-missing')
    expect(report).not.toContain('published.md')
    expect(report).not.toContain('published')
    expect(Number(process.exitCode)).toBe(0)
    expect(report).toMatch(/successful links:\s*3\b/i)
    expect(report).toMatch(/checked files:\s*2\b/i)
  })
})
