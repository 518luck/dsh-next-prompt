/**
 * Host half: the next-message prediction service.
 *
 * The desktop UI cannot reach a model (the harness owns provider routes,
 * credentials and quota), so this service exposes one Remote method through the
 * Typert Gateway. Everything that needs the model lives here: route resolution,
 * effort selection, message construction, response parsing and the trace.
 *
 * Contract notes that shaped this file (all verified against the host's own
 * `llm` service):
 *
 *  - `messages` is `RequestMessage = Message | RequestUserInput`. An
 *    `AssistantMessage` requires `source: { kind: 'model', provider, model }`;
 *    a bare `{ role: 'assistant', content }` is refused BEFORE provider I/O.
 *  - Failures do not throw: the stream ends with a `finish` chunk whose
 *    `reason.failure` names the problem. Ignoring that chunk turns a refusal
 *    into a silent empty answer.
 *  - `reasoningEffort` is a strict brand and unsupported explicit efforts are
 *    rejected before I/O — no clamping, no aliasing. Only declared ids may be
 *    sent.
 *
 * @module dsh-next-prompt/predict
 */
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { Context } from '@deepseek-ai/cordis'
import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  buildMessage,
  buildSystem,
  judgePrediction,
  MAX_RESPONSE_CHARS,
  type HistoryEntry,
  type Scene,
  type Shape,
} from './prompt.ts'
import { predictionText } from './context.ts'
import { abortable, AsyncTtlCache, LatestValue, PredictionTimeoutError, streamDeadline } from './hostRuntime.ts'
import { ContextSummaries, ContextWindowExceeded, conservativeRequestMeter, prepareWindowContext, requestMeter, type MessageMeter } from './windowContext.ts'

/** One role-tagged turn from the desktop UI. */
export interface WireTurn {
  readonly role: 'user' | 'assistant'
  readonly text: string
  /** Required on assistant turns: the route that produced the message. */
  readonly provider?: string
  readonly model?: string
}

/** One prediction request from the composer. */
export interface PredictRequest {
  /** Role-tagged conversation tail, oldest → newest. */
  readonly turns: readonly WireTurn[]
  /** Flat fallback text, used when roled messages are not usable. */
  readonly context?: string
  /** Session whose own model route should predict. */
  readonly sessionId?: string
  readonly provider?: string
  readonly model?: string
  /** Explicit reasoning tier; validated against the route's declared tiers. */
  readonly effort?: string
  /** Sampling temperature (0-1); the built-in default is used when absent. */
  readonly temperature?: number
  /** Full replacement for the built-in system prompt; empty means built-in. */
  readonly promptOverride?: string
}

/** One prediction result. */
export interface PredictResult {
  /** The predicted next user message, or '' when unavailable. */
  readonly text: string
  /** An intentional empty candidate list, not a failed generation. */
  readonly empty?: boolean
  /** The scene and shape, echoed so the client can tag its metrics. */
  readonly scene?: Scene
  readonly shape?: Shape
  /** Every candidate the model returned, for the metrics log. */
  readonly candidates?: readonly { readonly text: string; readonly shape: Shape }[]
}

/**
 * One metrics event from the composer.
 *
 * `shown` is a lightweight counter. `accepted` / `dismissed` carry the
 * transcript and the candidate, so the log can later be turned into training
 * pairs: context in, chosen suggestion out, the user's decision as the label.
 */
export interface MetricInput {
  readonly kind: 'shown' | 'accepted' | 'dismissed'
  /** The key that produced an acceptance (`ArrowRight` or `Tab`). */
  readonly key?: string
  readonly sessionId?: string
  readonly scene?: string
  readonly shape?: string
  readonly provider?: string
  readonly model?: string
  readonly length?: number
  /** FNV-1a of the suggestion text, so "same suggestion" is comparable. */
  readonly hash?: string
  /** The transcript tail the prediction was made from (decision events only). */
  readonly context?: string
  /** The suggestion the user accepted or dismissed. */
  readonly candidate?: string
  /** Every candidate the model returned, for later ranking work. */
  readonly candidates?: readonly { readonly text: string; readonly shape: string }[]
}

/** Where the local metrics log lives, and how large it may grow. */
const METRICS_DIR = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'dsh-next-prompt')
const METRICS_FILE = join(METRICS_DIR, 'metrics.jsonl')
const METRICS_ROTATED = join(METRICS_DIR, 'metrics.1.jsonl')
const METRICS_MAX_BYTES = 20 * 1024 * 1024
/** Context is tail-truncated: enough to see the exchange, not the whole session. */
const METRICS_CONTEXT_CHARS = 8000
/** One candidate bound, matching the prompt's runaway guard. */
const METRICS_TEXT_CHARS = 240

/** Batch adjacent metrics and serialize rotation/appends instead of racing per event. */
const metricLines: string[] = []
let metricWriting = false
let metricDirectory: Promise<unknown> | undefined
function appendMetric(line: string): void {
  metricLines.push(line)
  if (metricWriting) return
  metricWriting = true
  void (async (): Promise<void> => {
    try {
      metricDirectory ??= mkdir(METRICS_DIR, { recursive: true }).catch((error: unknown) => { metricDirectory = undefined; throw error })
      await metricDirectory
      while (metricLines.length > 0) {
        const batch = metricLines.splice(0, 64).join('')
        try {
          const info = await stat(METRICS_FILE)
          if (info.size > METRICS_MAX_BYTES) await rename(METRICS_FILE, METRICS_ROTATED)
        } catch { /* first event: append creates the file */ }
        await appendFile(METRICS_FILE, batch, 'utf8')
      }
    } catch (error) {
      metricLines.length = 0
      console.warn('[dsh-next-prompt] metrics write failed:', error)
    } finally {
      metricWriting = false
    }
  })()
}

/** One trace line: what the pipeline did, and when. */
export interface TraceEvent {
  readonly t: number
  readonly text: string
}

/** One selectable model route, as the host describes it for the panel. */
export interface ModelChoice {
  readonly provider: string
  readonly model: string
  readonly label: string
  /** The model's own name, without the vendor suffix the flat label carries. */
  readonly modelLabel?: string
  /** The vendor's display name, used as the option group heading. */
  readonly providerLabel?: string
  /** Declared reasoning tiers; empty when the route offers none. */
  readonly efforts: readonly string[]
  readonly contextWindow?: number
}

/** Live (or last) pipeline status, plus everything the panel needs. */
export interface PredictStatus {
  readonly active: boolean
  /** Terminal failure, separate from deliberate silence and user cancellation. */
  readonly error?: string
  readonly startedAt?: number
  readonly provider?: string
  readonly model?: string
  readonly effort?: string
  /** Whether the model actually emitted reasoning content in this call. */
  readonly thinking?: boolean
  /** The reasoning text the model produced (joined), when any. */
  readonly reasoning?: string
  /** The final suggestion text, when one was produced. */
  readonly output?: string
  /** The conversation state used to constrain legal candidates. */
  readonly scene?: Scene
  /** The model deliberately returned no candidates for this scene. */
  readonly empty?: boolean
  /** Input tokens of the last completed call, and the route's window. */
  readonly inputTokens?: number
  readonly contextWindow?: number
  /** The session this prediction belongs to. */
  readonly sessionId?: string
  /** The session route, for the panel's default selection. */
  readonly sessionProvider?: string
  readonly sessionModel?: string
  /** Reasoning tiers the active route declares (empty when it offers none). */
  readonly efforts?: readonly string[]
  readonly events: readonly TraceEvent[]
}

/** The host services this service reads (structural: no runtime dependency). */
interface HostServices {
  readonly invocation?: { readonly signal?: AbortSignal }
  get?: (key: string) => unknown
}

/** One selectable reasoning effort as the adapter describes it. */
interface HostEffortInfo {
  readonly id?: string
  readonly name?: string
}

/** The `llm` service surface used here. */
interface HostLlm {
  stream(options: {
    provider: string
    model: string
    system?: string
    /** `RequestUserInput` is the only message shape needing no source metadata. */
    messages: readonly {
      role: 'user' | 'assistant'
      content: readonly { type: 'text'; text: string }[]
      /** Assistant turns only: the route that produced the message. */
      source?: { kind: 'model'; provider: string; model: string }
    }[]
    maxTokens?: number
    temperature?: number
    reasoningEffort?: string
    signal?: AbortSignal
  }): AsyncIterable<{
    type?: string
    text?: string
    /** Present on the terminal `finish` chunk. */
    reason?: { kind?: string; failure?: { message?: string; code?: string; status?: number } }
  }>
  resolveModelInfo?: (provider: string, model: string) => Promise<unknown>
  listModels?: (provider: string) => Promise<readonly { id: string; name?: string }[]>
  listProviders?: () => readonly { id: string; name?: string }[]
}

/** The `agentDefaultModel` surface used here. */
interface HostDefaultModel {
  currentSelection?: () => { provider?: string; model?: string }
}

/** One live session: its route plus the official derived message history. */
interface HostSession {
  requestContext?: () => { provider?: string; model?: string } | undefined
  /**
   * The host's own projection of the session log into the messages the model
   * sees. Assistant messages carry the provider/model that produced them, so
   * this is the only source that can legally be replayed as conversation.
   */
  deriveMessages?: () => readonly HostMessage[]
}

/** One derived message, as `deriveMessages()` projects it. */
interface HostMessage {
  readonly role?: string
  readonly source?: { kind?: string; provider?: string; model?: string }
  readonly content?: readonly { type?: string; text?: string }[]
}

/** The `sessions` service surface used here. */
interface HostSessions {
  get?: (id: string) => HostSession | undefined
}

/** Stop stalled metadata/preparation; successful summary chunks renew this deadline. */
const REQUEST_IDLE_DEADLINE_MS = 90000

/** Shared capability promises belong to a particular host LLM instance. */
interface HostModelInfo {
  reasoning?: { efforts?: readonly HostEffortInfo[]; defaultEffort?: string }
  context?: { contextWindow?: number }
  defaultMaxTokens?: number
}
const capabilityCaches = new WeakMap<HostLlm, AsyncTtlCache<string, HostModelInfo | undefined>>()
function resolveCapabilities(llm: HostLlm, provider: string, model: string): Promise<HostModelInfo | undefined> {
  let cache = capabilityCaches.get(llm)
  if (cache === undefined) { cache = new AsyncTtlCache(); capabilityCaches.set(llm, cache) }
  return cache.get(JSON.stringify([provider, model]), async () => await llm.resolveModelInfo?.(provider, model) as HostModelInfo | undefined)
}

let liveStatus: PredictStatus | null = null
let lastStatus: PredictStatus | null = null
let displayedRun: PredictionRun | null = null

/** Every request owns its mutable status; old completions cannot replace a newer run. */
class PredictionRun {
  readonly controller = new AbortController()
  renewDeadline: () => void = () => {}
  readonly updates: LatestValue<PredictStatus>
  private current: PredictStatus
  private finished = false
  private readonly publish: (value: PredictStatus) => void
  constructor(request: PredictRequest, publish: (value: PredictStatus) => void) {
    this.publish = publish
    this.current = { active: true, startedAt: Date.now(), events: [],
      ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }) }
    this.updates = new LatestValue(this.current)
  }
  get status(): PredictStatus | null { return this.current }
  set status(value: PredictStatus | null) {
    if (value === null || this.finished) return
    this.current = value
    this.updates.publish(value)
    if (displayedRun === this) {
      liveStatus = value.active ? value : null
      if (!value.active) lastStatus = value
      this.publish(value)
    }
  }
  trace(text: string): void {
    this.status = { ...this.current, events: [...this.current.events, { t: Date.now() - (this.current.startedAt ?? Date.now()), text }] }
  }
  fail(error: unknown): void {
    const reason: unknown = this.controller.signal.aborted ? this.controller.signal.reason : error
    if (this.controller.signal.aborted && !(reason instanceof PredictionTimeoutError)) {
      this.trace('prediction cancelled')
      return
    }
    const message = reason instanceof Error ? reason.message : String(reason)
    this.status = { ...this.current, error: message }
    this.trace(`prediction failed: ${message}`)
  }
  complete(): void {
    this.status = { ...this.current, active: false }
    this.finished = true
    this.updates.close()
  }
}

/** The prediction service: turns recent conversation into a next prompt. */
export class NextPromptService extends TypertRemoteService {
  private readonly runs = new Map<string, PredictionRun>()
  private readonly statuses = new LatestValue<PredictStatus>({ active: false, events: [] })
  private disposed = false
  private readonly contextSummaries = new ContextSummaries()
  constructor(ctx: Context) {
    super(ctx, 'nextPrompt')
    ctx.effect(() => () => {
      this.disposed = true
      for (const state of this.runs.values()) { state.controller.abort(); state.complete() }
      this.runs.clear()
      this.contextSummaries.clear()
      this.statuses.close()
    }, 'nextPrompt lifetimes')
  }

  /**
   * Predict the user's next message.
   * @param request - role-tagged turns plus optional route override.
   * @returns the predicted single-line prompt ('' when unavailable).
   */
  @Remote('predict')
  async predict(request: PredictRequest, signal?: AbortSignal): Promise<PredictResult> {
    return await this.start(request, signal).pending
  }

  private start(request: PredictRequest, signal?: AbortSignal): { pending: Promise<PredictResult>; state: PredictionRun } {
    const ctx = (this as unknown as { ctx: HostServices }).ctx
    const callerSignal = signal ?? ctx.invocation?.signal
    const scope = request.sessionId || '(default)'
    this.runs.get(scope)?.controller.abort()
    const state = new PredictionRun(request, (value) => { this.statuses.publish(value) })
    this.runs.set(scope, state)
    displayedRun = state
    state.status = state.status
    const cancel = (): void => { state.controller.abort() }
    if (this.disposed || callerSignal?.aborted) cancel()
    else callerSignal?.addEventListener('abort', cancel, { once: true })
    let deadlineAt = Date.now() + REQUEST_IDLE_DEADLINE_MS
    const checkDeadline = (): void => {
      const remaining = deadlineAt - Date.now()
      if (remaining > 0) timeout = setTimeout(checkDeadline, remaining)
      else state.controller.abort(new PredictionTimeoutError('预测超时：会话准备或请求连续 90 秒没有进展。'))
    }
    let timeout = setTimeout(checkDeadline, REQUEST_IDLE_DEADLINE_MS)
    state.renewDeadline = (): void => { deadlineAt = Date.now() + REQUEST_IDLE_DEADLINE_MS }
    const pending = this.run(ctx, request, state).catch((error: unknown) => {
      state.fail(error)
      return { text: '' }
    }).finally(() => {
      clearTimeout(timeout)
      state.renewDeadline = () => {}
      callerSignal?.removeEventListener('abort', cancel)
      if (this.runs.get(scope) === state) this.runs.delete(scope)
      state.complete()
    })
    return { pending, state }
  }

  /**
   * Read the pipeline's current snapshot (diagnostic/manual callers).
   * @returns what the in-flight (or last) prediction did, step by step.
   */
  @Remote('status')
  status(): PredictStatus {
    if (liveStatus !== null) return liveStatus
    return lastStatus ?? { active: false, events: [] }
  }

  /**
   * Resolve one route's capabilities without running a prediction.
   *
   * The panel needs the effort tiers as soon as it opens; waiting for a
   * completed prediction meant an empty dropdown until the first run.
   * @param provider - provider route id.
   * @param model - exact model id.
   * @returns the route's declared tiers and context window, or an empty list.
   */
  @Remote('routeInfo')
  async routeInfo(provider: string, model: string, sessionId?: string): Promise<{
    efforts: readonly string[]
    contextWindow?: number
    provider?: string
    model?: string
    error?: string
  }> {
    const ctx = (this as unknown as { ctx: HostServices }).ctx
    const llm = ctx.get?.('llm') as HostLlm | undefined
    if (llm === undefined) {
      return { efforts: [], error: 'llm service unavailable' }
    }
    // Empty provider/model means "whatever the session is using": the panel
    // shows 跟随会话 and still needs that route's real tiers.
    let resolvedProvider = typeof provider === 'string' ? provider : ''
    let resolvedModel = typeof model === 'string' ? model : ''
    if ((resolvedProvider === '' || resolvedModel === '') && typeof sessionId === 'string' && sessionId !== '') {
      try {
        const session = (ctx.get?.('sessions') as HostSessions | undefined)?.get?.(sessionId)
        const route = session?.requestContext?.()
        resolvedProvider = resolvedProvider !== '' ? resolvedProvider : (route?.provider ?? '')
        resolvedModel = resolvedModel !== '' ? resolvedModel : (route?.model ?? '')
      } catch {
        // Fall through with whatever was given.
      }
    }
    const report = (text: string): void => {
      const event = { t: 0, text: `routeInfo: ${text}` }
      lastStatus = lastStatus === null
        ? { active: false, events: [event] }
        : { ...lastStatus, events: [...lastStatus.events.slice(-30), event] }
    }
    if (resolvedProvider === '' || resolvedModel === '') {
      report('no route resolved')
      return { efforts: [], error: 'no route resolved' }
    }
    report(`resolving ${resolvedProvider}/${resolvedModel}`)
    try {
      const info = await resolveCapabilities(llm, resolvedProvider, resolvedModel) as
        | {
            reasoning?: { efforts?: readonly HostEffortInfo[]; defaultEffort?: string }
            context?: { contextWindow?: number }
          }
        | undefined
      // The raw payload goes into the trace: guessing at the shape has cost
      // more than reading it.
      try {
        report(`raw=${JSON.stringify(info)?.slice(0, 1200) ?? 'undefined'}`)
      } catch {
        report('raw=<unserializable>')
      }
      const efforts = (info?.reasoning?.efforts ?? [])
        .map((entry) => entry.id)
        .filter((id): id is string => typeof id === 'string' && id !== '')
      report(`efforts=${JSON.stringify(efforts)}`)
      return {
        efforts,
        provider: resolvedProvider,
        model: resolvedModel,
        ...(info?.context?.contextWindow === undefined ? {} : { contextWindow: info.context.contextWindow }),
      }
    } catch (error) {
      report(`resolveModelInfo threw: ${error instanceof Error ? error.message : String(error)}`)
      return {
        efforts: [],
        provider: resolvedProvider,
        model: resolvedModel,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /**
   * List the model routes this prediction can use.
   *
   * The list is the user's own configuration: every registered provider route
   * with the reasoning tiers its adapter declares. The panel offers exactly
   * these, so a chosen effort is always one the route accepts.
   * @returns the selectable routes, with the session route first.
   */
  @Remote('models')
  async models(): Promise<ModelChoice[]> {
    const ctx = (this as unknown as { ctx: HostServices }).ctx
    const llm = ctx.get?.('llm') as (HostLlm & { listProviders?: () => { id: string; name: string }[] }) | undefined
    if (llm === undefined) return []
    const out: ModelChoice[] = []
    const report = (text: string): void => {
      const event = { t: 0, text: `models: ${text}` }
      lastStatus = lastStatus === null
        ? { active: false, events: [event] }
        : { ...lastStatus, events: [...lastStatus.events.slice(-30), event] }
    }
    try {
      const providers = llm.listProviders?.() ?? []
      report(`providers=${providers.length}${providers.length === 0 ? ' (listProviders missing or empty)' : `: ${providers.map((p) => p.id).join(',')}`}`)
      for (const provider of providers) {
        const infos = await llm.listModels?.(provider.id).catch((error: unknown) => {
          report(`listModels(${provider.id}) failed: ${error instanceof Error ? error.message : String(error)}`)
          return []
        }) ?? []
        report(`listModels(${provider.id})=${infos.length}`)
        for (const info of infos) {
          const resolved = await resolveCapabilities(llm, provider.id, info.id).catch(() => undefined) as
            | { reasoning?: { efforts?: readonly HostEffortInfo[] }; context?: { contextWindow?: number } }
            | undefined
          const efforts = (resolved?.reasoning?.efforts ?? [])
            .map((entry) => entry.id)
            .filter((id): id is string => typeof id === 'string' && id !== '')
          out.push({
            provider: provider.id,
            model: info.id,
            label: `${info.name || info.id} · ${provider.name || provider.id}`,
            modelLabel: info.name || info.id,
            providerLabel: provider.name || provider.id,
            efforts,
            ...(resolved?.context?.contextWindow === undefined ? {} : { contextWindow: resolved.context.contextWindow }),
          })
        }
      }
    } catch {
      // A provider that cannot enumerate its models simply contributes none.
    }
    return out
  }

  /**
   * Run a prediction and stream its progress.
   *
   * This is the push channel: the panel consumes the iterator and paints each
   * frame as it arrives, so nothing has to poll. The stream ends when the
   * prediction does (or when the client cancels), and every frame carries the
   * same `PredictStatus` shape the unary `status` call returns — a panel that
   * opened mid-run paints the first frame and is immediately current.
   * @param request - the composer's request.
   * @returns status frames, then the final result as the last frame.
   */
  @Remote({ mode: 'stream' })
  watch(request: PredictRequest, signal?: AbortSignal): AsyncIterable<PredictStatus> {
    const { state, pending } = this.start(request, signal)
    void pending
    const frames = state.updates.subscribe(signal)
    return {
      [Symbol.asyncIterator](): AsyncIterator<PredictStatus> {
        return {
          next: () => frames.next(),
          return: async () => { state.controller.abort(); return await frames.return?.() ?? { done: true, value: undefined } },
        }
      },
    }
  }

  /** Persistent event subscription: no timer or heartbeat while idle. */
  @Remote({ mode: 'stream' })
  observe(signal?: AbortSignal): AsyncIterable<PredictStatus> {
    const ctx = (this as unknown as { ctx: HostServices }).ctx
    return this.statuses.subscribe(signal ?? ctx.invocation?.signal)
  }

  /**
   * Record a client-side gate that kept a prediction from being requested.
   *
   * Triggers live in the desktop UI (draft, phase, running flag), so "nothing
   * happened" is otherwise indistinguishable from "the host never ran". The
   * trace shows these lines before any host work.
   * @param note - the gate that declined, and the values it read.
   * @returns nothing.
   */
  @Remote('note')
  note(note: string): void {
    const event = { t: 0, text: `gate: ${note}` }
    if (liveStatus !== null && displayedRun !== null) {
      displayedRun.status = { ...liveStatus, events: [...liveStatus.events, event] }
      return
    }
    lastStatus = lastStatus === null
      ? { active: false, events: [event] }
      : { ...lastStatus, events: [...lastStatus.events.slice(-30), event] }
    this.statuses.publish(lastStatus)
  }

  /**
   * Append one composer metrics event to the local log.
   *
   * The desktop UI cannot touch the filesystem, and localStorage is unusable here
   * because the GUI port changes on every launch (a different origin each
   * time). The host is the only place that can persist a counter across
   * restarts, so the client reports here and this appends one JSON line.
   *
   * Local only: nothing is uploaded. `shown` stores counts; a decision stores
   * the transcript tail plus the candidate, which is what makes the log
   * reusable as training data.
   * @param event - what happened in the composer.
   * @returns nothing (fire and forget).
   */
  @Remote('metric')
  metric(event: MetricInput): void {
    if (event === null || typeof event !== 'object') return
    if (event.kind !== 'shown' && event.kind !== 'accepted' && event.kind !== 'dismissed') return
    // Rebuild the record field by field: this is the one place where data from
    // the desktop UI crosses into a file, so nothing unbounded may pass through.
    const text = (value: unknown): string | undefined =>
      typeof value === 'string' && value !== '' ? value.slice(0, METRICS_TEXT_CHARS) : undefined
    const context = typeof event.context === 'string' && event.context !== ''
      ? event.context.slice(-METRICS_CONTEXT_CHARS)
      : undefined
    const candidates = Array.isArray(event.candidates)
      ? event.candidates
        .slice(0, 3)
        .map((entry) => ({
          text: typeof entry?.text === 'string' ? entry.text.slice(0, METRICS_TEXT_CHARS) : '',
          shape: typeof entry?.shape === 'string' ? entry.shape : '',
        }))
        .filter((entry) => entry.text !== '')
      : undefined
    const record = {
      ts: Date.now(),
      v: 2,
      kind: event.kind,
      ...(typeof event.key === 'string' ? { key: event.key.slice(0, 16) } : {}),
      ...(typeof event.sessionId === 'string' ? { sessionId: event.sessionId } : {}),
      ...(typeof event.scene === 'string' ? { scene: event.scene } : {}),
      ...(typeof event.shape === 'string' ? { shape: event.shape } : {}),
      ...(typeof event.provider === 'string' ? { provider: event.provider } : {}),
      ...(typeof event.model === 'string' ? { model: event.model } : {}),
      ...(typeof event.length === 'number' ? { length: event.length } : {}),
      ...(typeof event.hash === 'string' ? { hash: event.hash } : {}),
      ...(context === undefined ? {} : { context }),
      ...(text(event.candidate) === undefined ? {} : { candidate: text(event.candidate) }),
      ...(candidates === undefined || candidates.length === 0 ? {} : { candidates }),
    }
    appendMetric(`${JSON.stringify(record)}\n`)
  }

  /**
   * The prediction body; `predict` wraps it with the live-status lifecycle.
   * @param ctx - host services.
   * @param request - the composer's request.
   * @returns the prediction result.
   */
  private async run(ctx: HostServices, request: PredictRequest, state: PredictionRun): Promise<PredictResult> {
    const signal = state.controller.signal
    if (signal.aborted) return { text: '' }
    const trace = (text: string): void => { state.trace(text) }
    const turns = Array.isArray(request?.turns)
      ? request.turns.filter((turn) =>
        (turn?.role === 'user' || turn?.role === 'assistant')
        && typeof turn?.text === 'string'
        && turn.text.trim() !== '')
      : []
    const flat = typeof request?.context === 'string' ? request.context : ''
    const llm = ctx.get?.('llm') as HostLlm | undefined
    if (llm === undefined || typeof llm.stream !== 'function') {
      trace('llm service unavailable')
      return { text: '' }
    }

    let provider = request.provider
    let model = request.model
    if ((provider === undefined || model === undefined) && typeof request?.sessionId === 'string' && request.sessionId !== '') {
      try {
        const session = (ctx.get?.('sessions') as HostSessions | undefined)?.get?.(request.sessionId)
        const route = session?.requestContext?.()
        provider = provider ?? route?.provider
        model = model ?? route?.model
      } catch {
        // A session that is gone falls through to the deployment default.
      }
    }
    if (provider === undefined || model === undefined) {
      const selection = (ctx.get?.('agentDefaultModel') as HostDefaultModel | undefined)?.currentSelection?.()
      provider = provider ?? selection?.provider
      model = model ?? selection?.model
    }
    if (provider === undefined || model === undefined) {
      trace('no model route resolved')
      return { text: '' }
    }

    /**
     * The official derived history, when the host can provide it.
     *
     * `Session.deriveMessages()` is the projection the agent loop itself feeds
     * the model. Its value here is coverage rather than fidelity: it is the
     * only source that still contains turns the desktop UI has virtualised out of
     * the node list.
     */
    const derived = ((): readonly HostMessage[] | undefined => {
      if (typeof request?.sessionId !== 'string' || request.sessionId === '') return undefined
      try {
        const session = (ctx.get?.('sessions') as HostSessions | undefined)?.get?.(request.sessionId)
        const messages = session?.deriveMessages?.()
        return Array.isArray(messages) ? messages : undefined
      } catch {
        return undefined
      }
    })()

    /**
     * Flatten one derived message to its text.
     *
     * Text plus explicit unread-image markers: no attachment content is
     * inferred. Tool traffic is excluded. Unlike a role replay, no `source`
     * metadata is required — the message is quoted, not impersonated.
     * @param message - one message from deriveMessages().
     * @returns the entry, or null when it carries no text.
     */
    const toHistoryEntry = (message: HostMessage): HistoryEntry | null => {
      const role = message.role
      if (role !== 'user' && role !== 'assistant') return null
      const text = predictionText(message.content ?? [])
      if (text === '') return null
      return { role, text, ...(message.source?.kind === 'compact-checkpoint' ? { checkpoint: true } : {}) }
    }

    const fromDerived = derived?.map(toHistoryEntry).filter((entry): entry is HistoryEntry => entry !== null)
    // Derived history wins because it is complete; the desktop UI's turns cover
    // the case where the session is not reachable from here, and the flat text
    // is the last resort. All three become the same quoted transcript, so none
    // of them needs route metadata.
    const history: HistoryEntry[] = fromDerived !== undefined
      ? fromDerived
      : turns.length > 0
        ? turns.map((turn) => ({ role: turn.role, text: turn.text.trim() }))
        : flat.trim() === ''
          ? []
          : [{ role: 'user', text: flat.trim() }]
    if (history.length === 0) {
      trace('no conversation to predict from')
      return { text: '' }
    }
    const useDerived = fromDerived !== undefined
    let modelInfo: HostModelInfo | undefined
    try { modelInfo = await abortable(resolveCapabilities(llm, provider, model), signal) }
    catch (error) { if (signal.aborted) throw error }
    const declaredEffort = pickLowEffort(modelInfo)
    const contextWindow = modelInfo?.context?.contextWindow
    if (signal.aborted) return { text: '' }
    const system = buildSystem(request.promptOverride)
    const meter = ctx.get?.('tokenMeter') as MessageMeter | undefined
    let measure = requestMeter(meter)
    trace(`route ${provider}/${model}; ${useDerived ? 'Harness derived history' : 'desktop UI fallback'} (${history.length} complete messages)`)
    trace(contextWindow === undefined
      ? 'model context window unavailable: preserving all history without a guessed input ceiling'
      : `model context window=${contextWindow}; request token counts are estimated${meter === undefined ? ' (fallback meter)' : ' by Harness'}`)

    /**
     * Run one call.
     * @param effort - reasoning effort to request, or undefined for no hint.
     * @param call - complete request envelope and its output reservation.
     * @returns the accumulated text plus a chunk summary for the trace.
     */
    const collect = async (effort: string | undefined, call: {
      system: string; message: string; maxTokens: number; checkpoint?: boolean
    }): Promise<{
      out: string; reasoning: string; inputTokens: number; summary: string; failure?: string; failureCode?: string
    }> => {
      state.renewDeadline()
      const abort = new AbortController()
      const cancel = (): void => { abort.abort() }
      if (signal.aborted) cancel()
      else signal.addEventListener('abort', cancel, { once: true })
      const deadline = streamDeadline((error) => { abort.abort(error) })
      trace('stream deadlines: first content 60s, idle 30s, maximum 180s; text and thinking both count as progress')
      let iterator: AsyncIterator<{ type?: string; text?: string; reason?: { kind?: string; failure?: { message?: string } } }> | undefined
      try {
        if (abort.signal.aborted) throw new Error('prediction cancelled')
        iterator = llm.stream({
          provider: provider as string, model: model as string,
          system: call.system, messages: [{ role: 'user', content: [{ type: 'text', text: call.message }] }],
          maxTokens: call.maxTokens, temperature: request.temperature ?? 0.5,
          signal: abort.signal,
          ...(effort === undefined ? {} : { reasoningEffort: effort }),
        })[Symbol.asyncIterator]()
        let out = ''
        let reasoning = ''
        let reasoningPushedAt = 0
        let inputTokens = 0
        let textChunks = 0
        let finish = ''
        let failure: string | undefined
        let failureCode: string | undefined
        while (true) {
          const item = await abortable(Promise.resolve(iterator.next()), abort.signal)
          if (item.done) break
          const chunk = item.value
          if ((chunk?.type === 'text-delta' || chunk?.type === 'reasoning-delta') && typeof chunk.text === 'string' && chunk.text !== '') {
            deadline.progress()
            state.renewDeadline()
          }
          if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
            out += chunk.text
            if (!call.checkpoint) out = out.slice(0, MAX_RESPONSE_CHARS + 1)
            textChunks += 1
          } else if (chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string') {
            reasoning = (reasoning + chunk.text).slice(-4000)
            const now = Date.now()
            if (state.status !== null && (state.status.thinking !== true || now - reasoningPushedAt > 250)) {
              reasoningPushedAt = now
              state.status = { ...state.status, thinking: true, reasoning }
            }
          } else if (chunk?.type === 'finish') {
            const kind = chunk.reason?.kind ?? 'unknown'
            finish = `finish=${kind}`
            if (kind === 'error' || kind === 'aborted') {
              failure = chunk.reason?.failure?.message ?? kind
              failureCode = (chunk.reason?.failure as { code?: string } | undefined)?.code
            }
            if (call.checkpoint && kind === 'max-tokens') failure = 'context checkpoint reached its output limit'
          } else if (chunk?.type === 'usage') {
            const usage = (chunk as { usage?: { inputTokens?: number } }).usage
            if (typeof usage?.inputTokens === 'number') inputTokens = usage.inputTokens
          }
          if ((!call.checkpoint && out.length > MAX_RESPONSE_CHARS) || failure !== undefined) break
        }
        return { out, reasoning, inputTokens, summary: `chunks text-delta=${textChunks} ${finish}`,
          ...(failure === undefined ? {} : { failure }),
          ...(failureCode === undefined ? {} : { failureCode }) }
      } finally {
        deadline.dispose()
        signal.removeEventListener('abort', cancel)
        abort.abort()
        // Do not wait forever for a misbehaving iterator's return(). Adapters
        // receive the same abort signal and are required to settle promptly.
        try { void Promise.resolve(iterator?.return?.()).catch(() => {}) } catch { /* already closed */ }
      }
    }

    trace(`efforts declared: ${declaredEffort.raw}`)
    // An explicit tier from the panel wins, but only when the route declares
    // it: an unsupported effort is rejected before provider I/O.
    const requested = typeof request?.effort === 'string' && request.effort !== '' ? request.effort : undefined
    const declared = requested !== undefined && declaredEffort.all.includes(requested)
      ? requested
      : declaredEffort.id
    if (requested !== undefined && !declaredEffort.all.includes(requested)) {
      trace(`requested effort ${requested} is not declared by this route; using ${declaredEffort.id ?? '(auto)'}`)
    }
    trace(`effort=${declared ?? '(auto)'}; at most one format correction`)
    const outputTokens = 1024
    const prepare = async (correction?: string) => await prepareWindowContext(history, {
      system, measure, signal, outputTokens,
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(modelInfo?.defaultMaxTokens === undefined ? {} : { summaryOutputLimit: modelInfo.defaultMaxTokens }),
      ...(correction === undefined ? {} : { correction }),
      routeKey: JSON.stringify([request.sessionId ?? '', provider, model, declared]),
      cache: this.contextSummaries, trace,
      summarize: async (summarySystem, message, maxTokens) => {
        const result = await collect(declared, { system: summarySystem, message, maxTokens, checkpoint: true })
        if (result.failureCode === 'CONTEXT_WINDOW_EXCEEDED') throw new ContextWindowExceeded(result.failure)
        if (result.failure !== undefined) throw new Error(result.failure)
        return result.out
      },
    })
    let correction: string | undefined
    let recoveredWindow = false
    const recoverWindow = (): boolean => {
      if (recoveredWindow || contextWindow === undefined || !Number.isFinite(contextWindow) || contextWindow <= 0 || signal.aborted) return false
      recoveredWindow = true
      measure = conservativeRequestMeter(measure)
      trace('provider confirmed context overflow: re-budgeting complete history with a conservative request estimate')
      return true
    }
    // One format correction and one provider-confirmed context recovery; other
    // errors never multiply calls. Summary chunks are required only on overflow.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (signal.aborted) return { text: '' }
      state.status = state.status === null ? null : { ...state.status,
        ...(declared === undefined ? {} : { effort: declared }) }
      try {
        const started = Date.now()
        trace(`attempt ${attempt + 1} budget=1024${correction === undefined ? '' : ' with correction'}`)
        const prepared = await prepare(correction)
        const transcript = prepared.entries
        state.status = state.status === null ? null : {
          ...state.status, provider, model, sessionProvider: provider, sessionModel: model,
          efforts: declaredEffort.all, inputTokens: prepared.inputTokens,
          ...(contextWindow === undefined ? {} : { contextWindow }),
        }
        trace(`context ready: ${prepared.compacted ? 'checkpoint + recent history' : 'full history'}; estimated ${prepared.inputTokens} input + ${outputTokens} reserved output tokens`)
        const call = await collect(declared, { system, message: buildMessage(transcript, correction), maxTokens: outputTokens })
        if (signal.aborted) return { text: '' }
        state.status = state.status === null ? null : { ...state.status,
          thinking: call.reasoning.length > 0, reasoning: call.reasoning,
          output: call.out, ...(call.inputTokens > 0 ? { inputTokens: call.inputTokens } : {}) }
        trace(`attempt done in ${Date.now() - started}ms, ${call.out.length} chars, ${call.summary}`)
        // Authentication, transport errors, rate limits and empty streams are
        // not malformed suggestions. Repeating them with a different effort
        // multiplies work without repairing the cause.
        if (call.failureCode === 'CONTEXT_WINDOW_EXCEEDED' && recoverWindow()) continue
        if (call.failure !== undefined || call.out.trim() === '') {
          state.fail(new Error(call.failure ?? '模型未返回预测内容。'))
          return { text: '' }
        }
        const decision = judgePrediction(call.out, transcript)
        state.status = state.status === null ? null : { ...state.status, scene: decision.scene }
        if (decision.verdict.text !== '') {
          state.status = state.status === null ? null : { ...state.status, output: decision.verdict.text }
          return { text: decision.verdict.text, scene: decision.scene,
            ...(decision.verdict.shape === undefined ? {} : { shape: decision.verdict.shape }),
            candidates: decision.candidates }
        }
        if (decision.verdict.empty === true) {
          state.status = state.status === null ? null : { ...state.status, empty: true }
          return { text: '', empty: true, scene: decision.scene }
        }
        trace(`refused (${decision.verdict.reason})`)
        if (correction !== undefined) break
        const previous = call.out.trim().replace(/\s+/g, ' ').slice(0, 240)
        correction = `Your previous answer ${JSON.stringify(previous)} was rejected: ${decision.verdict.reason}. Write a different grounded message in the required JSON format.`
      } catch (error) {
        if (error instanceof ContextWindowExceeded && recoverWindow()) continue
        state.fail(error)
        return { text: '' }
      }
    }
    state.fail(new Error('模型经过一次纠正后仍未返回合规建议。'))
    return { text: '' }
  }
}

/**
 * The cheapest reasoning effort the route offers, or undefined when unknown.
 *
 * Only ids the adapter declares are returned: an unsupported explicit effort
 * is rejected before provider I/O, so a guess is strictly worse than no hint.
 * @param llm - the host LLM service.
 * @param provider - provider route.
 * @param model - model id.
 * @returns a declared effort id, or undefined.
 */
function pickLowEffort(info: HostModelInfo | undefined): { id?: string; raw: string; all: readonly string[] } {
  const efforts = info?.reasoning?.efforts ?? []
  const raw = efforts.length === 0 ? 'none declared'
    : `${efforts.map((entry) => `${entry.id ?? '?'}${entry.name === undefined ? '' : `(${entry.name})`}`).join(' | ')}${info?.reasoning?.defaultEffort === undefined ? '' : ` default=${info.reasoning.defaultEffort}`}`
  const all = efforts.map((entry) => entry.id).filter((id): id is string => typeof id === 'string')
  const label = (entry: HostEffortInfo): string => `${entry.id ?? ''} ${entry.name ?? ''}`
  const picked = efforts.find((entry) => /minimal|none|off|disabled/i.test(label(entry)))
    ?? efforts.find((entry) => /low|basic/i.test(label(entry)))
  return { ...(picked?.id === undefined ? {} : { id: picked.id }), raw, all }
}
