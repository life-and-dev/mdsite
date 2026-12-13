import type { MdsiteConfig } from './mdsite-config.js'

const defaultLightColors = {
  primary: '#0969da',
  secondary: '#656d76',
  selected: '#dbe3eb',
  error: '#d1242f',
  warning: '#bf8700',
  info: '#0969da',
  success: '#1a7f37',
  background: '#f6f8fa',
  surface: '#ffffff',
  'surface-rail': '#edf1f5',
  'surface-appbar': '#e4eaf0',
  'on-surface-rail': '#32302a',
  'on-surface-appbar': '#000000',
  'on-background': '#24292f',
  'on-surface': '#24292f',
  'on-primary': '#ffffff',
  'on-secondary': '#ffffff',
  'on-selectable': '#24292f',
  'on-selected': '#000000',
  'on-error': '#ffffff',
  'on-warning': '#ffffff',
  'on-info': '#ffffff',
  'on-success': '#ffffff',
  outline: '#d0d7de',
  'outline-bars': '#f3f4f6'
} satisfies Record<string, string>

const defaultDarkColors = {
  primary: '#58a6ff',
  secondary: '#8b949e',
  selected: '#313943',
  error: '#f85149',
  warning: '#d29922',
  info: '#58a6ff',
  success: '#3fb950',
  background: '#161b22',
  surface: '#0d1117',
  'surface-rail': '#1f252d',
  'surface-appbar': '#282f38',
  'on-surface-rail': '#ced0d6',
  'on-surface-appbar': '#ffffff',
  'on-background': '#c9d1d9',
  'on-surface': '#c9d1d9',
  'on-primary': '#0d1117',
  'on-secondary': '#0d1117',
  'on-selectable': '#c9d1d9',
  'on-selected': '#ffffff',
  'on-error': '#ffffff',
  'on-warning': '#ffffff',
  'on-info': '#ffffff',
  'on-success': '#ffffff',
  outline: '#30363d',
  'outline-bars': '#161b22'
} satisfies Record<string, string>

export interface DefaultConfigOverrides {
  favicon?: string
  sourceEdit?: string
  inputPath?: string
  canonical?: string
}

/**
 * Assemble a full default `MdsiteConfig`. The optional `overrides` carry
 * init-time auto-detected values (favicon, source-edit URL, input dir, canonical URL); any
 * field left unset defaults to `''` so the user can fill it in later.
 */
export function createDefaultMdsiteConfig(
  siteName: string,
  menu: MdsiteConfig['menu'],
  overrides: DefaultConfigOverrides = {}
): MdsiteConfig {
  return {
    features: {
      bibleTooltips: true,
      sourceEdit: overrides.sourceEdit ?? '',
      footer: []
    },
    menu,
    paths: {
      ignore: ['AGENTS.md', 'CLAUDE.md'],
      input: overrides.inputPath ?? '',
      build: '.mdsite',
      output: '.output'
    },
    site: {
      canonical: overrides.canonical ?? '',
      favicon: overrides.favicon ?? '',
      name: siteName
    },
    themes: {
      layout: {
        'menu-width': 320,
        'toc-width': 320
      },
      light: {
        colors: defaultLightColors
      },
      dark: {
        colors: defaultDarkColors
      }
    }
  }
}
