import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'

import ignore from 'ignore'
import remarkFrontmatter from 'remark-frontmatter'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { isAlias, isMap, isScalar, isSeq, LineCounter, parse, parseDocument } from 'yaml'
import type { Document, Node, YAMLSeq } from 'yaml'

import { createDefaultMdsiteConfig } from '../config/default-mdsite-config.js'
import type { FooterItem } from '../config/mdsite-config.js'

export interface LocalLink {
  source: string
  line: number
  destination: string
}

export interface LocalDiagnostic extends LocalLink {
  level: 'error' | 'warning'
  message: string
}

export interface LocalValidationResult {
  diagnostics: LocalDiagnostic[]
  internalSuccessCount: number
  checkedFiles: number
  externalLinks: LocalLink[]
  sourceContents: Map<string, string>
  configDir: string
  buildDir: string
  outputDir: string
}

interface MarkdownNode {
  type: string
  url?: string
  identifier?: string
  position?: { start: { line: number } }
  children?: MarkdownNode[]
}

interface MenuDocument {
  document: Document
  lines: LineCounter
  sequence: YAMLSeq
  file: string
  text: string
  aliasLocation?: Node
}

interface DraftRoutes {
  exact: Set<string>
  all: Set<string>
}

async function readNonDraft(file: string): Promise<string> {
  if ((await realpath(file)).endsWith('.draft.md')) throw new Error('Draft files cannot be read.')
  return readFile(file, 'utf8')
}

function normalizeIgnorePattern(pattern: string): string {
  const normalized = pattern.trim()
  if (
    !normalized
    || normalized.startsWith('!')
    || normalized.includes('\0')
    || normalized.includes('\\')
    || normalized === '..'
    || normalized.startsWith('../')
    || normalized.includes('/../')
  ) {
    throw new Error(`Invalid paths.ignore pattern: ${JSON.stringify(pattern)}.`)
  }
  return normalized.replace(/^\.\//, '')
}

async function loadValidationConfig(configDir: string): Promise<{ configPath: string, configText: string, contentDir: string, buildDir: string, outputDir: string, ignore: string[] }> {
  const configPath = path.join(configDir, 'mdsite.yml')
  let text: string
  try {
    text = await readNonDraft(configPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`Missing mdsite.yml in ${configDir}. Run \`mdsite init\` first.`)
    }
    throw error
  }
  const parsed: unknown = parse(text) ?? {}
  const paths = parsed && typeof parsed === 'object' ? (parsed as { paths?: unknown }).paths : undefined
  const settings = paths && typeof paths === 'object' ? paths as { input?: unknown, ignore?: unknown, build?: unknown, output?: unknown } : {}
  const rawInput = settings.input
  const input = typeof rawInput === 'string'
    ? rawInput.trim()
    : rawInput && typeof rawInput === 'object' && typeof (rawInput as { path?: unknown }).path === 'string'
      ? (rawInput as { path: string }).path
      : undefined
  const rawIgnore = settings.ignore === undefined ? ['AGENTS.md', 'CLAUDE.md'] : settings.ignore
  if (typeof rawIgnore !== 'string' && (!Array.isArray(rawIgnore) || !rawIgnore.every((item: unknown) => typeof item === 'string'))) {
    throw new Error('paths.ignore must be a string or an array of strings.')
  }
  const patterns: string[] = typeof rawIgnore === 'string' ? [rawIgnore] : rawIgnore as string[]
  const defaults = createDefaultMdsiteConfig('', []).paths
  return {
    configPath,
    configText: text,
    contentDir: input ? path.resolve(configDir, input) : configDir,
    buildDir: path.resolve(configDir, typeof settings.build === 'string' ? settings.build : defaults.build),
    outputDir: path.resolve(configDir, typeof settings.output === 'string' ? settings.output : defaults.output),
    ignore: patterns.map(normalizeIgnorePattern)
  }
}

export function sourceFileToRoute(sourceFile: string): string {
  const segments = sourceFile.replace(/\\/g, '/').replace(/^\/+/, '').split('/')
  const last = segments.pop() ?? ''
  const name = last.replace(/\.md$/, '')
  if (name !== 'index') segments.push(name)
  return `/${segments.filter(Boolean).join('/')}`
}

export function selectRouteSources(sourceFiles: string[]): Map<string, string> {
  const selected = new Map<string, string>()
  for (const file of [...sourceFiles].sort()) {
    const route = sourceFileToRoute(file)
    const current = selected.get(route)
    if (!current || (current.replace(/\\/g, '/').endsWith('/index.md') && !file.replace(/\\/g, '/').endsWith('/index.md'))) {
      selected.set(route, file)
    }
  }
  return selected
}

export function normalizeMarkdownHref(href: string, sourceFile?: string): string {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#|\?)/i.test(href)) return href
  const match = href.match(/^([^?#]*)([?#][\s\S]*)?$/)
  if (!match || !match[1]?.endsWith('.md')) return href
  const target = match[1].replace(/^\/content\/[^/]+(?=\/)/, '')
  if (!target.startsWith('/') && !sourceFile) return href
  const segments = target.startsWith('/') ? [] : (sourceFile ?? '').replace(/\\/g, '/').split('/').slice(0, -1)
  for (const part of target.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') segments.pop()
    else segments.push(part)
  }
  return sourceFileToRoute(segments.join('/')) + (match[2] ?? '')
}

export function resolveMenuPath(menuPath: string, contextPath: string): string {
  if (menuPath.startsWith('/')) return menuPath
  if (menuPath.startsWith('../')) {
    const segments = contextPath.split('/').filter(Boolean)
    segments.pop()
    const relative = menuPath.substring(3)
    return segments.length > 0 ? `/${segments.join('/')}/${relative}` : `/${relative}`
  }
  const relative = menuPath.startsWith('./') ? menuPath.substring(2) : menuPath
  return contextPath === '/' ? `/${relative}` : `${contextPath}/${relative}`
}

function menuRoute(value: string): string {
  return sourceFileToRoute(value.endsWith('.md') ? value : `${value}.md`)
}

function relativeSource(configDir: string, file: string): string {
  return path.relative(configDir, file).split(path.sep).join('/') || '.'
}

async function collectFiles(root: string, patterns: string | string[], result: LocalValidationResult, configDir: string): Promise<string[]> {
  const matcher = ignore().add(typeof patterns === 'string' ? [patterns] : patterns)
  const files: string[] = []
  async function walk(dir: string): Promise<void> {
    try {
      const entries = await readdir(path.join(root, dir), { withFileTypes: true })
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const relative = path.posix.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist' || matcher.ignores(`${relative}/`)) continue
          await walk(relative)
        } else if (entry.isFile() && entry.name.endsWith('.md') && !matcher.ignores(relative)) {
          files.push(relative)
        }
      }
    } catch (error) {
      result.diagnostics.push({ level: 'error', source: relativeSource(configDir, path.join(root, dir)), line: 1, destination: '', message: `Cannot read directory: ${String(error)}` })
    }
  }
  try {
    if ((await lstat(root)).isSymbolicLink()) {
      result.diagnostics.push({ level: 'error', source: relativeSource(configDir, root), line: 1, destination: '', message: 'Content directory is a symbolic link.' })
      return files
    }
  } catch (error) {
    result.diagnostics.push({ level: 'error', source: relativeSource(configDir, root), line: 1, destination: '', message: `Cannot read directory: ${String(error)}` })
    return files
  }
  await walk('')
  return files
}

function inspectLink(link: LocalLink, route: string, routes: Map<string, string>, drafts: DraftRoutes, result: LocalValidationResult): void {
  const explicitDraft = link.destination.split(/[?#]/, 1)[0].endsWith('.draft.md')
  if (!explicitDraft && routes.has(route)) {
    result.internalSuccessCount++
  } else if ((explicitDraft ? drafts.exact : drafts.all).has(route)) {
    result.diagnostics.push({ ...link, level: 'warning', message: 'Target exists only as a draft.' })
  } else {
    result.diagnostics.push({ ...link, level: 'error', message: 'Target does not match a published Markdown route.' })
  }
}

function external(destination: string): boolean {
  return /^https?:\/\//i.test(destination)
}

function walkMarkdown(node: MarkdownNode, visit: (node: MarkdownNode) => void): void {
  visit(node)
  for (const child of node.children ?? []) walkMarkdown(child, visit)
}

function referenceKey(value: string): string {
  return value.replace(/[\t\n\r ]+/g, ' ').trim().toLowerCase()
}

async function inspectMarkdown(file: string, root: string, configDir: string, routes: Map<string, string>, drafts: DraftRoutes, result: LocalValidationResult): Promise<void> {
  const source = relativeSource(configDir, path.join(root, file))
  try {
    const text = await readNonDraft(path.join(root, file))
    result.sourceContents.set(source, text)
    const tree = unified().use(remarkParse).use(remarkFrontmatter).parse(text) as MarkdownNode
    const definitions = new Map<string, string>()
    walkMarkdown(tree, node => {
      if (node.type === 'definition' && node.identifier && node.url !== undefined) {
        const key = referenceKey(node.identifier)
        if (!definitions.has(key)) definitions.set(key, node.url)
      }
    })
    walkMarkdown(tree, node => {
      const destination = node.type === 'link' ? node.url : node.type === 'linkReference' && node.identifier ? definitions.get(referenceKey(node.identifier)) : undefined
      if (destination === undefined) return
      const link = { source, line: node.position?.start.line ?? 1, destination }
      if (external(destination)) {
        result.externalLinks.push(link)
        return
      }
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#|\?)/i.test(destination) || !destination.split(/[?#]/, 1)[0].endsWith('.md')) return
      const route = normalizeMarkdownHref(destination, file).split(/[?#]/, 1)[0]
      inspectLink(link, route, routes, drafts, result)
    })
    result.checkedFiles++
  } catch (error) {
    result.diagnostics.push({ source, line: 1, destination: '', level: 'error', message: `Cannot read or parse Markdown: ${String(error)}` })
  }
}

function resolveNode(node: Node | null | undefined, document: Document): Node | null | undefined {
  if (!node || !isAlias(node)) return node
  try {
    return node.resolve(document)
  } catch {
    return undefined
  }
}

async function loadMenu(configPath: string, configText: string, contentDir: string): Promise<MenuDocument | undefined> {
  const candidates = [
    { file: configPath, legacy: false },
    { file: path.join(contentDir, 'mdsite.yml'), legacy: false },
    { file: path.join(contentDir, '..', 'mdsite.yml'), legacy: false },
    { file: path.join(contentDir, '_menu.yml'), legacy: true },
    { file: path.join(contentDir, '_menu.yaml'), legacy: true }
  ]
  for (const candidate of candidates) {
    try {
      const lines = new LineCounter()
      const text = path.resolve(candidate.file) === path.resolve(configPath) ? configText : await readNonDraft(candidate.file)
      const document = parseDocument(text, { lineCounter: lines })
      if (document.errors.length) continue
      const node = candidate.legacy ? document.contents : isMap(document.contents) ? document.contents.get('menu', true) : undefined
      const sequence = resolveNode(node, document)
      if (isSeq(sequence) && sequence.items.length) {
        return { document, lines, sequence, file: candidate.file, text, aliasLocation: isAlias(node) ? node : undefined }
      }
    } catch {
      continue
    }
  }
  return undefined
}

function footerExclusions(footer: FooterItem[]): Set<string> {
  const excluded = new Set<string>()
  for (const item of footer) {
    const value = typeof item === 'string' ? item : item && Object.keys(item).length === 1 ? Object.values(item)[0] : undefined
    if (typeof value !== 'string' || value.startsWith('http://') || value.startsWith('https://')) continue
    const resolved = resolveMenuPath(value, '/')
    if (resolved && resolved !== '/') excluded.add(menuRoute(resolved))
  }
  return excluded
}

async function loadFooter(configPath: string, configText: string, contentDir: string): Promise<FooterItem[]> {
  for (const file of [configPath, path.join(contentDir, '..', 'mdsite.yml'), path.join(contentDir, 'mdsite.yml')]) {
    try {
      const document = parseDocument(path.resolve(file) === path.resolve(configPath) ? configText : await readNonDraft(file))
      if (document.errors.length) continue
      const value: unknown = document.toJS()
      if (!value || typeof value !== 'object') continue
      const features = (value as { features?: unknown }).features
      if (!features || typeof features !== 'object') continue
      const footer = (features as { footer?: unknown }).footer
      if (!Array.isArray(footer) || footer.length === 0) continue
      return footer.filter((item: unknown): item is FooterItem => {
        if (item === null) return true
        if (typeof item === 'string') return item.trim().length > 0
        if (!item || typeof item !== 'object' || Array.isArray(item)) return false
        const values = Object.values(item)
        return values.length === 1 && (values[0] === null || typeof values[0] === 'string')
      })
    } catch {
      continue
    }
  }
  return []
}

function inspectMenu(menu: MenuDocument, configDir: string, footer: FooterItem[], routes: Map<string, string>, drafts: DraftRoutes, patterns: string | string[], result: LocalValidationResult): void {
  const excluded = footerExclusions(footer)
  const matcher = ignore().add(typeof patterns === 'string' ? [patterns] : patterns)
  const source = relativeSource(configDir, menu.file)
  result.sourceContents.set(source, menu.text)
  const ancestors = new Set<YAMLSeq>()
  function visitLink(destination: string, node: Node, context: string, children?: YAMLSeq, childLocation?: Node): void {
    const line = menu.lines.linePos(node.range?.[0] ?? 0).line
    const link = { source, line, destination }
    if (external(destination)) {
      result.externalLinks.push(link)
      return
    }
    const resolved = resolveMenuPath(destination, context)
    const route = menuRoute(resolved)
    if (excluded.has(route)) return
    const relative = resolved.replace(/^\//, '').replace(/\.md$/, '')
    if (relative && !relative.split('/').includes('..') && (matcher.ignores(`${relative}.md`) || matcher.ignores(`${relative}/`))) return
    inspectLink(link, route, routes, drafts, result)
    if (children) visitSequence(children, resolved, childLocation)
  }
  function visitSequence(sequence: YAMLSeq, context: string, aliasLocation?: Node): void {
    if (ancestors.has(sequence)) return
    ancestors.add(sequence)
    for (const raw of sequence.items) {
      const node = resolveNode(raw as Node | null, menu.document)
      const location = aliasLocation ?? (isAlias(raw) ? raw : undefined)
      if (isScalar(node) && typeof node.value === 'string' && node.value !== '===') {
        visitLink(node.value, location ?? (raw as Node) ?? node, context)
      } else if (isMap(node)) {
        for (const pair of node.items) {
          const key = resolveNode(pair.key as Node | null, menu.document)
          const value = resolveNode(pair.value as Node | null, menu.document)
          if (!isScalar(key) || typeof key.value !== 'string') continue
          if (isSeq(value)) {
            const childLocation = location ?? (isAlias(pair.value) ? pair.value : undefined)
            visitLink(key.value, location ?? (pair.key as Node) ?? key, context, value, childLocation)
          }
          else if (isScalar(value) && typeof value.value === 'string' && value.value !== '' && value.value !== '===') {
            visitLink(value.value, location ?? (pair.value as Node) ?? value, context)
          }
        }
      }
    }
    ancestors.delete(sequence)
  }
  visitSequence(menu.sequence, '/', menu.aliasLocation)
}

export async function collectLocalValidation(
  configDir: string,
  onFileChecked?: (source: string, hasErrors: boolean, externalLinkCount: number) => void
): Promise<LocalValidationResult> {
  const { contentDir, configPath, configText, buildDir, outputDir, ignore: patterns } = await loadValidationConfig(configDir)
  const sourceContents = new Map<string, string>([[relativeSource(configDir, configPath), configText]])
  const result: LocalValidationResult = { diagnostics: [], internalSuccessCount: 0, checkedFiles: 0, externalLinks: [], sourceContents, configDir: path.resolve(configDir), buildDir, outputDir }
  const files = await collectFiles(contentDir, patterns, result, configDir)
  const published = files.filter(file => !file.endsWith('.draft.md'))
  const routes = selectRouteSources(published)
  const drafts: DraftRoutes = { exact: new Set(), all: new Set() }
  for (const file of files.filter(file => file.endsWith('.draft.md'))) {
    const exact = sourceFileToRoute(file)
    drafts.exact.add(exact)
    drafts.all.add(exact)
    drafts.all.add(sourceFileToRoute(file.replace(/\.draft\.md$/, '.md')))
  }
  const menu = await loadMenu(configPath, configText, contentDir)
  const menuResult: LocalValidationResult = { diagnostics: [], internalSuccessCount: 0, checkedFiles: 0, externalLinks: [], sourceContents, configDir: result.configDir, buildDir, outputDir }
  if (menu) inspectMenu(menu, configDir, await loadFooter(configPath, configText, contentDir), routes, drafts, patterns, menuResult)
  for (const file of published) {
    const source = relativeSource(configDir, path.join(contentDir, file))
    const checkedFiles = result.checkedFiles
    const diagnosticStart = result.diagnostics.length
    const linkStart = result.externalLinks.length
    await inspectMarkdown(file, contentDir, configDir, routes, drafts, result)
    if (result.checkedFiles !== checkedFiles) {
      const hasErrors = result.diagnostics.slice(diagnosticStart).some(diagnostic => diagnostic.level === 'error')
        || menuResult.diagnostics.some(diagnostic => diagnostic.source === source && diagnostic.level === 'error')
      const externalLinkCount = result.externalLinks.length - linkStart
        + menuResult.externalLinks.filter(link => link.source === source).length
      onFileChecked?.(source, hasErrors, externalLinkCount)
    }
  }
  result.diagnostics.push(...menuResult.diagnostics)
  result.internalSuccessCount += menuResult.internalSuccessCount
  result.externalLinks.push(...menuResult.externalLinks)
  return result
}
