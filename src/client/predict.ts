/**
 * Client half of the prediction bridge.
 *
 * The browser cannot call a model, so the host service registered by this
 * package's node half (`nextPrompt/predict`) is mounted here through the
 * Typert Gateway and called with the conversation. Every failure is swallowed:
 * a missing host, an unmounted descriptor or a dead connection must never
 * disturb the composer.
 *
 * @module dsh-next-prompt/client/predict
 */

import { abortable } from '../hostRuntime.ts'

/** One role-tagged turn (mirrors the host contract). */
export interface WireTurn {
  readonly role: 'user' | 'assistant'
  readonly text: string
  readonly provider?: string
  readonly model?: string
}

/** One prediction request (mirrors the host contract). */
export interface PredictRequest {
  readonly turns: readonly WireTurn[]
  readonly context?: string
  readonly sessionId?: string
  readonly provider?: string
  readonly model?: string
  readonly effort?: string
  readonly temperature?: number
  readonly promptOverride?: string
}

/** One prediction result, including an intentional silence. */
export interface PredictResult {
  readonly text: string
  /** True when the scene yielded no legal candidates; do not retry as failure. */
  readonly empty?: boolean
  /** The scene the host accepted, used to tag metrics. */
  readonly scene?: string
  /** The shape of the accepted candidate. */
  readonly shape?: string
  /** Every candidate the model returned, for the metrics log. */
  readonly candidates?: readonly { readonly text: string; readonly shape: string }[]
}

/** One metrics event sent to the host for local persistence. */
export interface MetricEvent {
  readonly kind: 'shown' | 'accepted' | 'dismissed'
  readonly sessionId?: string
  readonly scene?: string
  readonly shape?: string
  readonly provider?: string
  readonly model?: string
  readonly length?: number
  readonly hash?: string
  readonly context?: string
  readonly candidate?: string
  readonly candidates?: readonly { readonly text: string; readonly shape: string }[]
}

/** One trace line from the host. */
export interface TraceEvent {
  readonly t: number
  readonly text: string
}

/** One selectable model route (mirrors the host contract). */
export interface ModelChoice {
  readonly provider: string
  readonly model: string
  readonly label: string
  /** The model's own name, without the vendor suffix the flat label carries. */
  readonly modelLabel?: string
  /** The vendor's display name, used as the option group heading. */
  readonly providerLabel?: string
  readonly efforts: readonly string[]
  readonly contextWindow?: number
}

/** Live pipeline status (mirrors the host contract). */
export interface PredictStatus {
  readonly active: boolean
  readonly error?: string
  readonly startedAt?: number
  readonly provider?: string
  readonly model?: string
  readonly effort?: string
  readonly thinking?: boolean
  readonly reasoning?: string
  readonly output?: string
  readonly scene?: 'options' | 'awaiting_action' | 'action_completed' | 'delivered' | 'unclear'
  readonly empty?: boolean
  readonly efforts?: readonly string[]
  readonly inputTokens?: number
  readonly contextWindow?: number
  readonly sessionId?: string
  readonly sessionProvider?: string
  readonly sessionModel?: string
  readonly events: readonly TraceEvent[]
}

/** The client Remote face this module consumes (structural: no runtime dep). */
interface RemoteFace {
  $mount?: (contribution: unknown) => Promise<unknown>
  nextPrompt?: {
    predict?: (request: PredictRequest, signal?: AbortSignal) => Promise<unknown>
    status?: () => Promise<unknown>
    note?: (note: string) => Promise<unknown>
    metric?: (event: MetricEvent) => Promise<unknown>
    models?: () => Promise<unknown>
    routeInfo?: (provider: string, model: string, sessionId: string) => Promise<unknown>
    watch?: (request: PredictRequest, signal?: AbortSignal) => Promise<unknown> | unknown
    observe?: (signal?: AbortSignal) => Promise<unknown> | unknown
  }
}

/**
 * A minimal strict codec. The consumer side only validates `mode === 'strict'`
 * (schema materialization happens on the host), so a pass-through schema keeps
 * this plugin free of a schema dependency.
 * @param typeSymbol - stable host-face symbol for diagnostics.
 * @returns one strict codec descriptor.
 */
function strictCodec(typeSymbol: string): {
  mode: 'strict'
  typeSymbol: string
  create: () => { safeParse: (value: unknown) => { success: true; data: unknown } }
} {
  return {
    mode: 'strict',
    typeSymbol,
    create: () => ({ safeParse: (value: unknown) => ({ success: true as const, data: value }) }),
  }
}

/** Hand-written consumer descriptors for this package's host face. */
const CONTRIBUTION = {
  package: 'dsh-next-prompt',
  descriptors: [
    {
      id: 'dsh-next-prompt#nextPrompt/predict',
      service: 'nextPrompt',
      namespace: 'nextPrompt',
      method: 'predict',
      cancellation: { parameter: 'signal' },
      invocation: { kind: 'direct' },
      parameters: [
        {
          name: 'request',
          wire: 'request',
          source: 'json',
          codec: strictCodec('dsh-next-prompt#nextPrompt/predict:request'),
        },
      ],
      result: strictCodec('dsh-next-prompt#nextPrompt/predict:result'),
    },
    {
      id: 'dsh-next-prompt#nextPrompt/status',
      service: 'nextPrompt',
      namespace: 'nextPrompt',
      method: 'status',
      invocation: { kind: 'direct' },
      parameters: [],
      result: strictCodec('dsh-next-prompt#nextPrompt/status:result'),
    },
    {
      id: 'dsh-next-prompt#nextPrompt/observe',
      service: 'nextPrompt',
      namespace: 'nextPrompt',
      method: 'observe',
      cancellation: { parameter: 'signal' },
      invocation: { kind: 'direct' },
      mode: 'stream',
      parameters: [],
      result: strictCodec('dsh-next-prompt#nextPrompt/observe:result'),
    },
    {
      id: 'dsh-next-prompt#nextPrompt/watch',
      service: 'nextPrompt',
      namespace: 'nextPrompt',
      method: 'watch',
      cancellation: { parameter: 'signal' },
      // `stream` delivers every yielded item as the host produced it.
      invocation: { kind: 'direct' },
      mode: 'stream',
      parameters: [
        {
          name: 'request',
          wire: 'request',
          source: 'json',
          codec: strictCodec('dsh-next-prompt#nextPrompt/watch:request'),
        },
      ],
      result: strictCodec('dsh-next-prompt#nextPrompt/watch:result'),
    },
    {
      id: 'dsh-next-prompt#nextPrompt/routeInfo',
      service: 'nextPrompt',
      namespace: 'nextPrompt',
      method: 'routeInfo',
      invocation: { kind: 'direct' },
      parameters: [
        {
          name: 'provider',
          wire: 'provider',
          source: 'json',
          codec: strictCodec('dsh-next-prompt#nextPrompt/routeInfo:provider'),
        },
        {
          name: 'model',
          wire: 'model',
          source: 'json',
          codec: strictCodec('dsh-next-prompt#nextPrompt/routeInfo:model'),
        },
        {
          name: 'sessionId',
          wire: 'sessionId',
          source: 'json',
          codec: strictCodec('dsh-next-prompt#nextPrompt/routeInfo:sessionId'),
        },
      ],
      result: strictCodec('dsh-next-prompt#nextPrompt/routeInfo:result'),
    },
    {
      id: 'dsh-next-prompt#nextPrompt/models',
      service: 'nextPrompt',
      namespace: 'nextPrompt',
      method: 'models',
      invocation: { kind: 'direct' },
      parameters: [],
      result: strictCodec('dsh-next-prompt#nextPrompt/models:result'),
    },
    {
      id: 'dsh-next-prompt#nextPrompt/note',
      service: 'nextPrompt',
      namespace: 'nextPrompt',
      method: 'note',
      invocation: { kind: 'direct' },
      parameters: [
        {
          name: 'note',
          wire: 'note',
          source: 'json',
          codec: strictCodec('dsh-next-prompt#nextPrompt/note:note'),
        },
      ],
      result: strictCodec('dsh-next-prompt#nextPrompt/note:result'),
    },
    {
      id: 'dsh-next-prompt#nextPrompt/metric',
      service: 'nextPrompt',
      namespace: 'nextPrompt',
      method: 'metric',
      invocation: { kind: 'direct' },
      parameters: [
        {
          name: 'event',
          wire: 'event',
          source: 'json',
          codec: strictCodec('dsh-next-prompt#nextPrompt/metric:event'),
        },
      ],
      result: strictCodec('dsh-next-prompt#nextPrompt/metric:result'),
    },
  ],
} as const

/** The mounted bridge. */
export interface PredictBridge {
  /**
   * Ask the host for a predicted next message.
   * @param request - turns plus the session whose route should predict.
   * @returns the predicted single-line message, or '' when unavailable.
   */
  predict(request: PredictRequest, signal?: AbortSignal): Promise<PredictResult>
  /** Live pipeline status for the trace popover, or null when unavailable. */
  status(): Promise<PredictStatus | null>
  /** Record a client-side gate for the trace (fire and forget). */
  note(text: string): void
  /** Append one composer metrics event to the host's local log. */
  metric(event: MetricEvent): void
  /** The model routes the user's own configuration offers. */
  models(): Promise<readonly ModelChoice[]>
  /**
   * Run a prediction and receive progress frames as they happen.
   * @param request - the composer's request.
   * @returns an async iterable of status frames; ends when the run does.
   */
  watch(request: PredictRequest, signal?: AbortSignal): AsyncIterable<PredictStatus>
  /** Follow the predictor without starting a run (the panel's subscription). */
  observe(signal?: AbortSignal): AsyncIterable<PredictStatus>
  /** One route's declared tiers and window, resolved on demand. */
  routeInfo(provider: string, model: string, sessionId: string): Promise<{
    efforts: readonly string[]
    contextWindow?: number
    provider?: string
    model?: string
    error?: string
  } | null>
}

/**
 * Mount this package's host face on the client Remote service.
 * @param ctx - a context with `remote` injected.
 * @returns true when the contribution mounted.
 */
export async function mountContribution(ctx: unknown): Promise<boolean> {
  const remote = (ctx as { remote?: Pick<RemoteFace, '$mount'> }).remote
  if (remote === undefined || typeof remote.$mount !== 'function') return false
  try {
    await remote.$mount(CONTRIBUTION)
    return true
  } catch (error) {
    console.warn('[dsh-next-prompt] prediction bridge unavailable:', error)
    return false
  }
}

/**
 * Unwrap the carrier's value (it may hand back the bare value or a RemoteResult).
 * @param raw - whatever the carrier returned.
 * @returns the value, or undefined.
 */
function unwrap<T>(raw: unknown): T | undefined {
  if (raw === undefined || raw === null || typeof raw !== 'object') return undefined
  if ('ok' in raw) {
    const wrapped = raw as { ok: boolean; value?: T }
    return wrapped.ok ? wrapped.value : undefined
  }
  return raw as T
}

/** Forward a transport stream with bounded local cancellation and disposal. */
function statusStream(open: (signal: AbortSignal) => unknown, signal?: AbortSignal): AsyncIterable<PredictStatus> {
  return {
    [Symbol.asyncIterator](): AsyncIterableIterator<PredictStatus> {
      const lifetime = new AbortController()
      let handle: { dispose?: () => void } | undefined
      let inner: AsyncIterator<unknown> | undefined
      let opening: Promise<void> | undefined
      let closed = false
      const done = (): IteratorResult<PredictStatus> => ({ done: true, value: undefined })
      const close = (): void => {
        if (closed) return
        closed = true
        lifetime.abort()
        signal?.removeEventListener('abort', close)
        try { handle?.dispose?.() } catch { /* transport already closed */ }
        try { void Promise.resolve(inner?.return?.()).catch(() => {}) } catch { /* iterator already closed */ }
      }
      if (signal?.aborted) close()
      else signal?.addEventListener('abort', close, { once: true })
      const ready = (): Promise<void> => {
        opening ??= Promise.resolve().then(() => open(lifetime.signal)).then((raw) => {
          const stream = raw as (AsyncIterable<unknown> & { dispose?: () => void }) | undefined
          handle = stream
          if (closed) { try { stream?.dispose?.() } catch { /* closed while opening */ }; return }
          if (stream === undefined || stream === null || typeof stream[Symbol.asyncIterator] !== 'function') { close(); return }
          inner = stream[Symbol.asyncIterator]()
        })
        return opening
      }
      return {
        [Symbol.asyncIterator]() { return this },
        async next(): Promise<IteratorResult<PredictStatus>> {
          if (closed) return done()
          try {
            await abortable(ready(), lifetime.signal)
            while (!closed && inner !== undefined) {
              const item = await abortable(Promise.resolve(inner.next()), lifetime.signal)
              if (item.done) { close(); return done() }
              const value = unwrap<PredictStatus>(item.value)
              if (value !== undefined && value !== null) return { done: false, value }
            }
          } catch { close() }
          return done()
        },
        async return(): Promise<IteratorResult<PredictStatus>> { close(); return done() },
      }
    },
  }
}

/**
 * Bind the mounted namespace service into a bridge.
 * @param ctx - a context with `remote.nextPrompt` injected.
 * @returns the bridge, or null when the namespace is not callable.
 */
export function createBridge(ctx: unknown): PredictBridge | null {
  // The namespace service key is `remote.<namespace>`; the dotted inject proxy
  // refuses a read from a context that did not declare it, so resolve it with
  // `ctx.get` instead (same lookup, no declaration requirement).
  const getService = (ctx as { get?: (key: string) => unknown }).get
  const api = typeof getService === 'function'
    ? getService.call(ctx, 'remote.nextPrompt') as RemoteFace['nextPrompt']
    : undefined
  const call = api?.predict
  if (typeof call !== 'function' || api === undefined) return null
  const statusCall = api.status
  const noteCall = api.note
  const metricCall = api.metric
  const modelsCall = api.models
  const routeInfoCall = api.routeInfo
  const watchCall = api.watch
  const observeCall = api.observe
  return {
    observe(signal?: AbortSignal): AsyncIterable<PredictStatus> {
      return statusStream((lifetime) => observeCall?.call(api, lifetime), signal)
    },
    watch(request: PredictRequest, signal?: AbortSignal): AsyncIterable<PredictStatus> {
      return statusStream((lifetime) => watchCall?.call(api, request, lifetime), signal)
    },
    async routeInfo(provider: string, model: string, sessionId: string) {
      if (typeof routeInfoCall !== 'function') return null
      try {
        return unwrap<{
          efforts: readonly string[]
          contextWindow?: number
          provider?: string
          model?: string
          error?: string
        }>(
          await (routeInfoCall as (p: string, m: string, s: string) => Promise<unknown>)
            .call(api, provider, model, sessionId),
        ) ?? null
      } catch {
        return null
      }
    },
    async models(): Promise<readonly ModelChoice[]> {
      if (typeof modelsCall !== 'function') return []
      try {
        return unwrap<ModelChoice[]>(await (modelsCall as () => Promise<unknown>).call(api)) ?? []
      } catch {
        return []
      }
    },
    note(text: string): void {
      if (typeof noteCall !== 'function') return
      try { void Promise.resolve((noteCall as (n: string) => Promise<unknown>).call(api, text)).catch(() => {}) } catch { /* trace only */ }
    },
    metric(event: MetricEvent): void {
      if (typeof metricCall !== 'function') return
      try { void Promise.resolve((metricCall as (e: MetricEvent) => Promise<unknown>).call(api, event)).catch(() => {}) } catch { /* metrics are advisory */ }
    },
    async predict(request: PredictRequest, signal?: AbortSignal): Promise<PredictResult> {
      try {
        // The request is the only JSON business argument; the descriptor
        // carries the optional AbortSignal as transport cancellation.
        if (signal?.aborted) return { text: '' }
        const pending = call.call(api, request, signal)
        const raw = signal === undefined ? await pending : await abortable(pending, signal)
        const value = unwrap<{
          text?: unknown
          empty?: unknown
          scene?: unknown
          shape?: unknown
          candidates?: unknown
        }>(raw)
        const answer = typeof value?.text === 'string' ? value.text.trim() : ''
        // The conversation often discusses this feature, so the model may append
        // its own "press →" instruction; it is UI copy, never user content.
        const candidates = Array.isArray(value?.candidates)
          ? value.candidates
            .filter((entry): entry is { text: string; shape: string } =>
              typeof entry === 'object' && entry !== null
              && typeof (entry as { text?: unknown }).text === 'string'
              && typeof (entry as { shape?: unknown }).shape === 'string')
            .map((entry) => ({ text: entry.text, shape: entry.shape }))
          : undefined
        return {
          text: answer
            .replace(/[\s，,。.；;：:]*按?\s*(?:Tab|tab|→|➡|->)\s*(?:键)?\s*(?:接受|确认|补全|采纳)[。.!！]?\s*$/u, '')
            .trim(),
          empty: value?.empty === true,
          ...(typeof value?.scene === 'string' ? { scene: value.scene } : {}),
          ...(typeof value?.shape === 'string' ? { shape: value.shape } : {}),
          ...(candidates === undefined ? {} : { candidates }),
        }
      } catch {
        // Offline host, rate limit, cancelled call: simply no suggestion.
        return { text: '' }
      }
    },
    async status(): Promise<PredictStatus | null> {
      if (typeof statusCall !== 'function') return null
      try {
        return unwrap<PredictStatus>(await statusCall.call(api)) ?? null
      } catch {
        // An older host half lacks the method: the popover says so.
        return null
      }
    },
  }
}

/** The mounted bridge for this page (set by the plugin apply, read by the composer entry). */
let activeBridge: PredictBridge | null = null
const bridgeListeners = new Set<() => void>()

/** Notify composer consumers when the host bridge becomes available or goes away. */
export function subscribeActiveBridge(listener: () => void): () => void {
  bridgeListeners.add(listener)
  return () => { bridgeListeners.delete(listener) }
}

/**
 * Publish the mounted bridge to the composer entry.
 * @param bridge - the mounted bridge, or null when unavailable.
 */
export function setActiveBridge(bridge: PredictBridge | null): void {
  if (activeBridge === bridge) return
  activeBridge = bridge
  for (const listener of bridgeListeners) listener()
}

/** The mounted bridge, or null when the host face is unavailable. */
export function getActiveBridge(): PredictBridge | null {
  return activeBridge
}
