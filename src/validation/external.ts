export interface ExternalValidationOptions {
  timeoutMs?: number
  fetch?: typeof globalThis.fetch
  onOutcome?: (outcome: ExternalLinkOutcome, index: number) => void
  getCachedStatus?: (url: string, index: number) => number | undefined
  cacheSuccess?: (url: string, index: number, status: number) => void
}

export type ExternalLinkOutcome =
  | { url: string; kind: 'ok'; status: number }
  | { url: string; kind: 'http-error'; status: number; message: string }
  | { url: string; kind: 'network-error'; message: string }
  | { url: string; kind: 'skipped' }

export interface ExternalValidationResult {
  outcomes: ExternalLinkOutcome[]
  connectivityError?: string
}

const connectivityUrl = 'http://connectivitycheck.gstatic.com/generate_204'
const defaultTimeoutMs = 5000

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function getStatus(url: string, timeoutMs: number, fetchFn: typeof globalThis.fetch): Promise<number> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined

  try {
    const request = Promise.resolve().then(() => fetchFn(url, {
      method: 'GET',
      signal: controller.signal
    })).then((response): number => {
      try {
        void response.body?.cancel().catch((): void => {})
      } catch {
        // Cancellation must not change the HTTP result.
      }
      return response.status
    })
    const timeout = new Promise<never>((_resolve, reject): void => {
      timer = setTimeout((): void => {
        reject(new Error(`Request timed out after ${timeoutMs} ms`))
        controller.abort()
      }, timeoutMs)
    })
    return await Promise.race([request, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export async function validateExternalLinks(
  urls: readonly string[],
  options: ExternalValidationOptions = {}
): Promise<ExternalValidationResult> {
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('timeoutMs must be a positive finite number')
  }

  const fetchFn = options.fetch ?? globalThis.fetch
  const outcomes: ExternalLinkOutcome[] = []
  const cache = new Map<string, ExternalLinkOutcome>()
  let connectivityError: string | undefined

  function recordOutcome(outcome: ExternalLinkOutcome): void {
    outcomes.push(outcome)
    options.onOutcome?.(outcome, outcomes.length - 1)
  }

  function recordNetworkOutcome(outcome: ExternalLinkOutcome): void {
    if (outcome.kind === 'ok') {
      try {
        options.cacheSuccess?.(outcome.url, outcomes.length, outcome.status)
      } catch {
        // Cache failures must not change validation results.
      }
    }
    recordOutcome(outcome)
  }

  for (const url of urls) {
    let cachedStatus: number | undefined
    try {
      cachedStatus = options.getCachedStatus?.(url, outcomes.length)
    } catch {
      // Cache failures must not change validation results.
    }
    if (cachedStatus !== undefined && Number.isInteger(cachedStatus) && cachedStatus >= 200 && cachedStatus <= 299) {
      recordOutcome({ url, kind: 'ok', status: cachedStatus })
      continue
    }

    if (connectivityError !== undefined) {
      recordOutcome({ url, kind: 'skipped' })
      continue
    }

    const cached = cache.get(url)
    if (cached !== undefined) {
      recordNetworkOutcome(cached)
      continue
    }

    let outcome: ExternalLinkOutcome
    try {
      const status = await getStatus(url, timeoutMs, fetchFn)
      outcome = status >= 200 && status <= 299
        ? { url, kind: 'ok', status }
        : { url, kind: 'http-error', status, message: `HTTP ${status} for ${url}` }
    } catch (error) {
      const targetError = describeError(error)
      try {
        await getStatus(connectivityUrl, timeoutMs, fetchFn)
        outcome = { url, kind: 'network-error', message: `Request to ${url} failed: ${targetError}` }
      } catch (probeError) {
        connectivityError = `Request to ${url} failed: ${targetError}; connectivity probe ${connectivityUrl} also failed: ${describeError(probeError)}`
        recordOutcome({ url, kind: 'skipped' })
        continue
      }
    }
    cache.set(url, outcome)
    recordNetworkOutcome(outcome)
  }

  return connectivityError === undefined ? { outcomes } : { outcomes, connectivityError }
}
