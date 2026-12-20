import { validateExternalLinks } from '../validation/external.js'
import { createExternalLinkCache } from '../validation/external-cache.js'
import type { ExternalLinkCache } from '../validation/external-cache.js'
import { collectLocalValidation } from '../validation/local.js'

function formatExternalMessage(destination: string, message: string): string {
  if (destination === '') {
    return message
  }

  let result = ''
  let start = 0
  let index = message.indexOf(destination, start)
  while (index !== -1) {
    const before = message[index - 1]
    const after = message[index + destination.length]
    const next = message[index + destination.length + 1]
    const startsToken = before === undefined || /[\s([{<"'`:]/.test(before)
    const endsToken = after === undefined || /[\s)\]}> "'`]/.test(after)
      || (/[.,;:!?]/.test(after) && (next === undefined || /[\s)\]}> "'`.,;:!?]/.test(next)))
    result += message.slice(start, index) + (startsToken && endsToken ? 'this URL' : destination)
    start = index + destination.length
    index = message.indexOf(destination, start)
  }
  return (result + message.slice(start)).replace(
    /^(HTTP \d{3}) for this URL(?=$|[\s)\]}> "'`]|[.,;:!?](?=$|[\s)\]}> "'`.,;:!?]))/,
    '$1',
  )
}

export async function testCommand(contentDir: string): Promise<void> {
  const files = new Map<string, { remaining: number, failed: boolean }>()
  let dotsOnLine = false
  function printDot(): void {
    process.stdout.write('.')
    dotsOnLine = true
  }
  function finishDots(): void {
    if (dotsOnLine) {
      process.stdout.write('\n')
      dotsOnLine = false
    }
  }
  const local = await collectLocalValidation(contentDir, (source, hasErrors, externalLinkCount): void => {
    files.set(source, { remaining: externalLinkCount, failed: hasErrors })
    if (!hasErrors && externalLinkCount === 0) printDot()
  })
  let cache: ExternalLinkCache | undefined
  try {
    cache = createExternalLinkCache({
      configDir: local.configDir,
      buildDir: local.buildDir,
      outputDir: local.outputDir
    })
  } catch {
    // Cache failures must not affect validation.
  }
  const external = await validateExternalLinks(local.externalLinks.map((link) => link.destination), {
    getCachedStatus: (url, index): number | undefined => {
      const source = local.externalLinks[index]?.source
      const content = source === undefined ? undefined : local.sourceContents.get(source)
      if (source === undefined || content === undefined) return undefined
      try {
        return cache?.get(source, content, url)
      } catch {
        return undefined
      }
    },
    cacheSuccess: (url, index, status): void => {
      const source = local.externalLinks[index]?.source
      const content = source === undefined ? undefined : local.sourceContents.get(source)
      if (source === undefined || content === undefined) return
      try {
        cache?.set(source, content, url, status)
      } catch {
        // Cache failures must not affect validation.
      }
    },
    onOutcome: (outcome, index): void => {
      const file = files.get(local.externalLinks[index].source)
      if (!file) return
      file.remaining--
      if (outcome.kind !== 'ok') file.failed = true
      if (file.remaining === 0 && !file.failed) printDot()
    }
  })
  let hasError = false
  let externalSuccessCount = 0
  let connectivityReported = false

  for (const diagnostic of local.diagnostics) {
    finishDots()
    const message = `${diagnostic.level === 'error' ? '❌' : '⚠️'} ${diagnostic.source}:${diagnostic.line}: ${diagnostic.destination}: ${diagnostic.message}`
    if (diagnostic.level === 'error') {
      console.error(message)
      hasError = true
    } else {
      console.warn(message)
    }
  }

  for (const [index, outcome] of external.outcomes.entries()) {
    const link = local.externalLinks[index]
    if (outcome.kind === 'ok') {
      externalSuccessCount += 1
    } else if (outcome.kind === 'http-error' || outcome.kind === 'network-error') {
      finishDots()
      console.error(`❌ ${link.source}:${link.line}: ${link.destination}: ${formatExternalMessage(link.destination, outcome.message)}`)
      hasError = true
    } else if (external.connectivityError !== undefined && !connectivityReported) {
      finishDots()
      console.error(`❌ ${link.source}:${link.line}: ${link.destination}: ${formatExternalMessage(link.destination, external.connectivityError)}`)
      connectivityReported = true
    }
  }

  if (hasError || external.connectivityError !== undefined) {
    process.exitCode = 1
  }
  finishDots()
  console.log(`Successful links: ${local.internalSuccessCount + externalSuccessCount}; checked files: ${local.checkedFiles}.`)
}
