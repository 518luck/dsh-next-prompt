/** Small host primitives: event-driven snapshots, cancellation and capability caching. */

/** A bounded latest-value channel. Slow subscribers coalesce intermediate frames. */
export class LatestValue<T> {
  private readonly listeners = new Set<(value: T | undefined, closed: boolean) => void>()
  private ended = false
  private value: T
  constructor(value: T) { this.value = value }

  get subscriberCount(): number { return this.listeners.size }
  get current(): T { return this.value }

  publish(value: T): void {
    if (this.ended) return
    this.value = value
    for (const listener of this.listeners) listener(value, false)
  }

  close(): void {
    if (this.ended) return
    this.ended = true
    for (const listener of [...this.listeners]) listener(undefined, true)
    this.listeners.clear()
  }

  /** Return/abort releases a blocked next() immediately, without polling. */
  subscribe(signal?: AbortSignal): AsyncIterableIterator<T> {
    let buffered: T | undefined = this.value
    let hasValue = !signal?.aborted
    let ended = this.ended || signal?.aborted === true
    let waiting: ((value: IteratorResult<T>) => void) | undefined
    const done = (): IteratorResult<T> => ({ done: true, value: undefined })
    const cleanup = (): void => {
      this.listeners.delete(onChange)
      signal?.removeEventListener('abort', onAbort)
    }
    const onChange = (value: T | undefined, closed: boolean): void => {
      if (closed) {
        ended = true
        cleanup()
        if (waiting !== undefined) { const resolve = waiting; waiting = undefined; resolve(done()) }
      } else if (value !== undefined) {
        if (waiting !== undefined) { const resolve = waiting; waiting = undefined; resolve({ done: false, value }) }
        else { buffered = value; hasValue = true }
      }
    }
    const onAbort = (): void => {
      hasValue = false
      buffered = undefined
      onChange(undefined, true)
    }
    if (!ended) {
      this.listeners.add(onChange)
      signal?.addEventListener('abort', onAbort, { once: true })
    }
    return {
      [Symbol.asyncIterator]() { return this },
      next: (): Promise<IteratorResult<T>> => {
        if (hasValue) { hasValue = false; return Promise.resolve({ done: false, value: buffered as T }) }
        if (ended) return Promise.resolve(done())
        return new Promise<IteratorResult<T>>((resolve) => { waiting = resolve })
      },
      return: (): Promise<IteratorResult<T>> => { onAbort(); return Promise.resolve(done()) },
    }
  }
}

/** Shared in-flight work and short-lived values; failed loads are never cached. */
export class AsyncTtlCache<K, V> {
  private readonly values = new Map<K, { expires: number; promise: Promise<V> }>()
  private readonly ttlMs: number
  private readonly limit: number
  private readonly now: () => number
  constructor(ttlMs = 30000, limit = 128, now = Date.now) {
    this.ttlMs = ttlMs
    this.limit = limit
    this.now = now
  }

  get(key: K, load: () => Promise<V>): Promise<V> {
    const cached = this.values.get(key)
    if (cached !== undefined && cached.expires > this.now()) return cached.promise
    this.values.delete(key)
    while (this.values.size >= this.limit) {
      const first = this.values.keys().next()
      if (first.done) break
      this.values.delete(first.value)
    }
    const item = { expires: this.now() + this.ttlMs, promise: Promise.resolve().then(load) }
    this.values.set(key, item)
    void item.promise.catch(() => { if (this.values.get(key) === item) this.values.delete(key) })
    return item.promise
  }
}

/** A deadline failure is different from a user editing or leaving the session. */
export class PredictionTimeoutError extends Error {
  override name = 'PredictionTimeoutError'
}

/**
 * One event-driven deadline, allowing prefill and thinking before the answer.
 * Progress updates a timestamp; it does not create a timer for every token.
 */
export function streamDeadline(onTimeout: (error: PredictionTimeoutError) => void): {
  progress(): void
  dispose(): void
} {
  const FIRST_TOKEN_MS = 60000
  const IDLE_MS = 30000
  const MAX_CALL_MS = 180000
  const started = Date.now()
  let lastProgress: number | undefined
  let disposed = false
  let timer: ReturnType<typeof setTimeout>
  const check = (): void => {
    if (disposed) return
    const now = Date.now()
    const totalRemaining = started + MAX_CALL_MS - now
    const idleRemaining = lastProgress === undefined ? started + FIRST_TOKEN_MS - now : lastProgress + IDLE_MS - now
    if (totalRemaining <= 0 || idleRemaining <= 0) {
      disposed = true
      const message = totalRemaining <= 0 ? '预测超时：本次模型调用超过 180 秒。'
        : lastProgress === undefined ? '预测超时：等待模型首个内容超过 60 秒。'
        : '预测超时：模型连续 30 秒没有输出新内容。'
      onTimeout(new PredictionTimeoutError(message))
      return
    }
    timer = setTimeout(check, Math.min(totalRemaining, idleRemaining))
  }
  check()
  return {
    progress(): void {
      if (disposed) return
      const first = lastProgress === undefined
      lastProgress = Date.now()
      if (first) { clearTimeout(timer); check() }
    },
    dispose(): void { disposed = true; clearTimeout(timer) },
  }
}

/** Preserve timeout details while ordinary cancellation stays a benign abort. */
function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof PredictionTimeoutError ? signal.reason : new Error('prediction cancelled')
}

/** Cancel a wait even when a provider has not settled its operation yet. */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => {})
    return Promise.reject(abortReason(signal))
  }
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => { cleanup(); reject(abortReason(signal)) }
    const cleanup = (): void => { signal.removeEventListener('abort', abort) }
    signal.addEventListener('abort', abort, { once: true })
    promise.then((value) => { cleanup(); resolve(value) }, (error: unknown) => { cleanup(); reject(error) })
  })
}
