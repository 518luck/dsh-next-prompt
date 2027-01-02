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
 *  - History is a quoted transcript in one user message. The response labels
 *    the previous HUMAN separately from the next suggestion, including silence.
 *  - Failures do not throw: the stream ends with a `finish` chunk whose
 *    `reason.failure` names the problem. Ignoring that chunk turns a refusal
 *    into a silent empty answer.
 *  - `reasoningEffort` is a strict brand and unsupported explicit efforts are
 *    rejected before I/O — no clamping, no aliasing. Only declared ids may be
 *    sent.
 *
 * @module dsh-next-suggestion/predict
 */
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { symbols, type Context } from '@deepseek-ai/cordis'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SETTINGS, type PreferenceHints } from './config.ts'
import { LearningDomain } from './learningDomain.ts'
import type { LearningChange, LearningFrame } from './learningState.ts'
import {
  buildMessage,
  buildSystem,
  formatCorrection,
  judgePrediction,
  MAX_RESPONSE_CHARS,
  type HistoryEntry,
  type Intent,
  type PreviousLabels,
  type Scene,
  type Shape,
} from './prompt.ts'
import { predictionText, replyKey } from './context.ts'
import { metricId, metricLine, type MetricInput, type PredictionUsage } from './metrics.ts'
import { RecordStorage } from './recordStorage.ts'
import type { ModelInput, StorageTarget, StorageUsage } from './recordTypes.ts'
import { abortable, AsyncTtlCache, LatestValue, PredictionTimeoutError, streamDeadline } from './hostRuntime.ts'
import {
  ContextSummaries, ContextWindowExceeded, conservativeRequestMeter,
  prepareWindowContext, requestMeter, type MessageMeter, type PreparedContext,
} from './windowContext.ts'

export type { MetricInput, PredictionUsage } from './metrics.ts'

/** One role-tagged turn from the desktop UI. */
export interface WireTurn {
  readonly role: 'user' | 'assistant'
  readonly text: string
  /** Source metadata, optional because prediction quotes the transcript. */
  readonly provider?: string
  readonly model?: string
}

/** One prediction request from the composer. */
export interface PredictRequest {
  readonly mode?: 'auto' | 'manual'
  /** Supplied only by a client that opted in to recording full model inputs. */
  readonly captureId?: string
  readonly replyId?: string
  readonly includeLearning?: boolean
  /** Ask for official history first. Only a missing projection needs UI input. */
  readonly deriveOnly?: boolean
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
  readonly preferenceHints?: PreferenceHints
}

/** One prediction result. */
export interface PredictResult {
  /** Anonymous record backing a reused suggestion, only for opted-in callers. */
  readonly sourceRecordId?: string
  readonly needsContext?: boolean
  readonly previous?: PreviousLabels
  readonly usage?: PredictionUsage
  /** The predicted next user message, or '' when unavailable. */
  readonly text: string
  /** True when the model explicitly returned empty text. */
  readonly empty?: boolean
  /** The scene and shape, echoed so the client can tag its metrics. */
  readonly scene?: Scene
  readonly shape?: Shape
  readonly intent?: Intent
}

/** All services using this plugin directory share one ordered writer. */
const records = new RecordStorage(join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'dsh-next-suggestion'))
let captureGeneration = 0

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
  /** Compatibility field. routeInfo() loads tiers for the selected model. */
  readonly efforts: readonly string[]
  readonly contextWindow?: number
}

/** Live (or last) pipeline status, plus everything the panel needs. */
export interface PredictStatus {
  readonly previous?: PreviousLabels
  readonly active: boolean
  /** Cumulative cost including checkpoints and earlier rejected attempts. */
  readonly usage?: PredictionUsage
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
  readonly mode?: 'auto' | 'manual'
  readonly shape?: Shape
  readonly intent?: Intent
  /** Independent sample sizes in the original request, preserved on cache hits. */
  readonly learningSamples?: { style: number; intent: number }
  /** Scene label supplied by the prediction model. */
  readonly scene?: Scene
  /** The model deliberately returned empty text for this scene. */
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

interface HostTokenUsage {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

interface HostChunk {
  type?: string
  text?: string
  usage?: HostTokenUsage
  reason?: { kind?: string; failure?: { message?: string; code?: string; status?: number } }
}

/** The `llm` service surface used here. */
interface HostLlm {
  stream(options: ModelInput & { signal: AbortSignal }): AsyncIterable<HostChunk>
  resolveModelInfo?: (provider: string, model: string) => Promise<unknown>
  listModels?: (provider: string) => Promise<readonly { id: string; name?: string }[]>
  listProviders?: () => readonly { id: string; name?: string }[]
}

interface HostRoute {
  provider: string
  model: string
}

/** The `agentDefaultModel` surface used here. */
interface HostDefaultModel {
  currentSelection?: () => HostRoute
}

/** One live session: its route plus the official derived message history. */
interface HostSession {
  requestContext?: () => HostRoute | undefined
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

interface HostProjections {
  getProjections(session: HostSession, keys: string[]): {
    values: { modelSelection?: { next: HostRoute | null } }
    error?: unknown
  }
}

function getSession(ctx: HostServices, sessionId?: string): HostSession | undefined {
  if (typeof sessionId !== 'string' || sessionId === '') return undefined
  try { return (ctx.get?.('sessions') as HostSessions | undefined)?.get?.(sessionId) }
  catch { return undefined }
}

/** A selection made since the last model call is newer than requestContext(). */
function sessionRoute(ctx: HostServices, session?: HostSession): HostRoute | undefined {
  if (session !== undefined) {
    try {
      const projections = ctx.get?.('sessionProjections') as HostProjections | undefined
      const snapshot = projections?.getProjections(session, ['modelSelection'])
      const next = snapshot?.values.modelSelection?.next
      if (next && snapshot?.error === undefined) return next
    } catch { /* Older hosts may not expose the selection projection. */ }
    try {
      const previous = session.requestContext?.()
      if (previous) return previous
    } catch { /* No request context; use the deployment default. */ }
  }
  try { return (ctx.get?.('agentDefaultModel') as HostDefaultModel | undefined)?.currentSelection?.() }
  catch { return undefined }
}

/** Keep the session's own route distinct from the prediction-only override. */
function resolveRoute(ctx: HostServices, session: HostSession | undefined, provider?: string, model?: string) {
  const route = sessionRoute(ctx, session)
  return {
    provider: typeof provider === 'string' && provider !== '' ? provider : route?.provider ?? '',
    model: typeof model === 'string' && model !== '' ? model : route?.model ?? '',
    ...(route === undefined ? {} : { sessionProvider: route.provider, sessionModel: route.model }),
  }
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
  // Cordis creates a fresh view for each ctx.get(). Only the cache key uses
  // the original service; the call still needs the caller's bound context.
  const owner = (Reflect.get(llm, symbols.original) as HostLlm | undefined) ?? llm
  let cache = capabilityCaches.get(owner)
  if (cache === undefined) { cache = new AsyncTtlCache(); capabilityCaches.set(owner, cache) }
  return cache.get(JSON.stringify([provider, model]), async () => await llm.resolveModelInfo?.(provider, model) as HostModelInfo | undefined)
}

const NO_USAGE: PredictionUsage = {
  inputTokens: 0, outputTokens: 0, summaryTokens: 0, correctionTokens: 0,
  summaryCalls: 0, predictionCalls: 0, estimated: false, elapsedMs: 0,
}

/** Clearing the local files invalidates links without discarding suggestions. */
interface SourceRecord {
  readonly id: string
  readonly generation: number
}

/** One small slot per session. Keep the reply fingerprint and the result,
 * without holding on to conversation history, model reasoning or full traces. */
interface TurnPrediction {
  source?: SourceRecord
  readonly key: string
  result: PredictResult
  details: Partial<PredictStatus>
}

function replyFingerprint(turns: readonly HistoryEntry[], replyId?: string): string {
  return createHash('sha256').update(replyKey(turns, replyId)).digest('hex')
}

/** Resolve the same reply identity for in-flight and completed predictions.
 * The host sees messages virtualised out of the desktop. An absent projection
 * requests a second RPC, whereas a known empty history stays empty. */
function predictionContext(session: HostSession | undefined, request: PredictRequest, cached?: TurnPrediction) {
  const derived = ((): readonly HostMessage[] | undefined => {
    try {
      const messages = session?.deriveMessages?.()
      return Array.isArray(messages) ? messages : undefined
    } catch {
      return undefined
    }
  })()
  if (derived === undefined && request.deriveOnly) return undefined
  const toHistoryEntry = (message: HostMessage): HistoryEntry | null => {
    const role = message.role
    if (role !== 'user' && role !== 'assistant') return null
    // Harness also uses the user role for injected notices and environment
    // snapshots. Only genuine user input can represent the person's intent.
    const source = message.source?.kind
    if (role === 'user' && source !== undefined && source !== 'user' && source !== 'compact-checkpoint') return null
    const text = predictionText(message.content ?? [])
    if (text === '') return null
    return { role, text, ...(source === 'compact-checkpoint' ? { checkpoint: true } : {}) }
  }

  const history: HistoryEntry[] = []
  let key: string | undefined
  if (derived !== undefined) {
    // With a stable id only the last visible reply contributes to replyKey.
    // Check that exact projection first, skipping notices and tool output.
    for (let index = derived.length - 1; index >= 0; index--) {
      const message = derived[index]
      if (!message) continue
      const entry = toHistoryEntry(message)
      if (!entry) continue
      history.push(entry)
      if (history.length === 1 && cached && request.replyId && entry.role === 'assistant') {
        key = replyFingerprint(history, request.replyId)
        if (key === cached.key) return { key, cached }
      }
    }
    history.reverse()
  } else {
    if (Array.isArray(request.turns)) {
      for (const turn of request.turns) {
        if ((turn?.role !== 'user' && turn?.role !== 'assistant') || typeof turn.text !== 'string') continue
        const text = turn.text.trim()
        if (text) history.push({ role: turn.role, text })
      }
    }
    if (!history.length && typeof request.context === 'string') {
      const text = request.context.trim()
      if (text) history.push({ role: 'user', text })
    }
  }
  if (request.mode && request.sessionId && history.at(-1)?.role === 'assistant') {
    key ??= replyFingerprint(history, request.replyId)
    if (cached?.key === key) return { key, cached }
  }
  return { history, key, useDerived: derived !== undefined }
}

type PredictionContext = NonNullable<ReturnType<typeof predictionContext>>
type Recipient = (result: PredictResult, shared: boolean) => void

/** Every request owns its mutable status; old completions cannot replace a newer run. */
class PredictionRun {
  readonly controller = new AbortController()
  renewDeadline: () => void = () => {}
  readonly updates: LatestValue<PredictStatus>
  private current: PredictStatus
  private finished = false
  private readonly recipients = new Map<Recipient, string | undefined>()
  source: SourceRecord | undefined
  readonly key: string | undefined
  private readonly publish: (value: PredictStatus) => void
  constructor(request: PredictRequest, key: string | undefined, publish: (value: PredictStatus) => void) {
    this.key = key
    this.publish = publish
    this.current = { active: true, startedAt: Date.now(), events: [],
      ...(request.mode === undefined ? {} : { mode: request.mode }),
      ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }) }
    this.updates = new LatestValue(this.current)
  }
  get status(): PredictStatus { return this.current }
  set status(value: PredictStatus) {
    if (this.finished) return
    this.current = value
    this.updates.publish(value)
    this.publish(value)
  }
  trace(text: string): void {
    this.status = { ...this.current, events: [...this.current.events, { t: Date.now() - (this.current.startedAt ?? Date.now()), text }] }
  }
  recordCall(kind: 'summary' | 'prediction' | 'correction', input: number, output: number, reported?: HostTokenUsage): void {
    const prev = this.current.usage ?? NO_USAGE
    const summary = kind === 'summary'
    this.status = { ...this.current, usage: {
      inputTokens: prev.inputTokens + input, outputTokens: prev.outputTokens + output,
      summaryTokens: prev.summaryTokens + (summary ? input : 0),
      correctionTokens: prev.correctionTokens + (kind === 'correction' ? input : 0),
      summaryCalls: prev.summaryCalls + (summary ? 1 : 0),
      predictionCalls: prev.predictionCalls + (summary ? 0 : 1),
      cacheReadTokens: (prev.cacheReadTokens ?? 0) + (reported?.cacheReadTokens ?? 0),
      cacheWriteTokens: (prev.cacheWriteTokens ?? 0) + (reported?.cacheWriteTokens ?? 0),
      estimated: prev.estimated || reported?.inputTokens === undefined || reported.outputTokens === undefined,
      elapsedMs: Date.now() - (this.current.startedAt ?? Date.now()),
    } }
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
  /** Each window owns its wait. Only the last departure cancels the model. */
  join(request: PredictRequest, signal?: AbortSignal) {
    const id = metricId(request.captureId)
    const mode = request.mode
    let cancel!: () => void
    const pending = new Promise<PredictResult>(resolve => {
      const receive: Recipient = (result, shared) => {
        signal?.removeEventListener('abort', cancel)
        const usage = shared ? { ...NO_USAGE, cached: true } : this.status.usage
        const source = this.source
        resolve({
          ...result,
          ...(usage && mode && !result.needsContext && { usage }),
          ...(id && source && source.generation === captureGeneration && source.id !== id
            && { sourceRecordId: source.id }),
        })
      }
      cancel = () => {
        if (!this.recipients.has(receive)) return
        if (this.recipients.size === 1) this.controller.abort()
        else {
          this.recipients.delete(receive)
          signal?.removeEventListener('abort', cancel)
          resolve({ text: '' })
        }
      }
      this.recipients.set(receive, id)
      signal?.addEventListener('abort', cancel, { once: true })
    })
    return { pending, state: this, cancel }
  }

  /** Never record on behalf of a window that already left. */
  get captureId(): string | undefined {
    return this.recipients.values().next().value
  }

  complete(result: PredictResult = { text: '' }): void {
    if (this.finished) return
    const elapsedMs = Date.now() - (this.current.startedAt ?? Date.now())
    this.status = { ...this.current, active: false, usage: { ...(this.current.usage ?? NO_USAGE), elapsedMs } }
    this.finished = true
    this.updates.close()
    // Only the first remaining window accounts for the call and learns labels.
    let shared = false
    for (const receive of this.recipients.keys()) {
      receive(result, shared)
      shared = true
    }
    this.recipients.clear()
  }
}

/** The prediction service: turns recent conversation into a next prompt. */
export class NextPromptService extends TypertRemoteService {
  private readonly learning: LearningDomain
  private readonly runs = new Map<string, PredictionRun>()
  private displayedRun: PredictionRun | null = null
  private lastStatus: PredictStatus = { active: false, events: [] }
  private readonly statuses = new LatestValue<PredictStatus>(this.lastStatus)
  private disposed = false
  private readonly contextSummaries = new ContextSummaries()
  private readonly predictions = new Map<string, TurnPrediction>()
  constructor(ctx: Context) {
    super(ctx, 'nextPrompt')
    this.learning = new LearningDomain(ctx)
    ctx.effect(() => () => {
      this.disposed = true
      for (const state of this.runs.values()) { state.controller.abort(); state.complete() }
      this.runs.clear()
      this.contextSummaries.clear()
      this.predictions.clear()
      this.statuses.close()
      return this.learning.close()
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

  /** Preview only. A cache miss must never start a run or interrupt a refresh. */
  @Remote('cachedPrediction')
  cachedPrediction(request: Pick<PredictRequest, 'sessionId' | 'replyId' | 'turns'>): string {
    if (!request?.sessionId || !Array.isArray(request.turns) || request.turns.at(-1)?.role !== 'assistant') return ''
    const slot = this.predictions.get(request.sessionId)
    if (!slot?.result.text || slot.details.error || slot.result.empty) return ''
    return slot.key === replyFingerprint(request.turns, request.replyId) ? slot.result.text : ''
  }

  private start(request: PredictRequest, signal?: AbortSignal) {
    const ctx = (this as unknown as { ctx: HostServices }).ctx
    const callerSignal = signal ?? ctx.invocation?.signal
    const scope = request.sessionId || '(default)'
    const cancelled = this.disposed || callerSignal?.aborted
    const session = cancelled ? undefined : getSession(ctx, request.sessionId)
    const cached = request.mode === 'auto' && request.sessionId ? this.predictions.get(scope) : undefined
    const context = cancelled ? undefined : predictionContext(session, request, cached)
    const previous = this.runs.get(scope)
    if (request.mode === 'auto' && context?.key && previous?.key === context.key && !previous.controller.signal.aborted) {
      return previous.join(request, callerSignal)
    }
    const state = new PredictionRun(request, context?.key, (value) => {
      if (this.displayedRun !== state) return
      if (!value.active) {
        this.lastStatus = value
        this.displayedRun = null
      }
      this.statuses.publish(value)
    })
    const client = state.join(request, callerSignal)
    if (!context) {
      // A compact request waiting for desktop turns owns no model work yet.
      if (!cancelled) state.trace('official history unavailable; requesting desktop turns')
      state.complete(cancelled ? { text: '' } : { text: '', needsContext: true })
      return client
    }
    previous?.controller.abort()
    this.runs.set(scope, state)
    this.displayedRun = state
    this.statuses.publish(state.status)
    let deadlineAt = Date.now() + REQUEST_IDLE_DEADLINE_MS
    const checkDeadline = (): void => {
      const remaining = deadlineAt - Date.now()
      if (remaining > 0) timeout = setTimeout(checkDeadline, remaining)
      else state.controller.abort(new PredictionTimeoutError('预测超时：会话准备或请求连续 90 秒没有进展。'))
    }
    let timeout = setTimeout(checkDeadline, REQUEST_IDLE_DEADLINE_MS)
    state.renewDeadline = (): void => { deadlineAt = Date.now() + REQUEST_IDLE_DEADLINE_MS }
    void this.run(ctx, request, state, session, context).catch((error: unknown): PredictResult => {
      state.fail(error)
      return { text: '' }
    }).then(result => {
      clearTimeout(timeout)
      state.renewDeadline = () => {}
      if (this.runs.get(scope) === state) this.runs.delete(scope)
      state.complete(result)
    })
    return client
  }

  /**
   * Read the pipeline's current snapshot (diagnostic/manual callers).
   * @returns what the in-flight (or last) prediction did, step by step.
   */
  @Remote('status')
  status(): PredictStatus {
    return this.displayedRun?.status ?? this.lastStatus
  }

  private report(text: string): void {
    this.lastStatus = { ...this.lastStatus, events: [...this.lastStatus.events.slice(-30), { t: 0, text }] }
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
    sessionProvider?: string
    sessionModel?: string
    error?: string
  }> {
    const ctx = (this as unknown as { ctx: HostServices }).ctx
    const llm = ctx.get?.('llm') as HostLlm | undefined
    if (llm === undefined) {
      return { efforts: [], error: 'llm service unavailable' }
    }
    // Empty provider/model means "whatever the session is using": the panel
    // shows 跟随会话 and still needs that route's real tiers.
    const route = resolveRoute(ctx, getSession(ctx, sessionId), provider, model)
    const { provider: resolvedProvider, model: resolvedModel } = route
    const report = (text: string): void => this.report(`routeInfo: ${text}`)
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
        ...route,
        ...(info?.context?.contextWindow === undefined ? {} : { contextWindow: info.context.contextWindow }),
      }
    } catch (error) {
      report(`resolveModelInfo threw: ${error instanceof Error ? error.message : String(error)}`)
      return {
        efforts: [],
        ...route,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /** List providers in parallel. Only the chosen model needs routeInfo(). */
  @Remote('models')
  async models(): Promise<ModelChoice[]> {
    const ctx = (this as unknown as { ctx: HostServices }).ctx
    const llm = ctx.get?.('llm') as HostLlm | undefined
    if (llm === undefined) return []
    try {
      const providers = llm.listProviders?.() ?? []
      const lists = await Promise.all(providers.map(async provider => {
        try {
          const infos = await llm.listModels?.(provider.id) ?? []
          return infos.map((info): ModelChoice => ({
            provider: provider.id, model: info.id,
            label: `${info.name || info.id} · ${provider.name || provider.id}`,
            modelLabel: info.name || info.id,
            providerLabel: provider.name || provider.id,
            efforts: [],
          }))
        } catch (error) {
          this.report(`listModels(${provider.id}) failed: ${error instanceof Error ? error.message : String(error)}`)
          return []
        }
      }))
      return lists.flat()
    } catch { return [] }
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
    const { state, cancel } = this.start(request, signal)
    const ctx = (this as unknown as { ctx: HostServices }).ctx
    const frames = state.updates.subscribe(signal ?? ctx.invocation?.signal)
    return {
      [Symbol.asyncIterator](): AsyncIterator<PredictStatus> {
        return {
          next: () => frames.next(),
          return: async () => { cancel(); return await frames.return?.() ?? { done: true, value: undefined } },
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
    const text = `gate: ${note}`
    if (this.displayedRun !== null) {
      const live = this.displayedRun.status
      this.displayedRun.status = { ...live, events: [...live.events, { t: 0, text }] }
      return
    }
    this.report(text)
    this.statuses.publish(this.lastStatus)
  }

  /** Committed learning snapshots are separate from the panel's prediction trace. */
  @Remote({ mode: 'stream' })
  observeLearning(signal?: AbortSignal): AsyncIterable<LearningFrame> {
    const ctx = (this as unknown as { ctx: HostServices }).ctx
    return this.learning.observe(signal ?? ctx.invocation?.signal)
  }

  @Remote('updateLearning')
  updateLearning(change: LearningChange): Promise<{ saved: boolean }> {
    return this.learning.update(change)
  }

  /** New metric lines carry no conversation or suggestion text. */
  @Remote('metric')
  metric(event: MetricInput): void {
    const line = metricLine(event)
    if (line !== undefined) records.metric(line)
  }

  @Remote('storageUsage')
  storageUsage(): Promise<StorageUsage> {
    return records.usage()
  }

  @Remote('clearStorage')
  async clearStorage(target: StorageTarget): Promise<StorageUsage> {
    if (target !== 'contexts' && target !== 'metrics') throw new Error('Unknown storage target')
    // A prediction already in flight when the user clears the files must not restore them.
    if (target === 'contexts') captureGeneration++
    return records.clear(target)
  }

  /**
   * The prediction body; `predict` wraps it with the live-status lifecycle.
   * @param ctx - host services.
   * @param request - the composer's request.
   * @returns the prediction result.
   */
  private async run(ctx: HostServices, request: PredictRequest, state: PredictionRun,
    session: HostSession | undefined, context: PredictionContext): Promise<PredictResult> {
    const signal = state.controller.signal
    const generation = captureGeneration
    if (signal.aborted) return { text: '' }
    const trace = (text: string): void => { state.trace(text) }
    const llm = ctx.get?.('llm') as HostLlm | undefined
    if (llm === undefined || typeof llm.stream !== 'function') {
      trace('llm service unavailable')
      return { text: '' }
    }

    const route = resolveRoute(ctx, session, request.provider, request.model)
    const { provider, model } = route
    if (provider === '' || model === '') {
      trace('no model route resolved')
      return { text: '' }
    }
    state.status = { ...state.status, ...route }

    if (context.cached) {
      state.status = { ...state.status, ...context.cached.details, usage: { ...NO_USAGE, cached: true } }
      trace('restored prediction for this reply; no model calls')
      state.source = context.cached.source
      return context.cached.result
    }
    const { history, useDerived } = context
    if (history.length === 0) {
      trace('no conversation to predict from')
      return { text: '' }
    }
    // The trigger only controls reuse. A refresh replaces the same slot, even
    // if the new prediction is silent. Older callers don't supply a trigger.
    let slot: TurnPrediction | undefined
    if (request.mode && request.sessionId) {
      const key = context.key
      if (!key) {
        trace('waiting for an assistant reply')
        return { text: '' }
      }
      // Record the attempt before starting work. Returning to a cancelled or
      // failed turn should not silently issue another paid request.
      slot = { key, result: { text: '' }, details: { error: '本轮预测未完成，可手动重新预测。' } }
      this.predictions.set(request.sessionId, slot)
    }
    const remember = (result: PredictResult): PredictResult => {
      if (slot && !signal.aborted) {
        const { active, startedAt, events, usage, thinking, reasoning, sessionProvider, sessionModel, ...details } = state.status
        slot.details = details
        slot.result = result
        if (state.source) slot.source = state.source
      }
      return result
    }
    let modelInfo: HostModelInfo | undefined
    try { modelInfo = await abortable(resolveCapabilities(llm, provider, model), signal) }
    catch (error) { if (signal.aborted) throw error }
    const declaredEffort = pickLowEffort(modelInfo)
    const contextWindow = modelInfo?.context?.contextWindow
    if (signal.aborted) return { text: '' }
    const builtin = typeof request.promptOverride !== 'string' || !request.promptOverride.trim()
    const stats = builtin && request.includeLearning === true ? this.learning.predictionStats() : undefined
    const system = buildSystem(request.promptOverride, stats, request.preferenceHints)
    const temperature = typeof request.temperature === 'number' && Number.isFinite(request.temperature) ? request.temperature : DEFAULT_SETTINGS.temperature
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
      system: string; message: string; maxTokens: number
      kind: 'summary' | 'prediction' | 'correction'; estimatedInput?: number
    }): Promise<{
      input: ModelInput
      out: string; reasoning: string; inputTokens?: number; summary: string; failure?: string; failureCode?: string
    }> => {
      state.renewDeadline()
      const abort = new AbortController()
      const cancel = (): void => { abort.abort() }
      if (signal.aborted) cancel()
      else signal.addEventListener('abort', cancel, { once: true })
      const deadline = streamDeadline((error) => { abort.abort(error) })
      trace('stream deadlines: first content 60s, idle 30s, maximum 180s; text and thinking both count as progress')
      let iterator: AsyncIterator<HostChunk> | undefined
      // There is only one pending read. A stalled provider must not keep a
      // suspended consumer loop (and its transcript) alive after cancellation.
      let rejectRead: ((reason: unknown) => void) | undefined
      const abortRead = (): void => { rejectRead?.(abort.signal.reason) }
      const checkpoint = call.kind === 'summary'
      let usage: HostTokenUsage | undefined
      let inputTokens: number | undefined
      let outputBytes = 0
      try {
        if (abort.signal.aborted) throw new Error('prediction cancelled')
        const input: ModelInput = {
          provider, model,
          system: call.system, messages: [{ role: 'user', content: [{ type: 'text', text: call.message }] }],
          maxTokens: call.maxTokens, temperature,
          ...(effort === undefined ? {} : { reasoningEffort: effort }),
        }
        const reader = llm.stream({ ...input, signal: abort.signal })[Symbol.asyncIterator]()
        iterator = reader
        abort.signal.addEventListener('abort', abortRead, { once: true })
        let out = ''
        let reasoning = ''
        let reasoningPushedAt = 0
        let textChunks = 0
        let finish = ''
        let failure: string | undefined
        let failureCode: string | undefined
        while (true) {
          abort.signal.throwIfAborted()
          const item = await new Promise<IteratorResult<HostChunk>>((resolve, reject) => {
            rejectRead = reject
            Promise.resolve(reader.next()).then(resolve, reject)
          })
          rejectRead = undefined
          abort.signal.throwIfAborted()
          if (item.done) break
          const chunk = item.value
          if ((chunk?.type === 'text-delta' || chunk?.type === 'reasoning-delta') && typeof chunk.text === 'string' && chunk.text !== '') {
            outputBytes += Buffer.byteLength(chunk.text)
            deadline.progress()
            state.renewDeadline()
          }
          if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
            out += chunk.text
            if (!checkpoint) out = out.slice(0, MAX_RESPONSE_CHARS + 1)
            textChunks += 1
          } else if (chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string') {
            reasoning = (reasoning + chunk.text).slice(-4000)
            const now = Date.now()
            if (state.status.thinking !== true || now - reasoningPushedAt > 250) {
              reasoningPushedAt = now
              state.status = { ...state.status, thinking: true, reasoning }
            }
          } else if (chunk?.type === 'finish') {
            const kind = chunk.reason?.kind ?? 'unknown'
            finish = `finish=${kind}`
            if (kind === 'error' || kind === 'aborted') {
              failure = chunk.reason?.failure?.message ?? kind
              failureCode = chunk.reason?.failure?.code
            }
            if (checkpoint && kind === 'max-tokens') failure = 'context checkpoint reached its output limit'
          } else if (chunk?.type === 'usage') {
            usage = chunk.usage
            // Harness reports cached and uncached prompt tokens separately.
            if (typeof usage?.inputTokens === 'number') {
              inputTokens = usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
            }
          }
          if ((!checkpoint && out.length > MAX_RESPONSE_CHARS) || failure !== undefined) break
        }
        return { input, out, reasoning, summary: `chunks text-delta=${textChunks} ${finish}`,
          ...(inputTokens === undefined ? {} : { inputTokens }),
          ...(failure === undefined ? {} : { failure }),
          ...(failureCode === undefined ? {} : { failureCode }) }
      } finally {
        rejectRead = undefined
        abort.signal.removeEventListener('abort', abortRead)
        deadline.dispose()
        signal.removeEventListener('abort', cancel)
        abort.abort()
        // Do not wait forever for a misbehaving iterator's return(). Adapters
        // receive the same abort signal and are required to settle promptly.
        try { void Promise.resolve(iterator?.return?.()).catch(() => {}) } catch { /* already closed */ }
        // Account for each attempted stream exactly once, including failed and
        // cancelled attempts. Keep estimates separate from provider billing.
        if (iterator !== undefined) {
          state.recordCall(call.kind, inputTokens ?? call.estimatedInput ?? measure(call.system, call.message),
            usage?.outputTokens ?? Math.ceil(outputBytes / 3), usage)
        }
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
    state.status = {
      ...state.status,
      ...(stats ? { learningSamples: { style: stats.style.total, intent: stats.intent.total } } : {}),
      efforts: declaredEffort.all,
      ...(declared === undefined ? {} : { effort: declared }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
    }
    const routeKey = JSON.stringify([request.sessionId ?? '', provider, model, declared, temperature])
    trace(`effort=${declared ?? '(auto)'}; at most one format correction`)
    const outputTokens = 1024
    const prepare = async (correction?: string) => await prepareWindowContext(history, {
      system, measure, signal, outputTokens,
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(modelInfo?.defaultMaxTokens === undefined ? {} : { summaryOutputLimit: modelInfo.defaultMaxTokens }),
      ...(correction === undefined ? {} : { correction }),
      routeKey,
      cache: this.contextSummaries, trace,
      summarize: async (summarySystem, message, maxTokens) => {
        const result = await collect(declared, { system: summarySystem, message, maxTokens, kind: 'summary' })
        if (result.failureCode === 'CONTEXT_WINDOW_EXCEEDED') throw new ContextWindowExceeded(result.failure)
        if (result.failure !== undefined) throw new Error(result.failure)
        return result.out
      },
    })
    let correction: string | undefined
    let prepared: PreparedContext | undefined
    let recoveredWindow = false
    const recoverWindow = (): boolean => {
      if (recoveredWindow || contextWindow === undefined || !Number.isFinite(contextWindow) || contextWindow <= 0 || signal.aborted) return false
      recoveredWindow = true
      prepared = undefined
      measure = conservativeRequestMeter(measure)
      trace('provider confirmed context overflow: re-budgeting complete history with a conservative request estimate')
      return true
    }
    // One format correction and one provider-confirmed context recovery; other
    // errors never multiply calls. Summary chunks are required only on overflow.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (signal.aborted) return { text: '' }
      try {
        const started = Date.now()
        trace(`attempt ${attempt + 1} budget=1024${correction === undefined ? '' : ' with correction'}`)
        if (prepared && correction !== undefined) {
          const message = buildMessage(prepared.entries, correction)
          const inputTokens = measure(system, message)
          if (contextWindow === undefined || contextWindow <= 0 || inputTokens + outputTokens <= contextWindow) {
            prepared = { ...prepared, message, inputTokens }
            trace('correction fits the prepared context; reusing it')
          } else prepared = undefined
        }
        prepared ??= await prepare(correction)
        const transcript = prepared.entries
        state.status = { ...state.status, inputTokens: prepared.inputTokens }
        trace(`context ready: ${prepared.compacted ? 'checkpoint + recent history' : 'full history'}; estimated ${prepared.inputTokens} input + ${outputTokens} reserved output tokens`)
        const call = await collect(declared, {
          system, message: prepared.message, maxTokens: outputTokens,
          kind: correction === undefined ? 'prediction' : 'correction', estimatedInput: prepared.inputTokens,
        })
        if (signal.aborted) return { text: '' }
        // Only a validated suggestion belongs in output. A correction may be cancelled.
        state.status = { ...state.status,
          thinking: call.reasoning.length > 0, reasoning: call.reasoning,
          ...(call.inputTokens !== undefined ? { inputTokens: call.inputTokens } : {}) }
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
        const { text, shape, intent, empty } = decision.verdict
        if (text || empty) {
          const labels = {
            scene: decision.scene,
            ...(decision.previous && { previous: decision.previous }),
            ...(shape === undefined ? {} : { shape }),
            ...(intent === undefined ? {} : { intent }),
            ...(empty && { empty }),
          }
          state.status = { ...state.status, ...labels, ...(text && { output: text }) }
          // Capture the exact successful call, including any checkpoint or format correction.
          // Never send it back to the browser, cache it with the result or log intermediate calls.
          // A second window cannot opt a previously private request into logging.
          const attemptId = metricId(request.captureId) && state.captureId
          if (attemptId && generation === captureGeneration) {
            records.save({ ts: Date.now(), attemptId, request: call.input, candidate: text })
            state.source = { id: attemptId, generation }
          }
          return remember({ text, ...labels })
        }
        trace(`invalid prediction format (${decision.verdict.reason})`)
        if (correction !== undefined) break
        correction = formatCorrection(call.out, decision.verdict.reason)
      } catch (error) {
        if (error instanceof ContextWindowExceeded && recoverWindow()) continue
        state.fail(error)
        return { text: '' }
      }
    }
    state.fail(new Error('模型经过一次格式纠正后，仍未返回可显示的预测。'))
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
