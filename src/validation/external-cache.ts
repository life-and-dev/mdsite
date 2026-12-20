import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fsyncSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export interface ExternalLinkCache {
  get(sourceDocument: string, content: string, url: string): number | undefined
  set(sourceDocument: string, content: string, url: string, status: number): void
}

const SCHEMA_VERSION = 1
const CACHE_NAME = 'external-link-cache.json'

function isSuccessStatus(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 200 && value <= 299
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

function canonicalPath(target: string): string {
  try {
    return realpathSync(target)
  } catch (error) {
    if (!isMissing(error)) throw error
    // A dangling symlink must not be treated as a missing directory.
    try {
      lstatSync(target)
    } catch (statError) {
      if (!isMissing(statError)) throw statError
      const parent = path.dirname(target)
      if (parent === target) throw error
      return path.join(canonicalPath(parent), path.basename(target))
    }
    throw error
  }
}

function isWithin(child: string, parent: string): boolean {
  const relative = path.relative(parent, child)
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

function safeBuildDir(configDir: string, buildDir: string, outputDir: string): boolean {
  const build = canonicalPath(buildDir)
  return !isWithin(canonicalPath(configDir), build) && !isWithin(build, canonicalPath(outputDir))
}

function cacheKey(configDir: string, sourceDocument: string, content: string, url: string): string {
  const hash = createHash('sha256')
  for (const value of [configDir, path.resolve(configDir, sourceDocument), content, url]) {
    const bytes = Buffer.from(value, 'utf16le')
    const length = Buffer.alloc(8)
    length.writeBigUInt64BE(BigInt(bytes.length))
    hash.update(length).update(bytes)
  }
  return hash.digest('hex')
}

function readEntries(cachePath: string): Map<string, number> | undefined {
  let fd: number | undefined
  try {
    fd = openSync(cachePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    if (!fstatSync(fd).isFile()) return undefined
    const value: unknown = JSON.parse(readFileSync(fd, 'utf8'))
    if (typeof value !== 'object' || value === null || Array.isArray(value) ||
        !('schemaVersion' in value) || value.schemaVersion !== SCHEMA_VERSION ||
        !('entries' in value) || typeof value.entries !== 'object' ||
        value.entries === null || Array.isArray(value.entries)) return undefined
    const entries = Object.entries(value.entries)
    if (!entries.every(([key, status]) => /^[a-f0-9]{64}$/.test(key) && isSuccessStatus(status))) return undefined
    return new Map(entries as [string, number][])
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd) } catch { /* Cache failures are ignored. */ }
    }
  }
}

function destinationMissing(cachePath: string): boolean {
  try {
    lstatSync(cachePath)
    return false
  } catch (error) {
    if (isMissing(error)) return true
    throw error
  }
}

export function createExternalLinkCache(options: { configDir: string; buildDir: string; outputDir: string }): ExternalLinkCache {
  const configDir = path.resolve(options.configDir)
  const buildDir = path.resolve(configDir, options.buildDir)
  const outputDir = path.resolve(configDir, options.outputDir)
  const cachePath = path.join(buildDir, CACHE_NAME)

  return {
    get(sourceDocument: string, content: string, url: string): number | undefined {
      try {
        if (!safeBuildDir(configDir, buildDir, outputDir) || lstatSync(cachePath).isSymbolicLink()) return undefined
        return readEntries(cachePath)?.get(cacheKey(configDir, sourceDocument, content, url))
      } catch {
        return undefined
      }
    },
    set(sourceDocument: string, content: string, url: string, status: number): void {
      if (!isSuccessStatus(status)) return
      let tempPath: string | undefined
      let fd: number | undefined
      try {
        if (!safeBuildDir(configDir, buildDir, outputDir)) return
        const missing = destinationMissing(cachePath)
        if (!missing && lstatSync(cachePath).isSymbolicLink()) return
        const entries = missing ? new Map<string, number>() : readEntries(cachePath)
        if (!entries) return
        entries.set(cacheKey(configDir, sourceDocument, content, url), status)
        mkdirSync(buildDir, { recursive: true })
        if (!safeBuildDir(configDir, buildDir, outputDir)) return
        tempPath = path.join(buildDir, `.${CACHE_NAME}.${process.pid}.${randomUUID()}.tmp`)
        fd = openSync(tempPath, 'wx')
        writeFileSync(fd, `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, entries: Object.fromEntries(entries) }, null, 2)}\n`, 'utf8')
        fsyncSync(fd)
        closeSync(fd)
        fd = undefined
        if (!safeBuildDir(configDir, buildDir, outputDir)) return
        if (!destinationMissing(cachePath) && (lstatSync(cachePath).isSymbolicLink() || !readEntries(cachePath))) return
        renameSync(tempPath, cachePath)
        tempPath = undefined
      } catch {
        // Cache failures must not affect link checks.
      } finally {
        if (fd !== undefined) {
          try { closeSync(fd) } catch { /* Cache failures are ignored. */ }
        }
        if (tempPath !== undefined) {
          try { unlinkSync(tempPath) } catch { /* Cache failures are ignored. */ }
        }
      }
    }
  }
}
