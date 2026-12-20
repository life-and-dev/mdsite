import * as fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createExternalLinkCache } from './external-cache.js'

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    openSync: vi.fn(actual.openSync),
    renameSync: vi.fn(actual.renameSync)
  }
})

const url = 'https://example.test/page'
const document = 'guide.md'
const content = 'private document content'
let root: string
let configDir: string
let buildDir: string
let outputDir: string
let cachePath: string

function cache(): ReturnType<typeof createExternalLinkCache> {
  return createExternalLinkCache({ configDir, buildDir, outputDir })
}

function symlinkOrSkip(target: string, link: string, type: fs.symlink.Type, skip: () => void): void {
  try {
    fs.symlinkSync(target, link, type)
  } catch (error) {
    if (error instanceof Error && 'code' in error && ['EPERM', 'EACCES', 'ENOSYS', 'EOPNOTSUPP'].includes(String(error.code))) {
      skip()
      return
    }
    throw error
  }
}

describe('external link cache', () => {
  beforeEach((): void => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'mdsite-cache-test-'))
    configDir = path.join(root, 'site')
    buildDir = path.join(configDir, '.mdsite')
    outputDir = path.join(configDir, '.output')
    cachePath = path.join(buildDir, 'external-link-cache.json')
    fs.mkdirSync(configDir)
  })

  afterEach((): void => {
    vi.mocked(fs.openSync).mockReset().mockImplementation(originalOpenSync)
    vi.mocked(fs.renameSync).mockReset().mockImplementation(originalRenameSync)
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('persists successful boundary statuses across instances without storing document content', () => {
    const first = cache()
    first.set(document, content, url, 200)
    first.set(document, content, `${url}/other`, 299)
    expect(cache().get(document, content, url)).toBe(200)
    expect(cache().get(document, content, `${url}/other`)).toBe(299)
    expect(fs.readFileSync(cachePath, 'utf8')).not.toContain(content)
  })

  it('requires the same document, exact content and exact URL', () => {
    cache().set(document, content, url, 204)
    const second = cache()
    expect(second.get('other.md', content, url)).toBeUndefined()
    expect(second.get(document, `${content}\n`, url)).toBeUndefined()
    expect(second.get(document, content, `${url}/`)).toBeUndefined()
    expect(second.get(document, content, url)).toBe(204)
  })

  it('separates config directories sharing one build directory', () => {
    buildDir = path.join(root, 'shared-build')
    cache().set(document, content, url, 200)
    const otherConfig = path.join(root, 'other-site')
    fs.mkdirSync(otherConfig)
    const other = createExternalLinkCache({ configDir: otherConfig, buildDir, outputDir: path.join(otherConfig, '.output') })
    expect(other.get(document, content, url)).toBeUndefined()
    other.set(document, content, url, 299)
    expect(cache().get(document, content, url)).toBe(200)
    expect(other.get(document, content, url)).toBe(299)
  })

  it('persists with the default relative .mdsite build path', () => {
    const options = { configDir, buildDir: '.mdsite', outputDir: '.output' }
    createExternalLinkCache(options).set(document, content, url, 200)
    expect(fs.existsSync(cachePath)).toBe(true)
    expect(createExternalLinkCache(options).get(document, content, url)).toBe(200)
  })

  it('preserves sequential writes from separate instances', () => {
    const first = cache()
    const second = cache()
    first.set(document, content, url, 200)
    second.set('second.md', content, url, 299)
    expect(cache().get(document, content, url)).toBe(200)
    expect(cache().get('second.md', content, url)).toBe(299)
  })

  it('avoids false hits when writes overlap', () => {
    const first = cache()
    const second = cache()
    first.set('base.md', content, url, 200)
    vi.mocked(fs.renameSync).mockImplementationOnce((source, destination) => {
      second.set('second.md', content, url, 202)
      originalRenameSync(source, destination)
    })
    first.set('first.md', content, url, 201)
    const result = cache()
    expect(vi.mocked(fs.renameSync)).toHaveBeenCalled()
    expect(result.get('base.md', content, url)).toBe(200)
    expect(result.get('first.md', content, url) === 201 || result.get('second.md', content, url) === 202).toBe(true)
    expect([undefined, 201]).toContain(result.get('first.md', content, url))
    expect([undefined, 202]).toContain(result.get('second.md', content, url))
    expect(result.get('third.md', content, url)).toBeUndefined()
    expect(result.get('first.md', `${content}!`, url)).toBeUndefined()
    expect(result.get('second.md', content, `${url}/other`)).toBeUndefined()
  })

  it.each([199, 300, 200.5, NaN, Infinity, 0, 404, 500])('does not cache invalid status %s', (status) => {
    cache().set(document, content, url, status)
    expect(cache().get(document, content, url)).toBeUndefined()
    expect(fs.existsSync(cachePath)).toBe(false)
  })

  it('does not cache absent or nonnumeric failed and skipped status equivalents', () => {
    for (const status of [undefined, null, 'skipped', 'network-error']) {
      cache().set(document, content, url, status as unknown as number)
      expect(cache().get(document, content, url)).toBeUndefined()
    }
    expect(fs.existsSync(cachePath)).toBe(false)
  })

  it('distinguishes empty, Unicode and ambiguously concatenated fields', () => {
    const entries: Array<[string, string, string, number]> = [
      ['', '', '', 200],
      ['a', 'bc', 'd', 201],
      ['a', 'b', 'cd', 202],
      ['文档.md', '雪😀', 'https://example.test/雪', 203],
      ['文档.md', '雪�', 'https://example.test/雪', 204],
      ['文档.md', '\ud800', url, 205],
      ['文档.md', '\ud801', url, 206]
    ]
    for (const [doc, text, link, status] of entries) cache().set(doc, text, link, status)
    for (const [doc, text, link, status] of entries) expect(cache().get(doc, text, link)).toBe(status)
    expect(cache().get('', '', 'x')).toBeUndefined()
  })

  it.each([
    '{',
    'null',
    '[]',
    '{"schemaVersion":2,"entries":{}}',
    '{"schemaVersion":1,"entries":[]}',
    '{"schemaVersion":1,"entries":{"bad":200}}'
  ])('safely misses malformed cache %s', (raw) => {
    fs.mkdirSync(buildDir)
    fs.writeFileSync(cachePath, raw)
    expect(cache().get(document, content, url)).toBeUndefined()
    expect(() => cache().set(document, content, url, 200)).not.toThrow()
    expect(cache().get(document, content, url)).toBeUndefined()
  })

  it.each([199, 300, 200.5, '200', null])('rejects a persisted invalid status %s', (status) => {
    cache().set(document, content, url, 200)
    const saved = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as { entries: Record<string, unknown> }
    saved.entries[Object.keys(saved.entries)[0]] = status
    fs.writeFileSync(cachePath, JSON.stringify(saved))
    expect(cache().get(document, content, url)).toBeUndefined()
  })

  it('fails open without false hits when cache reads are inaccessible', () => {
    cache().set(document, content, url, 200)
    vi.mocked(fs.openSync).mockImplementationOnce(() => { throw new Error('access denied') })
    expect(cache().get(document, content, url)).toBeUndefined()
    vi.mocked(fs.openSync).mockImplementationOnce(() => { throw new Error('access denied') })
    expect(() => cache().set(document, content, `${url}/new`, 201)).not.toThrow()
    expect(cache().get(document, content, `${url}/new`)).toBeUndefined()
    expect(cache().get(document, content, url)).toBe(200)
  })

  it('fails open when a new cache cannot be written', () => {
    vi.mocked(fs.openSync).mockImplementationOnce(() => { throw new Error('read-only filesystem') })
    expect(() => cache().set(document, content, url, 200)).not.toThrow()
    expect(cache().get(document, content, url)).toBeUndefined()
    expect(fs.existsSync(cachePath)).toBe(false)
  })

  it.each(['equal', 'ancestor', 'output', 'under-output'])('refuses unsafe build directory: %s', (location) => {
    buildDir = location === 'equal' ? configDir
      : location === 'ancestor' ? root
        : location === 'output' ? outputDir : path.join(outputDir, 'nested')
    cachePath = path.join(buildDir, 'external-link-cache.json')
    cache().set(document, content, url, 200)
    expect(cache().get(document, content, url)).toBeUndefined()
    expect(fs.existsSync(cachePath)).toBe(false)
  })

  it('refuses a build directory symlinked under output', (context) => {
    fs.mkdirSync(outputDir)
    symlinkOrSkip(outputDir, path.join(root, 'output-alias'), 'dir', () => context.skip())
    buildDir = path.join(root, 'output-alias', 'nested')
    cache().set(document, content, url, 200)
    expect(cache().get(document, content, url)).toBeUndefined()
    expect(fs.existsSync(path.join(outputDir, 'nested', 'external-link-cache.json'))).toBe(false)
  })

  it('never reads or replaces a symlink cache file', (context) => {
    cache().set(document, content, url, 200)
    const target = path.join(root, 'target.json')
    fs.renameSync(cachePath, target)
    const original = fs.readFileSync(target, 'utf8')
    symlinkOrSkip(target, cachePath, 'file', () => context.skip())
    expect(cache().get(document, content, url)).toBeUndefined()
    cache().set(document, content, `${url}/new`, 201)
    expect(fs.lstatSync(cachePath).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(target, 'utf8')).toBe(original)
  })

  it('never replaces a dangling cache file symlink', (context) => {
    fs.mkdirSync(buildDir)
    const target = path.join(root, 'missing.json')
    symlinkOrSkip(target, cachePath, 'file', () => context.skip())
    expect(cache().get(document, content, url)).toBeUndefined()
    cache().set(document, content, url, 200)
    expect(fs.lstatSync(cachePath).isSymbolicLink()).toBe(true)
    expect(fs.existsSync(target)).toBe(false)
  })

  it('refuses a dangling build directory symlink', (context) => {
    const target = path.join(root, 'missing-build')
    symlinkOrSkip(target, buildDir, 'dir', () => context.skip())
    expect(cache().get(document, content, url)).toBeUndefined()
    cache().set(document, content, url, 200)
    expect(fs.lstatSync(buildDir).isSymbolicLink()).toBe(true)
    expect(fs.existsSync(target)).toBe(false)
  })

  it('atomically replaces the cache using a temporary file', () => {
    cache().set(document, content, url, 200)
    const before = fs.readFileSync(cachePath, 'utf8')
    vi.mocked(fs.renameSync).mockImplementationOnce((source, destination) => {
      expect(destination).toBe(cachePath)
      expect(path.dirname(String(source))).toBe(buildDir)
      expect(fs.readFileSync(cachePath, 'utf8')).toBe(before)
      expect(fs.existsSync(source)).toBe(true)
      originalRenameSync(source, destination)
    })
    cache().set(document, content, `${url}/new`, 201)
    expect(cache().get(document, content, url)).toBe(200)
    expect(cache().get(document, content, `${url}/new`)).toBe(201)
    expect(fs.readdirSync(buildDir)).toEqual(['external-link-cache.json'])
  })

  it('preserves the old cache and removes the temporary file when replacement fails', () => {
    cache().set(document, content, url, 200)
    const before = fs.readFileSync(cachePath, 'utf8')
    vi.mocked(fs.renameSync).mockImplementationOnce(() => { throw new Error('rename failed') })
    expect(() => cache().set(document, content, `${url}/new`, 201)).not.toThrow()
    expect(fs.readFileSync(cachePath, 'utf8')).toBe(before)
    expect(cache().get(document, content, url)).toBe(200)
    expect(cache().get(document, `${content} changed`, url)).toBeUndefined()
    expect(cache().get(document, content, `${url}/new`)).toBeUndefined()
    expect(fs.readdirSync(buildDir)).toEqual(['external-link-cache.json'])
  })
})

const originalOpenSync = vi.mocked(fs.openSync).getMockImplementation()!
const originalRenameSync = vi.mocked(fs.renameSync).getMockImplementation()!
