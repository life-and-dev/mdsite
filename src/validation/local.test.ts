import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { collectLocalValidation, normalizeMarkdownHref, resolveMenuPath, selectRouteSources, sourceFileToRoute } from './local.js'

const tempDirs: string[] = []

async function fixture(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mdsite-local-'))
  tempDirs.push(dir)
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, content)
  }
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('local validation', () => {
  it('resolves relative Markdown links and reports exact source lines, duplicates and external links', async () => {
    const dir = await fixture({
      'mdsite.yml': 'paths:\n  input: docs\n',
      'docs/index.md': '# Home\n',
      'docs/guide.md': '# Guide\n',
      'docs/nested/page.md': [
        '---',
        'description: "[ignored](frontmatter.md)"',
        '---',
        '[home](../index.md#top)',
        '[guide](../guide.md?view=full#part)',
        '[missing](missing.md)',
        '[again](missing.md)',
        '[Reference][Target]',
        '',
        '[target]: ../guide.md#section',
        '<https://example.com/a>',
        '[external](https://example.com/a)',
        '`[inline](inline.md)`',
        '```md',
        '[code](code.md)',
        '```',
        '[anchor](#local) [query](?q=1) [mail](mailto:a@example.com) [page](plain)',
        ''
      ].join('\n')
    })
    const result = await collectLocalValidation(dir)
    expect(result.checkedFiles).toBe(3)
    expect(result.internalSuccessCount).toBe(3)
    expect(result.diagnostics).toEqual([
      { source: 'docs/nested/page.md', line: 6, destination: 'missing.md', level: 'error', message: 'Target does not match a published Markdown route.' },
      { source: 'docs/nested/page.md', line: 7, destination: 'missing.md', level: 'error', message: 'Target does not match a published Markdown route.' }
    ])
    expect(result.externalLinks).toEqual([
      { source: 'docs/nested/page.md', line: 11, destination: 'https://example.com/a' },
      { source: 'docs/nested/page.md', line: 12, destination: 'https://example.com/a' }
    ])
  })

  it('prioritizes the config menu, resolves nested aliases and excludes footer and ignored entries', async () => {
    const dir = await fixture({
      'mdsite.yml': [
        'paths:',
        '  input: docs',
        '  ignore: [ignored.md]',
        'features:',
        '  footer:',
        '    - footer',
        'menu:',
        '  - guide: &children',
        '      - child',
        '      - Missing: absent',
        '  - other: *children',
        '  - footer',
        '  - ignored',
        '  - Web: https://example.com',
        ''
      ].join('\n'),
      'docs/_menu.yml': '- legacy-missing\n',
      'docs/guide.md': '# Guide',
      'docs/guide/child.md': '# Child',
      'docs/other.md': '# Other',
      'docs/other/child.md': '# Child'
    })
    const result = await collectLocalValidation(dir)
    expect(result.checkedFiles).toBe(4)
    expect(result.internalSuccessCount).toBe(4)
    expect(result.diagnostics).toEqual([
      { source: 'mdsite.yml', line: 10, destination: 'absent', level: 'error', message: 'Target does not match a published Markdown route.' },
      { source: 'mdsite.yml', line: 11, destination: 'absent', level: 'error', message: 'Target does not match a published Markdown route.' }
    ])
    expect(result.externalLinks).toEqual([{ source: 'mdsite.yml', line: 14, destination: 'https://example.com' }])
  })

  it('falls back to legacy menu and reports its location', async () => {
    const dir = await fixture({
      'mdsite.yml': 'paths:\n  input: docs\nmenu: []\n',
      'docs/_menu.yml': '- existing\n- Missing: nowhere\n',
      'docs/existing.md': '# Existing'
    })
    const result = await collectLocalValidation(dir)
    expect(result.internalSuccessCount).toBe(1)
    expect(result.diagnostics).toEqual([
      { source: 'docs/_menu.yml', line: 2, destination: 'nowhere', level: 'error', message: 'Target does not match a published Markdown route.' }
    ])
  })

  it('warns for draft-only routes, prefers published routes and skips draft symlinks', async () => {
    const dir = await fixture({
      'mdsite.yml': 'menu:\n  - draft\n  - published\n',
      'index.md': '[draft](draft.md)\n[published](published.md)\n',
      'draft.draft.md': '[unread](missing.md)',
      'published.draft.md': '[unread](missing.md)',
      'published.md': '# Published'
    })
    await symlink(path.join(dir, 'draft.draft.md'), path.join(dir, 'alias.md'))
    const result = await collectLocalValidation(dir)
    expect(result.checkedFiles).toBe(2)
    expect(result.internalSuccessCount).toBe(2)
    expect(result.diagnostics).toEqual([
      { source: 'index.md', line: 1, destination: 'draft.md', level: 'warning', message: 'Target exists only as a draft.' },
      { source: 'mdsite.yml', line: 2, destination: 'draft', level: 'warning', message: 'Target exists only as a draft.' }
    ])
  })

  it.each([false, true])('warns for an explicit draft target when published counterpart exists: %s', async published => {
    const dir = await fixture({
      'mdsite.yml': '{}\n',
      'index.md': '[draft](guide.draft.md)\n',
      'guide.draft.md': '[unread](missing.md)',
      ...(published ? { 'guide.md': '# Guide' } : {})
    })
    const result = await collectLocalValidation(dir)
    expect(result.checkedFiles).toBe(published ? 2 : 1)
    expect(result.internalSuccessCount).toBe(0)
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ source: 'index.md', line: 1, destination: 'guide.draft.md', level: 'warning' })
    ])
  })

  it('refuses to read a config symlink pointing to a draft', async () => {
    const dir = await fixture({ 'secret.draft.md': 'paths: {}\n' })
    await symlink(path.join(dir, 'secret.draft.md'), path.join(dir, 'mdsite.yml'))
    await expect(collectLocalValidation(dir)).rejects.toThrow('Draft files cannot be read.')
  })

  it('skips hidden, build, default ignored and configured ignored content', async () => {
    const dir = await fixture({
      'mdsite.yml': 'paths:\n  ignore: [ignored/, AGENTS.md, CLAUDE.md]\nmenu:\n  - ignored/page\n  - ../outside\n',
      'index.md': '[hidden](.hidden/page.md)\n[ignored](ignored/page.md)\n',
      '.hidden/page.md': '[bad](missing.md)',
      'node_modules/page.md': '[bad](missing.md)',
      'dist/page.md': '[bad](missing.md)',
      'ignored/page.md': '[bad](missing.md)',
      'AGENTS.md': '[bad](missing.md)',
      'CLAUDE.md': '[bad](missing.md)'
    })
    const result = await collectLocalValidation(dir)
    expect(result.checkedFiles).toBe(1)
    expect(result.internalSuccessCount).toBe(0)
    expect(result.diagnostics.map(({ source, line, destination }) => ({ source, line, destination }))).toEqual([
      { source: 'index.md', line: 1, destination: '.hidden/page.md' },
      { source: 'index.md', line: 2, destination: 'ignored/page.md' },
      { source: 'mdsite.yml', line: 5, destination: '../outside' }
    ])
  })

  it('uses default ignore patterns when none are configured', async () => {
    const dir = await fixture({
      'mdsite.yml': '{}\n',
      'index.md': '# Home',
      'AGENTS.md': '[bad](missing.md)',
      'CLAUDE.md': '[bad](missing.md)'
    })
    const result = await collectLocalValidation(dir)
    expect(result.checkedFiles).toBe(1)
    expect(result.diagnostics).toEqual([])
  })

  it.each(['!secret', '../secret', 'a/../secret', 'bad\\pattern', ''])('rejects invalid ignore pattern %j', async pattern => {
    const dir = await fixture({ 'mdsite.yml': `paths:\n  ignore: ${JSON.stringify(pattern)}\n` })
    await expect(collectLocalValidation(dir)).rejects.toThrow('Invalid paths.ignore pattern')
  })
})

describe('renderer helper parity', () => {
  it('omits an ignored existing menu page from renderer navigation and validation', async () => {
    const dir = await fixture({
      'mdsite.yml': 'paths:\n  input: docs\n  ignore: [ignored.md]\nmenu:\n  - visible\n  - ignored\n',
      'docs/visible.md': '# Visible',
      'docs/ignored.md': '# Ignored'
    })
    vi.stubEnv('CONTENT_DIR', path.join(dir, 'docs'))
    vi.stubEnv('MDSITE_PUBLIC_DIR', path.join(dir, 'public'))
    vi.stubEnv('MDSITE_CONFIG_PATH', path.join(dir, 'mdsite.yml'))
    try {
      const renderer = await import(path.resolve('mdsite-nuxt/scripts/generate-indices.ts')) as { generateNavigationJson: () => Promise<void> }
      await renderer.generateNavigationJson()
      const navigation = JSON.parse(await readFile(path.join(dir, 'public', '_navigation.json'), 'utf8')) as Array<{ path: string }>
      const result = await collectLocalValidation(dir)
      expect(navigation.map(node => node.path)).toEqual(['/visible'])
      expect(navigation.map(node => node.path)).not.toContain('/ignored')
      expect(result.checkedFiles).toBe(1)
      expect(result.internalSuccessCount).toBe(1)
      expect(result.internalSuccessCount).toBe(navigation.length)
      expect(result.diagnostics).toEqual([])
      expect(result.diagnostics.some(diagnostic => diagnostic.destination === 'ignored')).toBe(false)
      expect(result.externalLinks).toEqual([])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('matches external menu occurrences to renderer external node URLs', async () => {
    const dir = await fixture({
      'mdsite.yml': 'paths:\n  input: docs\nmenu:\n  - Secure: https://example.com/path?q=1#section\n  - Plain: http://example.org/page\n',
      'docs/index.md': '# Home'
    })
    vi.stubEnv('CONTENT_DIR', path.join(dir, 'docs'))
    vi.stubEnv('MDSITE_PUBLIC_DIR', path.join(dir, 'public'))
    vi.stubEnv('MDSITE_CONFIG_PATH', path.join(dir, 'mdsite.yml'))
    try {
      const renderer = await import(path.resolve('mdsite-nuxt/scripts/generate-indices.ts')) as { generateNavigationJson: () => Promise<void> }
      await renderer.generateNavigationJson()
      const navigation = JSON.parse(await readFile(path.join(dir, 'public', '_navigation.json'), 'utf8')) as Array<{ path: string, type: string, title: string }>
      const result = await collectLocalValidation(dir)
      expect(result.externalLinks).toEqual([
        { source: 'mdsite.yml', line: 4, destination: 'https://example.com/path?q=1#section' },
        { source: 'mdsite.yml', line: 5, destination: 'http://example.org/page' }
      ])
      expect(navigation.map(({ path: url, type, title }) => ({ url, type, title }))).toEqual([
        { url: result.externalLinks[0]!.destination, type: 'external', title: 'Secure' },
        { url: result.externalLinks[1]!.destination, type: 'external', title: 'Plain' }
      ])
      expect(result.checkedFiles).toBe(1)
      expect(result.internalSuccessCount).toBe(0)
      expect(result.diagnostics).toEqual([])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('resolves root-relative Markdown hrefs against renderer routes under input subdirectory', async () => {
    const dir = await fixture({
      'mdsite.yml': 'paths:\n  input: docs\n',
      'docs/nested/page.md': '[guide](/guide.md?view=full#part)\n[missing](/missing.md)\n[prefixed](/docs/guide.md)\n',
      'docs/guide.md': '# Guide',
      'docs/guide/index.md': '# Alternate'
    })
    const renderer = await import(path.resolve('mdsite-nuxt/utils/content-routes.ts')) as typeof import('./local.js')
    const routes = renderer.selectRouteSources(['nested/page.md', 'guide.md', 'guide/index.md'])
    const hrefs = ['/guide.md?view=full#part', '/missing.md', '/docs/guide.md']
    const normalized = hrefs.map(href => renderer.normalizeMarkdownHref(href, 'nested/page.md'))
    expect(normalized).toEqual(['/guide?view=full#part', '/missing', '/docs/guide'])
    expect(routes.get('/guide')).toBe('guide.md')
    expect(normalized.map(href => routes.has(href.split(/[?#]/, 1)[0]!))).toEqual([true, false, false])
    const result = await collectLocalValidation(dir)
    const rendererLinks = hrefs.map((destination, index) => ({
      source: 'docs/nested/page.md',
      line: index + 1,
      destination,
      exists: routes.has(normalized[index]!.split(/[?#]/, 1)[0]!)
    }))
    expect(result.internalSuccessCount).toBe(rendererLinks.filter(link => link.exists).length)
    expect(result.diagnostics.map(({ source, line, destination }) => ({ source, line, destination }))).toEqual(
      rendererLinks.filter(link => !link.exists).map(({ source, line, destination }) => ({ source, line, destination }))
    )
    expect(result.checkedFiles).toBe(3)
    expect(result.internalSuccessCount).toBe(1)
    expect(result.diagnostics).toEqual([
      { source: 'docs/nested/page.md', line: 2, destination: '/missing.md', level: 'error', message: 'Target does not match a published Markdown route.' },
      { source: 'docs/nested/page.md', line: 3, destination: '/docs/guide.md', level: 'error', message: 'Target does not match a published Markdown route.' }
    ])
    expect(result.externalLinks).toEqual([])
  })

  it.each([
    { selected: 'configured', index: 0, source: 'mdsite.yml', line: 5 },
    { selected: 'content', index: 1, source: 'branch/docs/mdsite.yml', line: 3 },
    { selected: 'parent', index: 2, source: 'branch/mdsite.yml', line: 3 },
    { selected: 'legacy', index: 3, source: 'branch/docs/_menu.yml', line: 2 }
  ])('selects the first nonempty renderer and validator menu: $selected', async ({ selected, index, source, line }) => {
    const menu = (name: string, enabled: boolean): string =>
      enabled ? `menu:\n  - ${name}\n  - ${name}-missing\n` : 'menu: []\n'
    const dir = await fixture({
      'mdsite.yml': `paths:\n  input: branch/docs\n${menu('configured', index === 0)}`,
      'branch/docs/mdsite.yml': menu('content', index <= 1),
      'branch/mdsite.yml': menu('parent', index <= 2),
      'branch/docs/_menu.yml': '- legacy\n- legacy-missing\n',
      'branch/docs/configured.md': '# Configured',
      'branch/docs/content.md': '# Content',
      'branch/docs/parent.md': '# Parent',
      'branch/docs/legacy.md': '# Legacy'
    })
    vi.stubEnv('CONTENT_DIR', path.join(dir, 'branch/docs'))
    vi.stubEnv('MDSITE_PUBLIC_DIR', path.join(dir, 'public'))
    vi.stubEnv('MDSITE_CONFIG_PATH', path.join(dir, 'mdsite.yml'))
    try {
      const rendererPath = path.resolve('mdsite-nuxt/scripts/generate-indices.ts')
      const renderer = await import(rendererPath) as { generateNavigationJson: () => Promise<void> }
      await renderer.generateNavigationJson()
      const navigation = JSON.parse(await readFile(path.join(dir, 'public', '_navigation.json'), 'utf8')) as Array<{ path: string }>
      const result = await collectLocalValidation(dir)
      expect(result.diagnostics).toEqual([
        { source, line, destination: `${selected}-missing`, level: 'error', message: 'Target does not match a published Markdown route.' }
      ])
      const failedRoute = sourceFileToRoute(`${result.diagnostics[0]!.destination}.md`)
      expect(navigation.map(node => node.path)).toEqual([sourceFileToRoute(`${selected}.md`), failedRoute])
      expect(result.internalSuccessCount).toBe(1)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it.each([
    { fallback: false, selected: 'root', source: 'mdsite.yml', line: 8 },
    { fallback: true, selected: 'legacy', source: 'docs/_menu.yml', line: 3 }
  ])('compares menu precedence, legacy fallback and footer exclusion (fallback: $fallback)', async ({ fallback, selected, source, line }) => {
    const dir = await fixture({
      'mdsite.yml': [
        'paths:',
        '  input: docs',
        'features:',
        '  footer: [footer]',
        ...(fallback ? ['menu: []'] : ['menu:', '  - root', '  - footer', '  - missing']),
        ''
      ].join('\n'),
      'docs/_menu.yml': '- legacy\n- footer\n- missing\n',
      'docs/root.md': '# Root',
      'docs/legacy.md': '# Legacy',
      'docs/footer.md': '# Footer'
    })
    vi.stubEnv('CONTENT_DIR', path.join(dir, 'docs'))
    vi.stubEnv('MDSITE_PUBLIC_DIR', path.join(dir, 'public'))
    vi.stubEnv('MDSITE_CONFIG_PATH', path.join(dir, 'mdsite.yml'))
    try {
      const rendererPath = path.resolve('mdsite-nuxt/scripts/generate-indices.ts')
      const renderer = await import(rendererPath) as { generateNavigationJson: () => Promise<void> }
      await renderer.generateNavigationJson()
      const navigation = JSON.parse(await readFile(path.join(dir, 'public', '_navigation.json'), 'utf8')) as Array<{ path: string }>
      const result = await collectLocalValidation(dir)
      expect(result.diagnostics).toEqual([
        { source, line, destination: 'missing', level: 'error', message: 'Target does not match a published Markdown route.' }
      ])
      const failedRoutes = result.diagnostics.map(item => sourceFileToRoute(`${item.destination}.md`))
      const selectedRoutes = [selected].map(destination => sourceFileToRoute(`${destination}.md`))
      expect(navigation.map(node => node.path).filter(route => !failedRoutes.includes(route))).toEqual(selectedRoutes)
      expect(navigation.map(node => node.path).filter(route => failedRoutes.includes(route))).toEqual(failedRoutes)
      expect(result.internalSuccessCount).toBe(selectedRoutes.length)
      expect(navigation.map(node => node.path)).not.toContain('/footer')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('distinguishes generated fallback navigation from authored menu links', async () => {
    const dir = await fixture({
      'mdsite.yml': 'menu: []\nfeatures:\n  footer: [footer]\n',
      'index.md': '# Home',
      'guide.md': '# Guide',
      'footer.md': '# Footer'
    })
    vi.stubEnv('CONTENT_DIR', dir)
    vi.stubEnv('MDSITE_PUBLIC_DIR', path.join(dir, 'public'))
    vi.stubEnv('MDSITE_CONFIG_PATH', path.join(dir, 'mdsite.yml'))
    try {
      const rendererPath = path.resolve('mdsite-nuxt/scripts/generate-indices.ts')
      const renderer = await import(rendererPath) as { generateNavigationJson: () => Promise<void> }
      await renderer.generateNavigationJson()
      const navigation = JSON.parse(await readFile(path.join(dir, 'public', '_navigation.json'), 'utf8')) as Array<{ path: string }>
      const result = await collectLocalValidation(dir)
      expect(navigation.map(node => node.path).sort()).toEqual(['/', '/guide'])
      expect(result.internalSuccessCount).toBe(0)
      expect(result.diagnostics).toEqual([])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('matches fallback navigation and validation exclusions without reading drafts', async () => {
    const dir = await fixture({
      'mdsite.yml': 'paths:\n  input: docs\n',
      'docs/index.md': '[published](published.md)\n[draft](draft.md)\n[explicit](published.draft.md)\n[hidden](.hidden/page.md)\n[agents](AGENTS.md)\n[claude](CLAUDE.md)\n',
      'docs/published.md': '# Published',
      'docs/published.draft.md': '# Draft collision',
      'docs/draft.draft.md': '# Draft only',
      'docs/.hidden/page.md': '[bad](missing.md)',
      'docs/AGENTS.md': '[bad](missing.md)',
      'docs/CLAUDE.md': '[bad](missing.md)'
    })
    const attemptedDraftReads: string[] = []
    const rendererReads: string[] = []
    const guard = (file: unknown): void => {
      if (String(file).endsWith('.draft.md')) {
        attemptedDraftReads.push(String(file))
        throw new Error('Draft read blocked')
      }
    }
    vi.stubEnv('CONTENT_DIR', path.join(dir, 'docs'))
    vi.stubEnv('MDSITE_PUBLIC_DIR', path.join(dir, 'public'))
    vi.stubEnv('MDSITE_CONFIG_PATH', path.join(dir, 'mdsite.yml'))
    vi.resetModules()
    vi.doMock('node:fs/promises', async importOriginal => {
      const original = await importOriginal<typeof import('node:fs/promises')>()
      return {
        ...original,
        readFile: (...args: Parameters<typeof original.readFile>) => {
          guard(args[0])
          return Reflect.apply(original.readFile, undefined, args)
        }
      }
    })
    let restoreRendererRead = (): void => {}
    try {
      const rendererPath = path.resolve('mdsite-nuxt/scripts/generate-indices.ts')
      const rendererFs = createRequire(rendererPath)('fs-extra') as { readFile: (...args: unknown[]) => unknown }
      const originalRendererReadFile = rendererFs.readFile
      const rendererReadSpy = vi.spyOn(rendererFs, 'readFile').mockImplementation((...args: unknown[]) => {
        guard(args[0])
        rendererReads.push(String(args[0]))
        return Reflect.apply(originalRendererReadFile, rendererFs, args)
      })
      restoreRendererRead = () => rendererReadSpy.mockRestore()
      const renderer = await import(rendererPath) as { generateNavigationJson: () => Promise<void> }
      const validator = await import('./local.js')
      await renderer.generateNavigationJson()
      const navigation = JSON.parse(await readFile(path.join(dir, 'public', '_navigation.json'), 'utf8')) as Array<{ path: string, title: string }>
      const result = await validator.collectLocalValidation(dir)
      const routes = navigation.map(node => node.path).sort()
      expect(routes).toEqual(['/', '/published'])
      expect(navigation.find(node => node.path === '/published')?.title).toBe('Published')
      expect(rendererReads).toContain(path.join(dir, 'docs', 'published.md'))
      expect(result.checkedFiles).toBe(2)
      expect(result.checkedFiles).toBe(routes.length)
      expect(result.internalSuccessCount).toBe(1)
      expect(result.diagnostics.map(({ destination, level }) => ({ destination, level }))).toEqual([
        { destination: 'draft.md', level: 'warning' },
        { destination: 'published.draft.md', level: 'warning' },
        { destination: '.hidden/page.md', level: 'error' },
        { destination: 'AGENTS.md', level: 'error' },
        { destination: 'CLAUDE.md', level: 'error' }
      ])
      for (const route of ['/draft', '/published.draft', '/.hidden/page', '/AGENTS', '/CLAUDE']) {
        expect(routes).not.toContain(route)
      }
    } finally {
      restoreRendererRead()
      vi.doUnmock('node:fs/promises')
      vi.resetModules()
      vi.unstubAllEnvs()
      expect(attemptedDraftReads).toEqual([])
    }
  })

  it('compares menu resolution and exclusions with generated renderer navigation', async () => {
    const dir = await fixture({
      'mdsite.yml': [
        'paths:',
        '  input: docs',
        '  ignore: [ignored.md]',
        'features:',
        '  footer: [footer]',
        'menu:',
        '  - guide:',
        '      - child',
        '      - Parent: ../top',
        '      - Absolute: /absolute',
        '      - Missing: absent',
        '  - footer',
        '  - ignored',
        ''
      ].join('\n'),
      'docs/_menu.yml': '- legacy\n',
      'docs/guide.md': '# Guide',
      'docs/guide/child.md': '# Child',
      'docs/top.md': '# Top',
      'docs/absolute.md': '# Absolute',
      'docs/footer.md': '# Footer',
      'docs/ignored.md': '# Ignored'
    })
    const contentDir = path.join(dir, 'docs')
    const publicDir = path.join(dir, 'public')
    vi.stubEnv('CONTENT_DIR', contentDir)
    vi.stubEnv('MDSITE_PUBLIC_DIR', publicDir)
    vi.stubEnv('MDSITE_CONFIG_PATH', path.join(dir, 'mdsite.yml'))
    try {
      const rendererPath = path.resolve('mdsite-nuxt/scripts/generate-indices.ts')
      const renderer = await import(rendererPath) as { generateNavigationJson: () => Promise<void> }
      await renderer.generateNavigationJson()
      const navigation = JSON.parse(await readFile(path.join(publicDir, '_navigation.json'), 'utf8')) as Array<{
        path: string
        children?: Array<{ path: string }>
      }>
      expect(navigation.map(node => node.path)).toEqual(['/guide'])
      expect(navigation[0]?.children?.map(node => node.path)).toEqual([
        '/guide/child', '/top', '/absolute', '/guide/absent'
      ])
      const result = await collectLocalValidation(dir)
      expect(result.internalSuccessCount).toBe(4)
      expect(result.diagnostics).toEqual([
        { source: 'mdsite.yml', line: 11, destination: 'absent', level: 'error', message: 'Target does not match a published Markdown route.' }
      ])
      const menuLinks = [
        { destination: 'guide', context: '/' },
        { destination: 'child', context: '/guide' },
        { destination: '../top', context: '/guide' },
        { destination: '/absolute', context: '/guide' },
        { destination: 'absent', context: '/guide' }
      ]
      const failed = new Set(result.diagnostics.map(item => item.destination))
      const successfulRoutes = menuLinks
        .filter(link => !failed.has(link.destination))
        .map(link => sourceFileToRoute(`${resolveMenuPath(link.destination, link.context)}.md`))
      const rendererRoutes = navigation.flatMap(node => [node.path, ...(node.children ?? []).map(child => child.path)])
      expect(successfulRoutes).toHaveLength(result.internalSuccessCount)
      expect(rendererRoutes.filter(route => successfulRoutes.includes(route))).toEqual(successfulRoutes)
      expect(rendererRoutes.filter(route => !successfulRoutes.includes(route))).toEqual(['/guide/absent'])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('matches route selection and href normalization, including case collisions', async () => {
    const rendererPath = path.resolve('mdsite-nuxt/utils/content-routes.ts')
    const renderer = await import(rendererPath) as typeof import('./local.js')
    const files = ['index.md', 'guide/index.md', 'guide.md', 'Guide.md', 'guide/Index.md', 'a\\index.md']
    for (const file of files) expect(sourceFileToRoute(file)).toBe(renderer.sourceFileToRoute(file))
    expect([...selectRouteSources(files)]).toEqual([...renderer.selectRouteSources(files)])
    expect(selectRouteSources(files).get('/guide')).toBe('guide.md')
    expect(selectRouteSources(files).get('/Guide')).toBe('Guide.md')
    for (const [href, source] of [
      ['../index.md#top', 'guide/page.md'],
      ['/content/cms/guide/index.md?q=1#part', undefined],
      ['./child.md', 'guide\\page.md'],
      ['child.md', undefined],
      ['https://example.com/a.md', 'index.md'],
      ['#anchor', 'index.md'],
      ['/Guide.MD', 'index.md'],
      ['../../index.md', 'guide/page.md']
    ]) {
      expect(normalizeMarkdownHref(href!, source)).toBe(renderer.normalizeMarkdownHref(href!, source))
    }
    expect(resolveMenuPath('../child', '/guide/nested')).toBe('/guide/child')
  })

  it('matches renderer ignore validation and actual ignored routes', async () => {
    const rendererPath = path.resolve('mdsite-nuxt/utils/content-ignore.ts')
    const renderer = await import(rendererPath) as {
      createContentIgnore: (patterns: string[]) => unknown
      matches: (matcher: unknown, relativePath: string) => boolean
    }
    const patterns = ['./hidden/', '*.private.md']
    const matcher = renderer.createContentIgnore(patterns)
    const dir = await fixture({
      'mdsite.yml': 'paths:\n  ignore: ["./hidden/", "*.private.md"]\n',
      'index.md': '[a](hidden/a.md)\n[b](other.private.md)\n[c](visible.md)\n',
      'hidden/a.md': '# Hidden',
      'other.private.md': '# Private',
      'visible.md': '# Visible'
    })
    const result = await collectLocalValidation(dir)
    expect(['hidden/a.md', 'other.private.md', 'visible.md'].map(file => renderer.matches(matcher, file))).toEqual([true, true, false])
    expect(result.checkedFiles).toBe(2)
    expect(result.internalSuccessCount).toBe(1)
    expect(result.diagnostics.map(item => item.destination)).toEqual(['hidden/a.md', 'other.private.md'])
    for (const invalid of ['!hidden', '../hidden', 'a/../b', 'bad\\pattern', '']) {
      expect(() => renderer.createContentIgnore([invalid])).toThrow('Invalid paths.ignore pattern')
    }
  })
})
