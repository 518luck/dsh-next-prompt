/**
 * Client half of the prediction bridge.
 *
 * The browser cannot call a model, so the host service registered by this
 * package's node half (`nextPrompt/predict`) is mounted here through the
 * Typert Gateway and called with the conversation. Every failure is swallowed:
 * a missing host, an unmounted descriptor or a dead connection must never
 * disturb the composer.
 *
 * @module dsh-next-suggestion/client/predict
 */

import type { PreferenceHints } from '../config.ts'
import { metricId, type MetricInput, type PredictionUsage } from '../metrics.ts'
import type { StorageTarget, StorageUsage } from '../recordTypes.ts'
import type { LearningChange, LearningFrame } from '../learningState.ts'
import type { Intent, PreviousLabels, Scene, Shape } from '../prompt.ts'
import { abortable } from '../hostRuntime.ts'

/** One role-tagged turn (mirrors the host contract). */
export interface WireTurn {
  readonly role: 'user' | 'assistant'
  readonly text: string
  readonly replyId?: string
  readonly provider?: string
  readonly model?: string
}

/** One prediction request (mirrors the host contract). */
export interface PredictRequest {
  readonly mode?: 'auto' | 'manual'
  readonly captureId?: string
  readonly replyId?: string
  readonly includeLearning?: boolean
  readonly deriveOnly?: boolean
  readonly turns: readonly WireTurn[]
  readonly context?: string
  readonly sessionId?: string
  readonly provider?: string
  readonly model?: string
  readonly effort?: string
  readonly temperature?: number
  readonly promptOverride?: string
  readonly preferenceHints?: PreferenceHints
}

type CacheLookup = Pick<PredictRequest, 'sessionId' | 'replyId' | 'turns'>

/** One prediction result, including an intentional silence. */
export interface PredictResult {
  readonly sourceRecordId?: string
  readonly previous?: PreviousLabels
  readonly usage?: PredictionUsage
  readonly text: string
  /** True when the model explicitly returned empty text. */
  readonly empty?: boolean
  /** The scene the host accepted, used to tag metrics. */
  readonly scene?: string
  /** The shape of the accepted candidate. */
  readonly shape?: string
  readonly intent?: string
}

/** One metrics event sent to the host for local persistence. */
export type MetricEvent = MetricInput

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
  readonly previous?: PreviousLabels
  readonly usage?: PredictionUsage
  readonly active: boolean
  readonly error?: string
  readonly startedAt?: number
  readonly provider?: string
  readonly model?: string
  readonly effort?: string
  readonly thinking?: boolean
  readonly reasoning?: string
  readonly output?: string
  readonly mode?: 'auto' | 'manual'
  readonly shape?: Shape
  readonly intent?: Intent
  readonly learningSamples?: { style: number; intent: number }
  readonly scene?: Scene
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
    cachedPrediction?: (request: CacheLookup) => Promise<unknown>
    status?: () => Promise<unknown>
    note?: (note: string) => Promise<unknown>
    metric?: (event: MetricEvent) => Promise<unknown>
    storageUsage?: () => Promise<unknown>
    clearStorage?: (target: StorageTarget) => Promise<unknown>
    models?: () => Promise<unknown>
    routeInfo?: (provider: string, model: string, sessionId: string) => Promise<unknown>
    watch?: (request: PredictRequest, signal?: AbortSignal) => Promise<unknown> | unknown
    observe?: (signal?: AbortSignal) => Promise<unknown> | unknown
    observeLearning?: (signal?: AbortSignal) => Promise<unknown> | unknown
    updateLearning?: (change: LearningChange) => Promise<unknown>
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
  package: 'dsh-next-suggestion',
  descriptors: [
    {
      id: 'dsh-next-suggestion#nextPrompt/storageUsage',
      service: 'nextPrompt',
      namespace: 'nextPrompt',
      method: 'storageUsage',
      invocation: { kind: 'direct' },
      parameters: [],
      result: strictCodec('dsh-next-suggestion#nextPrompt/storageUsage:result'),
    },
    {
      id: 'dsh-next-suggestion#nextPrompt/clearStorage',
      service: 'nextPrompt',
      namespace: 'nextPrompt',
      method: 'clearStorage',
      invocation: { kind: 'direct' },
      parameters: [
        { name: 'target', wire: 'target', source: 'json', codec: strictCodec('dsh-next-suggestion#nextPrompt/clearStorage:target') },
      ],
      result: strictCodec('dsh-next-suggestion#nextPrompt/clearStorage:result'),
    },
    {
      id: 'dsh-next-suggestion#nextPrompt/observeLearning',
      service: 'nextPrompt',
      namespace: 'nextPrompt',
      method: 'observeLearning',
      cancellation: { parameter: 'signal' },
      invocation: { kind: 'direct' },
      mode: 'stream',
      parameters: [],
      result: strictCodec('dsh-next-suggestion#nextPrompt/observeLearning:result'),
    },
    {
      id: 'dsh-next-suggestion#nextPrompt/updateLearning',
      service: 'nextPrompt',
      namespace: 'nextPrompt',
      method: 'updateLearning',
      invocation: { kind: 'direct' },
      parameters: [
        { name: 'change', wire: 'change', source: 'json', codec: strictCodec('dsh-next-suggestion#nextPrompt/updateLearning:change') },
      ],
      result: strictCodec('dsh-next-suggestion#nextPrompt/updateLearning:result'),
    },
    {
      id: 'dsh-next-suggestion#nextPrompt/predict',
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
          codec: strictCodec('dsh-next-suggestion#nextPrompt/predict:request'),
        },
      ],
      result: strictCodec('dsh-next-suggestion#nextPrompt/predict:result'),
    },
    {
      id: 'dsh-next-suggestion#nextPrompt/cachedPrediction',
      service: 'nextPrompt',
      namespace: 'nextPrompt',
      method: 'cachedPrediction',
      invocation: { kind: 'direct' },
      parameters: [
        { name: 'request', wire: 'request', source: 'json', codec: strictCodec('dsh-next-suggestion#nextPrompt/cachedPrediction:request') },
      ],
      result: strictCodec('dsh-next-suggestion#nextPrompt/cachedPrediction:result'),
    },
    {
      id: 'dsh-next-suggestion#nextPrompt/status',
      service: 'nextPrompt',
      namespace: 'nextPrompt',
      method: 'status',
      invocation: { kind: 'direct' },
      parameters: [],
      result: strictCodec('dsh-next-suggestion#nextPrompt/status:result'),
    },
    {
      id: 'dsh-next-suggestion#nextPrompt/observe',
      service: 'nextPrompt',
      namespace: 'nextPrompt',
      method: 'observe',
      cancellation: { parameter: 'signal' },
      invocation: { kind: 'direct' },
      mode: 'stream',
      parameters: [],
      result: strictCodec('dsh-next-suggestion#nextPrompt/observe:result'),
    },
    {
      id: 'dsh-next-suggestion#nextPrompt/watch',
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
          codec: strictCodec('dsh-next-suggestion#nextPrompt/watch:request'),
        },
      ],
      result: strictCodec('dsh-next-suggestion#nextPrompt/watch:result'),
    },
    {
      id: 'dsh-next-suggestion#nextPrompt/routeInfo',
      service: 'nextPrompt',
      namespace: 'nextPrompt',
      method: 'routeInfo',
      invocation: { kind: 'direct' },
      parameters: [
        {
          name: 'provider',
          wire: 'provider',
          source: 'json',
          codec: strictCodec('dsh-next-suggestion#nextPrompt/routeInfo:provider'),
        },
        {
          name: 'model',
          wire: 'model',
          source: 'json',
          codec: strictCodec('dsh-next-suggestion#nextPrompt/routeInfo:model'),
        },
        {
          name: 'sessionId',
          wire: 'sessionId',
          source: 'json',
          codec: strictCodec('dsh-next-suggestion#nextPrompt/routeInfo:sessionId'),
        },
      ],
      result: strictCodec('dsh-next-suggestion#nextPrompt/routeInfo:result'),
    },
    {
      id: 'dsh-next-suggestion#nextPrompt/models',
      service: 'nextPrompt',
      namespace: 'nextPrompt',
      method: 'models',
      invocation: { kind: 'direct' },
      parameters: [],
      result: strictCodec('dsh-next-suggestion#nextPrompt/models:result'),
    },
    {
      id: 'dsh-next-suggestion#nextPrompt/note',
      service: 'nextPrompt',
      namespace: 'nextPrompt',
      method: 'note',
      invocation: { kind: 'direct' },
      parameters: [
        {
          name: 'note',
          wire: 'note',
          source: 'json',
          codec: strictCodec('dsh-next-suggestion#nextPrompt/note:note'),
        },
      ],
      result: strictCodec('dsh-next-suggestion#nextPrompt/note:result'),
    },
    {
      id: 'dsh-next-suggestion#nextPrompt/metric',
      service: 'nextPrompt',
      namespace: 'nextPrompt',
      method: 'metric',
      invocation: { kind: 'direct' },
      parameters: [
        {
          name: 'event',
          wire: 'event',
          source: 'json',
          codec: strictCodec('dsh-next-suggestion#nextPrompt/metric:event'),
        },
      ],
      result: strictCodec('dsh-next-suggestion#nextPrompt/metric:result'),
    },
  ],
} as const

/** The selected prediction route and the session's own route can differ. */
export interface RouteInfo {
  readonly efforts: readonly string[]
  readonly contextWindow?: number
  readonly provider?: string
  readonly model?: string
  readonly sessionProvider?: string
  readonly sessionModel?: string
  readonly error?: string
}

/** The mounted bridge. */
export interface PredictBridge {
  storageUsage(): Promise<StorageUsage>
  clearStorage(target: StorageTarget): Promise<StorageUsage>
  observeLearning(signal?: AbortSignal): AsyncIterable<LearningFrame>
  updateLearning(change: LearningChange): Promise<boolean>
  /**
   * Ask the host for a predicted next message.
   * @param request - turns plus the session whose route should predict.
   * @returns the predicted single-line message, or '' when unavailable.
   */
  predict(request: PredictRequest, signal?: AbortSignal): Promise<PredictResult>
  /** Recover the result for this exact reply without calling a model. */
  cachedPrediction(request: CacheLookup): Promise<string | undefined>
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
  routeInfo(provider: string, model: string, sessionId: string): Promise<RouteInfo | null>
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
    console.warn('[dsh-next-suggestion] prediction bridge unavailable:', error)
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
function remoteStream<T>(open: (signal: AbortSignal) => unknown, signal?: AbortSignal): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator](): AsyncIterableIterator<T> {
      const lifetime = new AbortController()
      let handle: { dispose?: () => void } | undefined
      let inner: AsyncIterator<unknown> | undefined
      let opening: Promise<void> | undefined
      let closed = false
      // The stream's close event releases outstanding reads, even if the
      // transport never resolves next(). No per-frame abort listeners.
      const waiting = new Set<(result: IteratorResult<unknown>) => void>()
      const done = (): IteratorResult<T> => ({ done: true, value: undefined })
      const close = (): void => {
        if (closed) return
        closed = true
        lifetime.abort()
        for (const finish of waiting) finish(done())
        waiting.clear()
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
        async next(): Promise<IteratorResult<T>> {
          if (closed) return done()
          try {
            if (!inner) await abortable(ready(), lifetime.signal)
            while (!closed && inner !== undefined) {
              const reader = inner
              let finish!: (result: IteratorResult<unknown>) => void
              const item = await new Promise<IteratorResult<unknown>>((resolve, reject) => {
                finish = resolve
                waiting.add(finish)
                Promise.resolve(reader.next()).then(resolve, reject)
              })
              waiting.delete(finish)
              if (closed || item.done) { close(); return done() }
              const value = unwrap<T>(item.value)
              if (value !== undefined && value !== null) return { done: false, value }
            }
          } catch { close() }
          return done()
        },
        async return(): Promise<IteratorResult<T>> { close(); return done() },
      }
    },
  }
}

/**
 * Bind the mounted namespace service into a bridge.
 * @param ctx - a context with `remote:nextPrompt` injected.
 * @returns the bridge, or null when the namespace is not callable.
 */
export function createBridge(ctx: unknown): PredictBridge | null {
  // The namespace service key is `remote:<namespace>` (0.4.0+; the old dotted
  // spelling is only a deprecated alias). The dotted inject proxy refuses a
  // read from a context that did not declare it, so resolve it with `ctx.get`
  // instead (same lookup, no declaration requirement).
  const getService = (ctx as { get?: (key: string) => unknown }).get
  const api = typeof getService === 'function'
    ? getService.call(ctx, 'remote:nextPrompt') as RemoteFace['nextPrompt']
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
  // Keep a failed read or clear distinct from an empty directory.
  const storageResult = async (pending: Promise<unknown> | undefined): Promise<StorageUsage> => {
    const usage = unwrap<StorageUsage>(await pending)
    if (!usage || ![usage.contextCount, usage.contextBytes, usage.metricBytes, usage.maxCount,
      usage.maxBytes, usage.maxMetricBytes].every(n => Number.isSafeInteger(n) && n >= 0)) {
      throw new Error('Local record storage unavailable')
    }
    return usage
  }
  return {
    async storageUsage() { return storageResult(api.storageUsage?.()) },
    async clearStorage(target) { return storageResult(api.clearStorage?.(target)) },
    observeLearning(signal) {
      return remoteStream<LearningFrame>(lifetime => api.observeLearning?.(lifetime), signal)
    },
    async updateLearning(change) {
      try {
        return unwrap<{ saved: boolean }>(await api.updateLearning?.(change))?.saved === true
      } catch {
        return false
      }
    },
    observe(signal?: AbortSignal): AsyncIterable<PredictStatus> {
      return remoteStream<PredictStatus>((lifetime) => observeCall?.call(api, lifetime), signal)
    },
    watch(request: PredictRequest, signal?: AbortSignal): AsyncIterable<PredictStatus> {
      return remoteStream<PredictStatus>((lifetime) => watchCall?.call(api, request, lifetime), signal)
    },
    async routeInfo(provider: string, model: string, sessionId: string) {
      if (typeof routeInfoCall !== 'function') return null
      try {
        return unwrap<RouteInfo>(await routeInfoCall.call(api, provider, model, sessionId)) ?? null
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
        const invoke = async (payload: PredictRequest) => {
          const pending = call.call(api, payload, signal)
          const raw = signal === undefined ? await pending : await abortable(pending, signal)
          return unwrap<{
            sourceRecordId?: string
            previous?: PreviousLabels
            text?: unknown
            empty?: unknown
            scene?: unknown
            shape?: unknown
            intent?: unknown
            usage?: PredictionUsage
            needsContext?: boolean
          }>(raw)
        }
        // Let the host consult the complete conversation first. Only an explicit
        // request for a fallback permits sending the UI snapshot or a second RPC.
        const compact = !!request.sessionId && request.turns.length > 0 && request.mode !== undefined
        const { context: _context, deriveOnly: _deriveOnly, ...structured } = request
        let value = await invoke(compact ? { ...structured, turns: [], deriveOnly: true } : request)
        if (compact && value?.needsContext === true && !signal?.aborted) value = await invoke(structured)
        const sourceRecordId = metricId(request.captureId) && metricId(value?.sourceRecordId)
        const answer = typeof value?.text === 'string' ? value.text.trim() : ''
        return {
          text: answer,
          ...(sourceRecordId && { sourceRecordId }),
          empty: value?.empty === true,
          ...(value?.previous && { previous: value.previous }),
          ...(value?.usage === undefined ? {} : { usage: value.usage }),
          ...(typeof value?.scene === 'string' ? { scene: value.scene } : {}),
          ...(typeof value?.shape === 'string' ? { shape: value.shape } : {}),
          ...(typeof value?.intent === 'string' ? { intent: value.intent } : {}),
        }
      } catch {
        // Offline host, rate limit, cancelled call: simply no suggestion.
        return { text: '' }
      }
    },
    async cachedPrediction({ sessionId, replyId, turns }) {
      const last = turns.at(-1)
      if (!sessionId || last?.role !== 'assistant') return undefined
      try {
        // Stable ids need only the last reply. Older sessions use the full text projection.
        const raw = await api.cachedPrediction?.({
          sessionId, ...(replyId ? { replyId } : {}),
          turns: (replyId ? [last] : turns).map(({ role, text }) => ({ role, text })),
        })
        const text = typeof raw === 'string' ? raw : unwrap<string>(raw)
        return typeof text === 'string' && text.trim() ? text : undefined
      } catch {
        return undefined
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
