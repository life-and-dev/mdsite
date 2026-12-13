import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('node:fs/promises', () => ({
  access: vi.fn(),
  copyFile: vi.fn(),
  cp: vi.fn(),
  readFile: vi.fn(),
  rm: vi.fn(),
  writeFile: vi.fn()
}))

vi.mock('../config/mdsite-config.js', () => ({
  buildDefaultMdsiteConfig: vi.fn(),
  loadMdsiteConfig: vi.fn(),
  resolveContentOutputPath: vi.fn(),
  serializeMdsiteConfig: vi.fn()
}))

vi.mock('../process/runtime-state.js', () => ({
  clearRuntimeState: vi.fn(),
  getRuntimeLogPath: vi.fn(),
  isProcessRunning: vi.fn(),
  readRuntimeState: vi.fn(),
  writeRuntimeState: vi.fn()
}))

vi.mock('../process/child-process.js', () => ({
  openUrlInBrowser: vi.fn(),
  stopProcess: vi.fn(),
  waitForRendererPort: vi.fn(),
  waitForTcpPort: vi.fn()
}))

vi.mock('../renderer/mdsite-nuxt.js', () => ({
  ensurePreviewArtifacts: vi.fn(),
  ensureRendererDependencies: vi.fn(),
  generateRenderer: vi.fn(),
  getBundledRendererDir: vi.fn(),
  hasPreviewArtifacts: vi.fn(),
  prepareRenderer: vi.fn(),
  previewRendererForeground: vi.fn(),
  previewRendererInBackground: vi.fn(),
  startRendererForeground: vi.fn(),
  startRendererInBackground: vi.fn()
}))

import path from 'node:path'

import { access, copyFile, cp, readFile, rm, writeFile } from 'node:fs/promises'

import {
  buildDefaultMdsiteConfig,
  loadMdsiteConfig,
  resolveContentOutputPath,
  serializeMdsiteConfig
} from '../config/mdsite-config.js'
import { openUrlInBrowser, stopProcess, waitForRendererPort, waitForTcpPort } from '../process/child-process.js'
import {
  clearRuntimeState,
  getRuntimeLogPath,
  isProcessRunning,
  readRuntimeState,
  writeRuntimeState
} from '../process/runtime-state.js'
import {
  ensurePreviewArtifacts,
  ensureRendererDependencies,
  generateRenderer,
  getBundledRendererDir,
  hasPreviewArtifacts,
  prepareRenderer,
  previewRendererForeground,
  previewRendererInBackground,
  startRendererForeground,
  startRendererInBackground
} from '../renderer/mdsite-nuxt.js'
import { runCleanCommand } from './clean.js'
import { runGenerateCommand } from './generate.js'
import { runInitCommand } from './init.js'
import { runPreviewCommand } from './preview.js'
import { runStartCommand } from './start.js'
import { runStopCommand } from './stop.js'

const accessMock = vi.mocked(access)
const cpMock = vi.mocked(cp)
const rmMock = vi.mocked(rm)
const writeFileMock = vi.mocked(writeFile)
const copyFileMock = vi.mocked(copyFile)
const readFileMock = vi.mocked(readFile)
const getBundledRendererDirMock = vi.mocked(getBundledRendererDir)
const buildDefaultConfigMock = vi.mocked(buildDefaultMdsiteConfig)
const loadConfigMock = vi.mocked(loadMdsiteConfig)
const resolveOutputMock = vi.mocked(resolveContentOutputPath)
const serializeConfigMock = vi.mocked(serializeMdsiteConfig)
const clearRuntimeStateMock = vi.mocked(clearRuntimeState)
const getRuntimeLogPathMock = vi.mocked(getRuntimeLogPath)
const isProcessRunningMock = vi.mocked(isProcessRunning)
const readRuntimeStateMock = vi.mocked(readRuntimeState)
const writeRuntimeStateMock = vi.mocked(writeRuntimeState)
const ensurePreviewArtifactsMock = vi.mocked(ensurePreviewArtifacts)
const hasPreviewArtifactsMock = vi.mocked(hasPreviewArtifacts)
const ensureRendererDependenciesMock = vi.mocked(ensureRendererDependencies)
const generateRendererMock = vi.mocked(generateRenderer)
const prepareRendererMock = vi.mocked(prepareRenderer)
const previewRendererForegroundMock = vi.mocked(previewRendererForeground)
const previewRendererInBackgroundMock = vi.mocked(previewRendererInBackground)
const startRendererForegroundMock = vi.mocked(startRendererForeground)
const startRendererInBackgroundMock = vi.mocked(startRendererInBackground)
const stopProcessMock = vi.mocked(stopProcess)
const openUrlInBrowserMock = vi.mocked(openUrlInBrowser)
const waitForTcpPortMock = vi.mocked(waitForTcpPort)
const waitForRendererPortMock = vi.mocked(waitForRendererPort)

const loadedConfig = {
  config: {
    features: { bibleTooltips: true, sourceEdit: '', footer: [] },
    menu: [],
    paths: { ignore: [], input: '', build: '.renderer', output: '.output' },
    site: { canonical: '', favicon: '', name: 'Docs' },
    themes: { layout: { 'menu-width': 320, 'toc-width': 320 }, light: { colors: {} }, dark: { colors: {} } }
  },
  configDir: '/content',
  configPath: '/content/mdsite.yml',
  contentDir: '/content'
}

describe('command helpers', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.useRealTimers()
    loadConfigMock.mockResolvedValue(loadedConfig)
    hasPreviewArtifactsMock.mockResolvedValue(true)
    prepareRendererMock.mockResolvedValue({
      rendererDir: '/renderer',
      rendererEnv: { TEST: '1' },
      rendererOutputDir: '/renderer/.output'
    })
    getRuntimeLogPathMock.mockImplementation((configDir, config, kind) => {
      const basename = kind === 'start' ? 'live' : 'static'
      return `${configDir}/${config.paths.build}/${basename}.log`
    })
    resolveOutputMock.mockReturnValue('/content/.output/public')
    getBundledRendererDirMock.mockReturnValue('/home/gizbar/git/mdsite/mdsite-nuxt')
    openUrlInBrowserMock.mockResolvedValue(true)
    waitForTcpPortMock.mockResolvedValue(true)
    waitForRendererPortMock.mockImplementation(async (_logPath, fallbackPort) => fallbackPort)
  })

  it('runInitCommand creates every mdsite file when the content dir is empty', async () => {
    const existing = new Set<string>()
    accessMock.mockImplementation(async (p) => {
      if (typeof p === 'string' && existing.has(p)) return
      throw new Error('missing')
    })
    buildDefaultConfigMock.mockResolvedValue(loadedConfig.config)
    serializeConfigMock.mockReturnValue('serialized-config')

    await expect(runInitCommand('/content')).resolves.toBe(
      'Created mdsite.yml, .nvmrc in /content.'
    )
    expect(buildDefaultConfigMock).toHaveBeenCalledWith('/content')
    expect(loadConfigMock).not.toHaveBeenCalled()
    expect(writeFileMock).toHaveBeenCalledWith('/content/mdsite.yml', 'serialized-config', 'utf8')
    expect(writeFileMock).toHaveBeenCalledWith('/content/.nvmrc', '24\n', 'utf8')
    expect(copyFileMock).not.toHaveBeenCalled()
    expect(writeFileMock).toHaveBeenCalledWith('/content/.gitignore', expect.stringContaining('.renderer/*'), 'utf8')
    expect(writeFileMock).toHaveBeenCalledWith('/content/.gitignore', expect.stringContaining('.output/'), 'utf8')
    expect(writeFileMock).not.toHaveBeenCalledWith('/content/.gitignore', expect.stringContaining('!.renderer/package.json'), 'utf8')
    expect(writeFileMock).not.toHaveBeenCalledWith('/content/.gitignore', expect.stringContaining('!.renderer/package-lock.json'), 'utf8')
  })

  it('runInitCommand preserves an existing .nvmrc and only creates the rest', async () => {
    const existing = new Set<string>(['/content/.nvmrc'])
    accessMock.mockImplementation(async (p) => {
      if (typeof p === 'string' && existing.has(p)) return
      throw new Error('missing')
    })
    buildDefaultConfigMock.mockResolvedValue(loadedConfig.config)
    serializeConfigMock.mockReturnValue('serialized-config')

    await expect(runInitCommand('/content')).resolves.toBe(
      'Created mdsite.yml in /content.'
    )
    expect(writeFileMock).not.toHaveBeenCalledWith('/content/.nvmrc', expect.anything(), expect.anything())
    expect(copyFileMock).not.toHaveBeenCalled()
  })

  it('runInitCommand loads an existing mdsite.yml to repair missing files without overwriting it', async () => {
    const existing = new Set<string>([
      '/content/mdsite.yml'
    ])
    accessMock.mockImplementation(async (p) => {
      if (typeof p === 'string' && existing.has(p)) return
      throw new Error('missing')
    })

    await expect(runInitCommand('/content')).resolves.toBe('Created .nvmrc in /content.')
    expect(loadConfigMock).toHaveBeenCalledWith('/content')
    expect(buildDefaultConfigMock).not.toHaveBeenCalled()
    expect(writeFileMock).not.toHaveBeenCalledWith('/content/mdsite.yml', expect.anything(), expect.anything())
    expect(copyFileMock).not.toHaveBeenCalled()
  })

  it('runInitCommand reports nothing to create when every file already exists', async () => {
    const existing = new Set<string>([
      '/content/mdsite.yml',
      '/content/.nvmrc',
      path.join('/content', '.renderer', 'package.json'),
      path.join('/content', '.renderer', 'package-lock.json')
    ])
    accessMock.mockImplementation(async (p) => {
      if (typeof p === 'string' && existing.has(p)) return
      throw new Error('missing')
    })
    readFileMock.mockResolvedValueOnce('user-line\n')

    await expect(runInitCommand('/content')).resolves.toBe(
      'All mdsite files already present in /content; nothing to create.'
    )
    expect(writeFileMock).not.toHaveBeenCalledWith('/content/mdsite.yml', expect.anything(), expect.anything())
    expect(writeFileMock).not.toHaveBeenCalledWith('/content/.nvmrc', expect.anything(), expect.anything())
    expect(copyFileMock).not.toHaveBeenCalled()
    expect(writeFileMock).toHaveBeenCalledWith('/content/.gitignore', expect.any(String), 'utf8')
  })

  it('runStartCommand starts the renderer in the foreground by default without runtime metadata', async () => {
    await expect(runStartCommand('/content')).resolves.toBeUndefined()

    expect(readRuntimeStateMock).not.toHaveBeenCalled()
    expect(getRuntimeLogPathMock).not.toHaveBeenCalled()
    expect(startRendererInBackgroundMock).not.toHaveBeenCalled()
    expect(writeRuntimeStateMock).not.toHaveBeenCalled()
    expect(ensureRendererDependenciesMock).toHaveBeenCalledWith('/renderer')
    expect(startRendererForegroundMock).toHaveBeenCalledWith('/renderer', { TEST: '1' })
  })

  it('runStartCommand rejects detached mode when an active start process is already running', async () => {
    readRuntimeStateMock.mockResolvedValueOnce({ kind: 'start', pid: 44 } as never)
    isProcessRunningMock.mockReturnValueOnce(true)

    await expect(runStartCommand('/content', { detached: true })).rejects.toThrow('mdsite live is already running with PID 44.')
  })

  it('runStartCommand starts detached renderer for stale state and persists fresh runtime metadata', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-10T12:34:56.000Z'))
    readRuntimeStateMock.mockResolvedValueOnce({ kind: 'start', pid: 44 } as never)
    isProcessRunningMock.mockReturnValueOnce(false)
    startRendererInBackgroundMock.mockResolvedValueOnce(777)

    await expect(runStartCommand('/content', { detached: true })).resolves.toBe(
      'mdsite live running in background (PID 777). Log: /content/.renderer/live.log'
    )
    expect(ensureRendererDependenciesMock).toHaveBeenCalledWith('/renderer')
    expect(waitForTcpPortMock).toHaveBeenCalledWith('localhost', 3000)
    expect(waitForTcpPortMock.mock.invocationCallOrder[0]).toBeGreaterThan(writeRuntimeStateMock.mock.invocationCallOrder[0] ?? 0)
    expect(openUrlInBrowserMock.mock.invocationCallOrder[0]).toBeGreaterThan(waitForTcpPortMock.mock.invocationCallOrder[0] ?? 0)
    expect(openUrlInBrowserMock).toHaveBeenCalledWith('http://localhost:3000')
    expect(writeRuntimeStateMock).toHaveBeenCalledWith('/content', loadedConfig.config, expect.objectContaining({
      kind: 'start',
      pid: 777,
      rendererDir: '/renderer',
      command: ['npm', 'run', 'dev'],
      startedAt: '2026-04-10T12:34:56.000Z'
    }))
  })

  it('runStartCommand uses the configured start host and port when opening detached start', async () => {
    readRuntimeStateMock.mockResolvedValueOnce(null)
    prepareRendererMock.mockResolvedValueOnce({
      rendererDir: '/renderer',
      rendererEnv: { HOST: '127.0.0.1', PORT: '4173', NUXT_HOST: 'start.local', NUXT_PORT: '4321' },
      rendererOutputDir: '/renderer/.output'
    })
    startRendererInBackgroundMock.mockResolvedValueOnce(778)

    await expect(runStartCommand('/content', { detached: true })).resolves.toBe(
      'mdsite live running in background (PID 778). Log: /content/.renderer/live.log'
    )
    expect(waitForRendererPortMock).toHaveBeenCalledWith('/content/.renderer/live.log', 4321)
    expect(waitForTcpPortMock).toHaveBeenCalledWith('start.local', 4321)
    expect(openUrlInBrowserMock).toHaveBeenCalledWith('http://start.local:4321')
  })

  it('runStartCommand opens the actual port when Nuxt falls back to the next free one in detached mode', async () => {
    readRuntimeStateMock.mockResolvedValueOnce(null)
    startRendererInBackgroundMock.mockResolvedValueOnce(7781)
    waitForRendererPortMock.mockResolvedValueOnce(3001)

    await expect(runStartCommand('/content', { detached: true })).resolves.toBe(
      'mdsite live running in background (PID 7781). Log: /content/.renderer/live.log'
    )
    expect(waitForRendererPortMock).toHaveBeenCalledWith('/content/.renderer/live.log', 3000)
    expect(waitForRendererPortMock.mock.invocationCallOrder[0]).toBeGreaterThan(writeRuntimeStateMock.mock.invocationCallOrder[0] ?? 0)
    expect(waitForTcpPortMock).toHaveBeenCalledWith('localhost', 3001)
    expect(openUrlInBrowserMock).toHaveBeenCalledWith('http://localhost:3001')
  })

  it('runStartCommand does not open the browser when detached start readiness times out', async () => {
    readRuntimeStateMock.mockResolvedValueOnce(null)
    startRendererInBackgroundMock.mockResolvedValueOnce(779)
    waitForTcpPortMock.mockResolvedValueOnce(false)

    await expect(runStartCommand('/content', { detached: true })).resolves.toBe(
      'mdsite live running in background (PID 779). Log: /content/.renderer/live.log'
    )
    expect(waitForTcpPortMock).toHaveBeenCalledWith('localhost', 3000)
    expect(openUrlInBrowserMock).not.toHaveBeenCalled()
  })

  it('runStartCommand keeps succeeding when detached start readiness checks fail', async () => {
    readRuntimeStateMock.mockResolvedValueOnce(null)
    startRendererInBackgroundMock.mockResolvedValueOnce(780)
    waitForTcpPortMock.mockRejectedValueOnce(new Error('connect failed'))

    await expect(runStartCommand('/content', { detached: true })).resolves.toBe(
      'mdsite live running in background (PID 780). Log: /content/.renderer/live.log'
    )
    expect(openUrlInBrowserMock).not.toHaveBeenCalled()
  })

  it('runStartCommand exposes the foreground renderer on the network when host is set', async () => {
    await expect(runStartCommand('/content', { host: '0.0.0.0' })).resolves.toBeUndefined()

    expect(startRendererForegroundMock).toHaveBeenCalledWith('/renderer', expect.objectContaining({
      TEST: '1',
      NUXT_HOST: '0.0.0.0',
      HOST: '0.0.0.0',
      NITRO_HOST: '0.0.0.0'
    }))
  })

  it('runStartCommand binds the detached renderer to a custom host when host is set', async () => {
    readRuntimeStateMock.mockResolvedValueOnce(null)
    startRendererInBackgroundMock.mockResolvedValueOnce(781)

    await expect(runStartCommand('/content', { detached: true, host: '0.0.0.0' })).resolves.toBe(
      'mdsite live running in background (PID 781). Log: /content/.renderer/live.log'
    )
    expect(startRendererInBackgroundMock).toHaveBeenCalledWith('/renderer', expect.objectContaining({
      NUXT_HOST: '0.0.0.0',
      HOST: '0.0.0.0',
      NITRO_HOST: '0.0.0.0'
    }), '/content/.renderer/live.log')
    expect(waitForTcpPortMock).toHaveBeenCalledWith('0.0.0.0', 3000)
    expect(openUrlInBrowserMock).toHaveBeenCalledWith('http://0.0.0.0:3000')
  })

  it('runPreviewCommand previews in the foreground by default without runtime metadata', async () => {
    await expect(runPreviewCommand('/content')).resolves.toBeUndefined()

    expect(readRuntimeStateMock).not.toHaveBeenCalled()
    expect(getRuntimeLogPathMock).not.toHaveBeenCalled()
    expect(previewRendererInBackgroundMock).not.toHaveBeenCalled()
    expect(writeRuntimeStateMock).not.toHaveBeenCalled()
    expect(waitForTcpPortMock).not.toHaveBeenCalled()
    expect(openUrlInBrowserMock).not.toHaveBeenCalled()
    expect(ensureRendererDependenciesMock).toHaveBeenCalledWith('/renderer')
    expect(ensurePreviewArtifactsMock).toHaveBeenCalledWith('/renderer/.output')
    expect(previewRendererForegroundMock).toHaveBeenCalledWith('/renderer', expect.objectContaining({
      TEST: '1',
      NUXT_HOST: 'localhost',
      NUXT_PORT: '3000',
      HOST: 'localhost',
      PORT: '3000',
      NITRO_HOST: 'localhost',
      NITRO_PORT: '3000'
    }))
  })

  it('runPreviewCommand rejects detached mode when an active preview process is already running', async () => {
    readRuntimeStateMock.mockResolvedValueOnce({ kind: 'preview', pid: 55 } as never)
    isProcessRunningMock.mockReturnValueOnce(true)

    await expect(runPreviewCommand('/content', { detached: true })).rejects.toThrow('mdsite static is already running with PID 55.')
  })

  it('runPreviewCommand enforces preview artifacts and persists preview runtime state in detached mode', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-10T13:00:00.000Z'))
    readRuntimeStateMock.mockResolvedValueOnce(null)
    previewRendererInBackgroundMock.mockResolvedValueOnce(888)

    await expect(runPreviewCommand('/content', { detached: true })).resolves.toBe(
      'mdsite static running in background (PID 888). URL: http://localhost:3000 Log: /content/.renderer/static.log'
    )
    expect(ensurePreviewArtifactsMock).toHaveBeenCalledWith('/renderer/.output')
    expect(ensurePreviewArtifactsMock.mock.invocationCallOrder[0]).toBeGreaterThan(ensureRendererDependenciesMock.mock.invocationCallOrder[0] ?? 0)
    expect(previewRendererInBackgroundMock).toHaveBeenCalledWith('/renderer', expect.objectContaining({
      TEST: '1',
      NUXT_HOST: 'localhost',
      NUXT_PORT: '3000',
      HOST: 'localhost',
      PORT: '3000',
      NITRO_HOST: 'localhost',
      NITRO_PORT: '3000'
    }), '/content/.renderer/static.log')
    expect(waitForTcpPortMock).toHaveBeenCalledWith('localhost', 3000)
    expect(waitForTcpPortMock.mock.invocationCallOrder[0]).toBeGreaterThan(writeRuntimeStateMock.mock.invocationCallOrder[0] ?? 0)
    expect(openUrlInBrowserMock.mock.invocationCallOrder[0]).toBeGreaterThan(waitForTcpPortMock.mock.invocationCallOrder[0] ?? 0)
    expect(openUrlInBrowserMock).toHaveBeenCalledWith('http://localhost:3000')
    expect(writeRuntimeStateMock).toHaveBeenCalledWith('/content', loadedConfig.config, expect.objectContaining({
      kind: 'preview',
      pid: 888,
      command: ['npm', 'run', 'preview'],
      startedAt: '2026-04-10T13:00:00.000Z'
    }))
  })

  it('runPreviewCommand prefers inherited preview host and port values for the detached preview URL', async () => {
    readRuntimeStateMock.mockResolvedValueOnce(null)
    prepareRendererMock.mockResolvedValueOnce({
      rendererDir: '/renderer',
      rendererEnv: { HOST: '127.0.0.1', PORT: '4173', NUXT_HOST: 'preview.local', NUXT_PORT: '4321' },
      rendererOutputDir: '/renderer/.output'
    })
    previewRendererInBackgroundMock.mockResolvedValueOnce(999)

    await expect(runPreviewCommand('/content', { detached: true })).resolves.toBe(
      'mdsite static running in background (PID 999). URL: http://preview.local:4321 Log: /content/.renderer/static.log'
    )
    expect(previewRendererInBackgroundMock).toHaveBeenCalledWith('/renderer', expect.objectContaining({
      HOST: 'preview.local',
      PORT: '4321',
      NUXT_HOST: 'preview.local',
      NUXT_PORT: '4321',
      NITRO_HOST: 'preview.local',
      NITRO_PORT: '4321'
    }), '/content/.renderer/static.log')
    expect(waitForRendererPortMock).toHaveBeenCalledWith('/content/.renderer/static.log', 4321)
    expect(waitForTcpPortMock).toHaveBeenCalledWith('preview.local', 4321)
    expect(openUrlInBrowserMock).toHaveBeenCalledWith('http://preview.local:4321')
  })

  it('runPreviewCommand opens the actual port when Nitro falls back to the next free one in detached mode', async () => {
    readRuntimeStateMock.mockResolvedValueOnce(null)
    previewRendererInBackgroundMock.mockResolvedValueOnce(9991)
    waitForRendererPortMock.mockResolvedValueOnce(3001)

    await expect(runPreviewCommand('/content', { detached: true })).resolves.toBe(
      'mdsite static running in background (PID 9991). URL: http://localhost:3001 Log: /content/.renderer/static.log'
    )
    expect(waitForRendererPortMock).toHaveBeenCalledWith('/content/.renderer/static.log', 3000)
    expect(waitForRendererPortMock.mock.invocationCallOrder[0]).toBeGreaterThan(writeRuntimeStateMock.mock.invocationCallOrder[0] ?? 0)
    expect(waitForTcpPortMock).toHaveBeenCalledWith('localhost', 3001)
    expect(openUrlInBrowserMock).toHaveBeenCalledWith('http://localhost:3001')
  })

  it('runPreviewCommand falls back to HOST and PORT when NUXT preview values are unset in detached mode', async () => {
    readRuntimeStateMock.mockResolvedValueOnce(null)
    prepareRendererMock.mockResolvedValueOnce({
      rendererDir: '/renderer',
      rendererEnv: { HOST: '127.0.0.1', PORT: '4173' },
      rendererOutputDir: '/renderer/.output'
    })
    previewRendererInBackgroundMock.mockResolvedValueOnce(1000)

    await expect(runPreviewCommand('/content', { detached: true })).resolves.toBe(
      'mdsite static running in background (PID 1000). URL: http://127.0.0.1:4173 Log: /content/.renderer/static.log'
    )
    expect(previewRendererInBackgroundMock).toHaveBeenCalledWith('/renderer', expect.objectContaining({
      HOST: '127.0.0.1',
      PORT: '4173',
      NUXT_HOST: '127.0.0.1',
      NUXT_PORT: '4173',
      NITRO_HOST: '127.0.0.1',
      NITRO_PORT: '4173'
    }), '/content/.renderer/static.log')
    expect(waitForTcpPortMock).toHaveBeenCalledWith('127.0.0.1', 4173)
    expect(openUrlInBrowserMock).toHaveBeenCalledWith('http://127.0.0.1:4173')
  })

  it('runPreviewCommand exposes the foreground renderer on the network when host is set', async () => {
    await expect(runPreviewCommand('/content', { host: '0.0.0.0' })).resolves.toBeUndefined()

    expect(previewRendererForegroundMock).toHaveBeenCalledWith('/renderer', expect.objectContaining({
      NUXT_HOST: '0.0.0.0',
      HOST: '0.0.0.0',
      NITRO_HOST: '0.0.0.0'
    }))
  })

  it('runPreviewCommand overrides inherited preview host when host is set in detached mode', async () => {
    readRuntimeStateMock.mockResolvedValueOnce(null)
    prepareRendererMock.mockResolvedValueOnce({
      rendererDir: '/renderer',
      rendererEnv: { HOST: '127.0.0.1', PORT: '4173', NUXT_HOST: 'preview.local', NUXT_PORT: '4321' },
      rendererOutputDir: '/renderer/.output'
    })
    previewRendererInBackgroundMock.mockResolvedValueOnce(1003)

    await expect(runPreviewCommand('/content', { detached: true, host: '0.0.0.0' })).resolves.toBe(
      'mdsite static running in background (PID 1003). URL: http://0.0.0.0:4321 Log: /content/.renderer/static.log'
    )
    expect(previewRendererInBackgroundMock).toHaveBeenCalledWith('/renderer', expect.objectContaining({
      NUXT_HOST: '0.0.0.0',
      HOST: '0.0.0.0',
      NITRO_HOST: '0.0.0.0',
      NUXT_PORT: '4321'
    }), '/content/.renderer/static.log')
    expect(waitForTcpPortMock).toHaveBeenCalledWith('0.0.0.0', 4321)
    expect(openUrlInBrowserMock).toHaveBeenCalledWith('http://0.0.0.0:4321')
  })

  it('runPreviewCommand does not open the browser when detached preview readiness times out', async () => {
    readRuntimeStateMock.mockResolvedValueOnce(null)
    previewRendererInBackgroundMock.mockResolvedValueOnce(1001)
    waitForTcpPortMock.mockResolvedValueOnce(false)

    await expect(runPreviewCommand('/content', { detached: true })).resolves.toBe(
      'mdsite static running in background (PID 1001). URL: http://localhost:3000 Log: /content/.renderer/static.log'
    )
    expect(waitForTcpPortMock).toHaveBeenCalledWith('localhost', 3000)
    expect(openUrlInBrowserMock).not.toHaveBeenCalled()
  })

  it('runPreviewCommand keeps succeeding when detached preview readiness checks fail', async () => {
    readRuntimeStateMock.mockResolvedValueOnce(null)
    previewRendererInBackgroundMock.mockResolvedValueOnce(1002)
    waitForTcpPortMock.mockRejectedValueOnce(new Error('connect failed'))

    await expect(runPreviewCommand('/content', { detached: true })).resolves.toBe(
      'mdsite static running in background (PID 1002). URL: http://localhost:3000 Log: /content/.renderer/static.log'
    )
    expect(openUrlInBrowserMock).not.toHaveBeenCalled()
  })

  it('runStartCommand auto-runs mdsite init when mdsite.yml is missing', async () => {
    accessMock.mockImplementation(async () => {
      throw new Error('missing')
    })
    buildDefaultConfigMock.mockResolvedValue(loadedConfig.config)
    serializeConfigMock.mockReturnValue('serialized-config')
    readFileMock.mockResolvedValueOnce('{}')
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(runStartCommand('/content')).resolves.toBeUndefined()

    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Missing mdsite.yml'))
    expect(writeFileMock).toHaveBeenCalledWith('/content/mdsite.yml', 'serialized-config', 'utf8')
    expect(loadConfigMock).toHaveBeenCalledWith('/content')
    expect(startRendererForegroundMock).toHaveBeenCalledWith('/renderer', { TEST: '1' })
    consoleSpy.mockRestore()
  })

  it('runStartCommand repairs a missing .nvmrc when mdsite.yml already exists', async () => {
    // mdsite.yml and .gitignore exist; only .nvmrc is missing.
    const existing = new Set<string>(['/content/mdsite.yml', '/content/.gitignore'])
    accessMock.mockImplementation(async (p) => {
      if (typeof p === 'string' && existing.has(p)) return
      throw new Error('missing')
    })
    readFileMock.mockResolvedValueOnce('user-line\n')
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(runStartCommand('/content')).resolves.toBeUndefined()

    // The repair created .nvmrc, not mdsite.yml (which already existed).
    expect(writeFileMock).toHaveBeenCalledWith('/content/.nvmrc', '24\n', 'utf8')
    expect(writeFileMock).not.toHaveBeenCalledWith('/content/mdsite.yml', expect.anything(), expect.anything())
    // The announcement message names the missing file(s).
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Missing'))
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('.nvmrc'))
    // Repair is non-disruptive: the renderer still starts.
    expect(startRendererForegroundMock).toHaveBeenCalledWith('/renderer', { TEST: '1' })
    consoleSpy.mockRestore()
  })

  it('runPreviewCommand auto-runs mdsite init when mdsite.yml is missing', async () => {
    accessMock.mockImplementation(async () => {
      throw new Error('missing')
    })
    buildDefaultConfigMock.mockResolvedValue(loadedConfig.config)
    serializeConfigMock.mockReturnValue('serialized-config')
    readFileMock.mockResolvedValueOnce('{}')
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(runPreviewCommand('/content')).resolves.toBeUndefined()

    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Missing mdsite.yml'))
    expect(writeFileMock).toHaveBeenCalledWith('/content/mdsite.yml', 'serialized-config', 'utf8')
    expect(loadConfigMock).toHaveBeenCalledWith('/content')
    expect(previewRendererForegroundMock).toHaveBeenCalledWith('/renderer', expect.objectContaining({ TEST: '1' }))
    consoleSpy.mockRestore()
  })

  it('runPreviewCommand auto-runs mdsite init when mdsite.yml is missing in detached mode', async () => {
    readRuntimeStateMock.mockResolvedValueOnce(null)
    accessMock.mockImplementation(async () => {
      throw new Error('missing')
    })
    buildDefaultConfigMock.mockResolvedValue(loadedConfig.config)
    serializeConfigMock.mockReturnValue('serialized-config')
    readFileMock.mockResolvedValueOnce('{}')
    previewRendererInBackgroundMock.mockResolvedValueOnce(5555)
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(runPreviewCommand('/content', { detached: true })).resolves.toBe(
      'mdsite static running in background (PID 5555). URL: http://localhost:3000 Log: /content/.renderer/static.log'
    )

    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Missing mdsite.yml'))
    expect(writeFileMock).toHaveBeenCalledWith('/content/mdsite.yml', 'serialized-config', 'utf8')
    expect(previewRendererInBackgroundMock).toHaveBeenCalledWith('/renderer', expect.objectContaining({ TEST: '1' }), '/content/.renderer/static.log')
    consoleSpy.mockRestore()
  })

  it('runGenerateCommand auto-runs mdsite init when mdsite.yml is missing', async () => {
    accessMock.mockImplementation(async () => {
      throw new Error('missing')
    })
    buildDefaultConfigMock.mockResolvedValue(loadedConfig.config)
    serializeConfigMock.mockReturnValue('serialized-config')
    readFileMock.mockResolvedValueOnce('{}')
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(runGenerateCommand('/content')).resolves.toBe('Generated site synced to /content/.output/public')

    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Missing mdsite.yml'))
    expect(writeFileMock).toHaveBeenCalledWith('/content/mdsite.yml', 'serialized-config', 'utf8')
    expect(loadConfigMock).toHaveBeenCalledWith('/content')
    expect(generateRendererMock).toHaveBeenCalledWith('/renderer', { TEST: '1' })
    consoleSpy.mockRestore()
  })

  it('runGenerateCommand repairs a missing .nvmrc when mdsite.yml already exists', async () => {
    // mdsite.yml and .gitignore exist; only .nvmrc is missing.
    const existing = new Set<string>(['/content/mdsite.yml', '/content/.gitignore'])
    accessMock.mockImplementation(async (p) => {
      if (typeof p === 'string' && existing.has(p)) return
      throw new Error('missing')
    })
    readFileMock.mockResolvedValueOnce('user-line\n')
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(runGenerateCommand('/content')).resolves.toBe('Generated site synced to /content/.output/public')

    // The repair created .nvmrc, not mdsite.yml (which already existed).
    expect(writeFileMock).toHaveBeenCalledWith('/content/.nvmrc', '24\n', 'utf8')
    expect(writeFileMock).not.toHaveBeenCalledWith('/content/mdsite.yml', expect.anything(), expect.anything())
    // The announcement message names the missing file(s).
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Missing'))
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('.nvmrc'))
    // Repair is non-disruptive: the renderer still generates.
    expect(generateRendererMock).toHaveBeenCalledWith('/renderer', { TEST: '1' })
    consoleSpy.mockRestore()
  })

  it('runPreviewCommand auto-runs mdsite generate when generated output is missing', async () => {
    hasPreviewArtifactsMock.mockResolvedValueOnce(false)
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(runPreviewCommand('/content')).resolves.toBeUndefined()

    expect(hasPreviewArtifactsMock).toHaveBeenCalledWith('/renderer/.output')
    expect(generateRendererMock).toHaveBeenCalledWith('/renderer', { TEST: '1' })
    expect(ensurePreviewArtifactsMock).toHaveBeenCalledWith('/renderer/.output')
    expect(previewRendererForegroundMock).toHaveBeenCalledWith('/renderer', expect.objectContaining({ TEST: '1' }))
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('No generated output found'))
    consoleSpy.mockRestore()
  })

  it('runPreviewCommand auto-runs mdsite generate in detached mode when generated output is missing', async () => {
    readRuntimeStateMock.mockResolvedValueOnce(null)
    hasPreviewArtifactsMock.mockResolvedValueOnce(false)
    previewRendererInBackgroundMock.mockResolvedValueOnce(1234)
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(runPreviewCommand('/content', { detached: true })).resolves.toBe(
      'mdsite static running in background (PID 1234). URL: http://localhost:3000 Log: /content/.renderer/static.log'
    )

    expect(hasPreviewArtifactsMock).toHaveBeenCalledWith('/renderer/.output')
    expect(generateRendererMock).toHaveBeenCalledWith('/renderer', { TEST: '1' })
    expect(previewRendererInBackgroundMock).toHaveBeenCalledWith('/renderer', expect.objectContaining({ TEST: '1' }), '/content/.renderer/static.log')
    consoleSpy.mockRestore()
  })

  it('runGenerateCommand syncs renderer output to the configured destination', async () => {
    await expect(runGenerateCommand('/content')).resolves.toBe('Generated site synced to /content/.output/public')

    expect(generateRendererMock).toHaveBeenCalledWith('/renderer', { TEST: '1' })
    expect(rmMock).toHaveBeenCalledWith('/content/.output/public', { recursive: true, force: true })
    expect(cpMock).toHaveBeenCalledWith('/renderer/.output/public', '/content/.output/public', { recursive: true, force: true })
  })

  it('runGenerateCommand surfaces sync failures with the destination path', async () => {
    cpMock.mockRejectedValueOnce(new Error('permission denied'))

    await expect(runGenerateCommand('/content')).rejects.toThrow(
      'Failed to sync generated output to /content/.output/public: permission denied'
    )
  })

  it('runStopCommand handles nothing-running, stopped, and stale-state cases', async () => {
    readRuntimeStateMock.mockResolvedValueOnce(null).mockResolvedValueOnce(null)
    await expect(runStopCommand('/content')).resolves.toBe('Nothing is running.')

    readRuntimeStateMock
      .mockResolvedValueOnce({ kind: 'start', pid: 11, processGroupId: 11 } as never)
      .mockResolvedValueOnce({ kind: 'preview', pid: 22, processGroupId: 22 } as never)
    stopProcessMock.mockResolvedValueOnce(true).mockResolvedValueOnce(false)

    await expect(runStopCommand('/content')).resolves.toBe(
      'Stopped start process 11. Removed stale preview state for PID 22.'
    )
    expect(clearRuntimeStateMock).toHaveBeenNthCalledWith(1, '/content', loadedConfig.config, 'start')
    expect(clearRuntimeStateMock).toHaveBeenNthCalledWith(2, '/content', loadedConfig.config, 'preview')
    expect(stopProcessMock).toHaveBeenNthCalledWith(1, 11, 11)
    expect(stopProcessMock).toHaveBeenNthCalledWith(2, 22, 22)
  })

  it('runStopCommand does not stop or clear processes when any runtime state is invalid', async () => {
    readRuntimeStateMock
      .mockRejectedValueOnce(new Error('Runtime state file /content/.renderer/live.json is malformed.'))
      .mockResolvedValueOnce({ kind: 'preview', pid: 22 } as never)

    await expect(runStopCommand('/content')).rejects.toThrow('/content/.renderer/live.json')
    expect(stopProcessMock).not.toHaveBeenCalled()
    expect(clearRuntimeStateMock).not.toHaveBeenCalled()
  })

  it('runCleanCommand removes both configured working dirs and reports both removals', async () => {
    // `.renderer` and `.output` are reported as existing; everything else throws on access().
    const existing = new Set<string>(['/content/.renderer', '/content/.output'])
    accessMock.mockImplementation(async (p) => {
      if (typeof p === 'string' && existing.has(p)) return
      throw new Error('missing')
    })
    // No active tracked start or preview processes.
    readRuntimeStateMock.mockResolvedValueOnce(null).mockResolvedValueOnce(null)

    await expect(runCleanCommand('/content')).resolves.toBe('Removed .renderer and .output from /content.')

    expect(rmMock).toHaveBeenCalledWith('/content/.renderer', { recursive: true, force: true })
    expect(rmMock).toHaveBeenCalledWith('/content/.output', { recursive: true, force: true })
  })

  it('runCleanCommand reports the single existing directory when only one of the two is present', async () => {
    const existing = new Set<string>(['/content/.output'])
    accessMock.mockImplementation(async (p) => {
      if (typeof p === 'string' && existing.has(p)) return
      throw new Error('missing')
    })
    readRuntimeStateMock.mockResolvedValueOnce(null).mockResolvedValueOnce(null)

    await expect(runCleanCommand('/content')).resolves.toBe('Removed .output from /content.')

    expect(rmMock).toHaveBeenCalledTimes(2)
    expect(rmMock).toHaveBeenCalledWith('/content/.renderer', { recursive: true, force: true })
    expect(rmMock).toHaveBeenCalledWith('/content/.output', { recursive: true, force: true })
  })

  it('runCleanCommand is a no-op when neither configured working dir exists', async () => {
    const existing = new Set<string>()
    accessMock.mockImplementation(async (p) => {
      if (typeof p === 'string' && existing.has(p)) return
      throw new Error('missing')
    })
    readRuntimeStateMock.mockResolvedValueOnce(null).mockResolvedValueOnce(null)

    await expect(runCleanCommand('/content')).resolves.toBe('Nothing to clean in /content.')

    // rm() is still called on both paths so force:true silently ignores missing dirs.
    expect(rmMock).toHaveBeenCalledTimes(2)
  })

  it('runCleanCommand refuses to delete the working dirs while a tracked start process is alive', async () => {
    readRuntimeStateMock
      .mockResolvedValueOnce({ kind: 'start', pid: 44 } as never)
      .mockResolvedValueOnce(null)
    isProcessRunningMock.mockReturnValueOnce(true)

    await expect(runCleanCommand('/content')).rejects.toThrow(
      'mdsite live is running with PID 44. Run `mdsite stop` before `mdsite clean`.'
    )
    expect(rmMock).not.toHaveBeenCalled()
  })

  it('runCleanCommand refuses to delete the working dirs while a tracked preview process is alive', async () => {
    readRuntimeStateMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ kind: 'preview', pid: 55 } as never)
    isProcessRunningMock.mockReturnValueOnce(true)

    await expect(runCleanCommand('/content')).rejects.toThrow(
      'mdsite static is running with PID 55. Run `mdsite stop` before `mdsite clean`.'
    )
    expect(rmMock).not.toHaveBeenCalled()
  })

  it('runCleanCommand ignores stale tracked state whose PID is no longer alive', async () => {
    const existing = new Set<string>(['/content/.renderer', '/content/.output'])
    accessMock.mockImplementation(async (p) => {
      if (typeof p === 'string' && existing.has(p)) return
      throw new Error('missing')
    })
    readRuntimeStateMock
      .mockResolvedValueOnce({ kind: 'start', pid: 44 } as never)
      .mockResolvedValueOnce({ kind: 'preview', pid: 55 } as never)
    isProcessRunningMock.mockReturnValue(false)

    await expect(runCleanCommand('/content')).resolves.toBe('Removed .renderer and .output from /content.')
    expect(rmMock).toHaveBeenCalledWith('/content/.renderer', { recursive: true, force: true })
    expect(rmMock).toHaveBeenCalledWith('/content/.output', { recursive: true, force: true })
  })

  it('runCleanCommand surfaces the missing-config error from loadMdsiteConfig', async () => {
    loadConfigMock.mockRejectedValueOnce(new Error('Missing mdsite.yml in /content. Run `mdsite init` first.'))

    await expect(runCleanCommand('/content')).rejects.toThrow(
      'Missing mdsite.yml in /content. Run `mdsite init` first.'
    )
    expect(rmMock).not.toHaveBeenCalled()
  })
})
