import { validateExternalLinks } from '../validation/external.js'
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
  const local = await collectLocalValidation(contentDir)
  const external = await validateExternalLinks(local.externalLinks.map((link) => link.destination))
  let hasError = false
  let externalSuccessCount = 0
  let connectivityReported = false

  for (const diagnostic of local.diagnostics) {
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
      console.error(`❌ ${link.source}:${link.line}: ${link.destination}: ${formatExternalMessage(link.destination, outcome.message)}`)
      hasError = true
    } else if (external.connectivityError !== undefined && !connectivityReported) {
      console.error(`❌ ${link.source}:${link.line}: ${link.destination}: ${formatExternalMessage(link.destination, external.connectivityError)}`)
      connectivityReported = true
    }
  }

  if (hasError || external.connectivityError !== undefined) {
    process.exitCode = 1
  }
  console.log(`Successful links: ${local.internalSuccessCount + externalSuccessCount}; checked files: ${local.checkedFiles}.`)
}
