import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

const source = fileURLToPath(new URL('../scripts/release-version.ts', import.meta.url))
const directories: string[] = []

function fixture(gitOutput: string): { root: string; env: NodeJS.ProcessEnv } {
  const root = mkdtempSync(path.join(tmpdir(), 'mdsite-release-'))
  directories.push(root)
  mkdirSync(path.join(root, 'scripts'))
  mkdirSync(path.join(root, 'bin'))
  copyFileSync(source, path.join(root, 'scripts', 'release-version.ts'))
  writeFileSync(path.join(root, 'bin', 'git'), `#!/bin/sh\nprintf '%s\\n' '${gitOutput}'\n`)
  chmodSync(path.join(root, 'bin', 'git'), 0o755)
  return { root, env: { ...process.env, PATH: path.join(root, 'bin') } }
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('release version preflight', () => {
  it('rejects invalid arguments before invoking git', () => {
    const { root, env } = fixture('unexpected')
    const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'release-version.ts'), 'invalid'], { env, encoding: 'utf8' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Usage: npm run release:version')
  })

  it('rejects dirty working trees before changing versions', () => {
    const { root, env } = fixture(' M package.json')
    const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'release-version.ts'), 'patch'], { env, encoding: 'utf8' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('working tree and submodule must be clean')
  })
})
