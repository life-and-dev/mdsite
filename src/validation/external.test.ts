import { afterEach, describe, expect, it, vi } from 'vitest'
import { validateExternalLinks, type ExternalLinkOutcome } from './external.js'

const probeUrl = 'http://connectivitycheck.gstatic.com/generate_204'

function response(status: number, cancel = vi.fn().mockResolvedValue(undefined)): Response {
  return { status, body: { cancel } } as unknown as Response
}

function deferred<T>(): { promise: Promise<T>, resolve: (value: T) => void, reject: (reason: Error) => void } {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

describe('validateExternalLinks', () => {
  afterEach((): void => {
    vi.useRealTimers()
  })

  it('classifies status boundaries, preserves order, and uses GET', async () => {
    const statuses = [200, 204, 401, 404, 199, 299, 300]
    const urls = statuses.map((status): string => `https://example.com/${status}`)
    const fetch = vi.fn<typeof globalThis.fetch>()
    for (const status of statuses) fetch.mockResolvedValueOnce(response(status))

    const result = await validateExternalLinks(urls, { fetch })

    expect(result).toEqual({
      outcomes: statuses.map((status, index) => status >= 200 && status <= 299
        ? { url: urls[index], kind: 'ok', status }
        : { url: urls[index], kind: 'http-error', status, message: `HTTP ${status} for ${urls[index]}` })
    })
    expect(fetch).toHaveBeenCalledTimes(urls.length)
    for (const [index, call] of fetch.mock.calls.entries()) {
      expect(call[0]).toBe(urls[index])
      expect(call[1]).toEqual({ method: 'GET', signal: expect.any(AbortSignal) })
    }
  })

  it('caches exact URLs for successes and HTTP errors without changing occurrence order', async () => {
    const ok = 'https://example.com/ok'
    const missing = 'https://example.com/missing'
    const distinct = 'https://example.com/ok/'
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(response(404))
      .mockResolvedValueOnce(response(204))

    const result = await validateExternalLinks([ok, missing, ok, distinct, missing], { fetch })

    expect(result.outcomes).toEqual([
      { url: ok, kind: 'ok', status: 200 },
      { url: missing, kind: 'http-error', status: 404, message: `HTTP 404 for ${missing}` },
      { url: ok, kind: 'ok', status: 200 },
      { url: distinct, kind: 'ok', status: 204 },
      { url: missing, kind: 'http-error', status: 404, message: `HTTP 404 for ${missing}` }
    ])
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([ok, missing, distinct])
  })

  it('streams ordered outcomes, including cache hits, before a later request resolves', async () => {
    const ok = 'https://example.com/ok'
    const missing = 'https://example.com/missing'
    const slow = 'https://example.com/slow'
    const gate = deferred<Response>()
    const started = deferred<void>()
    const events: Array<[ExternalLinkOutcome, number]> = []
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(response(404))
      .mockImplementationOnce(() => { started.resolve(); return gate.promise })

    const pending = validateExternalLinks([ok, missing, ok, missing, slow], {
      fetch,
      onOutcome: (outcome, index): void => { events.push([outcome, index]) }
    })
    await started.promise
    expect(events).toEqual([
      [{ url: ok, kind: 'ok', status: 200 }, 0],
      [{ url: missing, kind: 'http-error', status: 404, message: `HTTP 404 for ${missing}` }, 1],
      [{ url: ok, kind: 'ok', status: 200 }, 2],
      [{ url: missing, kind: 'http-error', status: 404, message: `HTTP 404 for ${missing}` }, 3]
    ])
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([ok, missing, slow])
    gate.resolve(response(204))
    const result = await pending
    expect(events[4]).toEqual([{ url: slow, kind: 'ok', status: 204 }, 4])
    expect(result.outcomes).toEqual(events.map(([outcome]) => outcome))
  })

  it('streams skipped outcomes only after the connectivity probe fails', async () => {
    const ok = 'https://example.com/ok'
    const failed = 'https://example.com/failed'
    const later = 'https://example.com/later'
    const probe = deferred<Response>()
    const started = deferred<void>()
    const events: Array<[ExternalLinkOutcome, number]> = []
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(response(200))
      .mockRejectedValueOnce(new Error('target down'))
      .mockImplementationOnce(() => { started.resolve(); return probe.promise })

    const pending = validateExternalLinks([ok, failed, ok, later], {
      fetch,
      onOutcome: (outcome, index): void => { events.push([outcome, index]) }
    })
    await started.promise
    expect(events).toEqual([[{ url: ok, kind: 'ok', status: 200 }, 0]])
    probe.reject(new Error('probe down'))
    const result = await pending
    expect(events).toEqual([
      [{ url: ok, kind: 'ok', status: 200 }, 0],
      [{ url: failed, kind: 'skipped' }, 1],
      [{ url: ok, kind: 'skipped' }, 2],
      [{ url: later, kind: 'skipped' }, 3]
    ])
    expect(result.outcomes).toEqual(events.map(([outcome]) => outcome))
    expect(result.connectivityError).toContain('probe down')
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([ok, failed, probeUrl])
  })

  it.each([204, 503])('treats probe status %i as online and caches target network errors', async (status) => {
    const url = 'https://example.com/unreachable'
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockRejectedValueOnce(new Error('connection refused'))
      .mockResolvedValueOnce(response(status))

    const result = await validateExternalLinks([url, url], { fetch })

    expect(result).toEqual({
      outcomes: [
        { url, kind: 'network-error', message: `Request to ${url} failed: connection refused` },
        { url, kind: 'network-error', message: `Request to ${url} failed: connection refused` }
      ]
    })
    expect(fetch.mock.calls.map(([input]) => input)).toEqual([url, probeUrl])
    expect(fetch.mock.calls[1]?.[1]).toEqual({ method: 'GET', signal: expect.any(AbortSignal) })
  })

  it('stops on outage, preserves earlier results, and skips cached and unvisited URLs', async () => {
    const ok = 'https://example.com/ok'
    const failed = 'https://example.com/failed'
    const later = 'https://example.com/later'
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(response(200))
      .mockRejectedValueOnce(new Error('target down'))
      .mockRejectedValueOnce(new Error('probe down'))

    const result = await validateExternalLinks([ok, failed, ok, later], { fetch })

    expect(result).toEqual({
      outcomes: [
        { url: ok, kind: 'ok', status: 200 },
        { url: failed, kind: 'skipped' },
        { url: ok, kind: 'skipped' },
        { url: later, kind: 'skipped' }
      ],
      connectivityError: `Request to ${failed} failed: target down; connectivity probe ${probeUrl} also failed: probe down`
    })
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([ok, failed, probeUrl])
  })

  it('cancels target and probe bodies even when cancellation rejects or throws', async () => {
    const cancelOk = vi.fn().mockRejectedValue(new Error('cancel rejected'))
    const cancelError = vi.fn((): Promise<void> => { throw new Error('cancel failed') })
    const cancelProbe = vi.fn().mockResolvedValue(undefined)
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(response(200, cancelOk))
      .mockResolvedValueOnce(response(404, cancelError))
      .mockRejectedValueOnce(new Error('offline target'))
      .mockResolvedValueOnce(response(503, cancelProbe))
    const urls = ['https://example.com/ok', 'https://example.com/404', 'https://example.com/fail']

    const result = await validateExternalLinks(urls, { fetch })

    expect(result.outcomes.map((outcome) => outcome.kind)).toEqual(['ok', 'http-error', 'network-error'])
    expect(cancelOk).toHaveBeenCalledOnce()
    expect(cancelError).toHaveBeenCalledOnce()
    expect(cancelProbe).toHaveBeenCalledOnce()
  })

  it('does not fetch for empty input', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    expect(await validateExternalLinks([], { fetch })).toEqual({ outcomes: [] })
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([0, -1, NaN, Infinity, -Infinity])('rejects invalid timeout %s before fetching', async (timeoutMs) => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    await expect(validateExternalLinks(['https://example.com'], { fetch, timeoutMs }))
      .rejects.toThrow('timeoutMs must be a positive finite number')
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    { timeoutMs: undefined, deadline: 5000 },
    { timeoutMs: 25, deadline: 25 }
  ])('times out and aborts a target at $deadline ms even if fetch ignores abort', async ({ timeoutMs, deadline }) => {
    vi.useFakeTimers()
    const url = 'https://example.com/slow'
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(() => new Promise<Response>(() => {}))
      .mockResolvedValueOnce(response(204))

    const pending = validateExternalLinks([url], { fetch, timeoutMs })
    await vi.advanceTimersByTimeAsync(deadline - 1)
    expect(fetch).toHaveBeenCalledTimes(1)
    const signal = fetch.mock.calls[0]?.[1]?.signal
    expect(signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)

    expect(signal?.aborted).toBe(true)
    expect(await pending).toEqual({
      outcomes: [{ url, kind: 'network-error', message: `Request to ${url} failed: Request timed out after ${deadline} ms` }]
    })
    expect(fetch.mock.calls.map(([input]) => input)).toEqual([url, probeUrl])
  })

  it.each([
    { timeoutMs: undefined, deadline: 5000 },
    { timeoutMs: 25, deadline: 25 }
  ])('times out and aborts a connectivity probe at $deadline ms', async ({ timeoutMs, deadline }) => {
    vi.useFakeTimers()
    const url = 'https://example.com/failed'
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockRejectedValueOnce(new Error('target failed'))
      .mockImplementationOnce(() => new Promise<Response>(() => {}))

    const pending = validateExternalLinks([url, 'https://example.com/later'], { fetch, timeoutMs })
    await vi.advanceTimersByTimeAsync(0)
    expect(fetch).toHaveBeenCalledTimes(2)
    const signal = fetch.mock.calls[1]?.[1]?.signal
    await vi.advanceTimersByTimeAsync(deadline - 1)
    expect(signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)

    expect(signal?.aborted).toBe(true)
    expect(await pending).toEqual({
      outcomes: [{ url, kind: 'skipped' }, { url: 'https://example.com/later', kind: 'skipped' }],
      connectivityError: `Request to ${url} failed: target failed; connectivity probe ${probeUrl} also failed: Request timed out after ${deadline} ms`
    })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('clears request timers after successful target and probe responses', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(response(200))
      .mockRejectedValueOnce(new Error('target failed'))
      .mockResolvedValueOnce(response(204))

    const result = await validateExternalLinks(['https://example.com/ok', 'https://example.com/failed'], { fetch })

    expect(result.outcomes.map((outcome) => outcome.kind)).toEqual(['ok', 'network-error'])
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(0)
  })
})
