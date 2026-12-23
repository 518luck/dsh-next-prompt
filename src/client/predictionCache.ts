/** The complete input that can change a prediction, independent of the UI. */
export interface PredictionIdentity {
  readonly sessionId: string
  readonly turns: readonly {
    readonly role: string
    readonly text: string
    readonly provider?: string
    readonly model?: string
  }[]
  readonly provider?: string
  readonly model?: string
  readonly effort?: string
  readonly temperature: number
  readonly prompt: string
}

/**
 * Keep the full input, including routing metadata. JSON tuples avoid both
 * delimiter collisions and the old last-600-characters aliasing bug. This key
 * remains in memory; it is never included in logs or sent to another service.
 */
export function predictionKey(input: PredictionIdentity): string {
  return JSON.stringify([
    input.sessionId,
    input.turns.map((turn) => [turn.role, turn.text, turn.provider ?? '', turn.model ?? '']),
    input.provider ?? '', input.model ?? '', input.effort ?? '',
    input.temperature, input.prompt,
  ])
}

/** One attempt chain, including its debounce and any transport retry. */
export interface PredictionTicket {
  readonly key: string
  readonly generation: number
}

/** Cache and asynchronous ownership shared by the hook and its offline tests. */
export class PredictionCache<T> {
  private key: string | null = null
  private generation = 0
  private active: PredictionTicket | null = null
  private cached: T | undefined

  /** Move to a different context or setting, invalidating both old work and data. */
  sync(key: string): boolean {
    if (key === this.key) return false
    this.key = key
    this.restart()
    return true
  }

  /** A manual retry must bypass even a cached intentional silence. */
  restart(): void {
    this.cancel()
    this.cached = undefined
  }

  /** Cancel work while retaining a reusable result for the same exact context. */
  cancel(): void {
    this.generation += 1
    this.active = null
  }

  get pending(): boolean {
    return this.active !== null
  }

  read(key: string): T | undefined {
    return key === this.key ? this.cached : undefined
  }

  begin(key: string): PredictionTicket {
    this.sync(key)
    const ticket = { key, generation: ++this.generation }
    this.active = ticket
    return ticket
  }

  /** The live key also catches a render that preceded its invalidation effect. */
  owns(ticket: PredictionTicket, liveKey = this.key): boolean {
    return this.active === ticket && ticket.key === this.key && ticket.key === liveKey
  }

  /** Only the owning attempt can finish the spinner or replace the cache. */
  finish(ticket: PredictionTicket, value?: T): boolean {
    if (!this.owns(ticket)) return false
    this.active = null
    this.cached = value
    return true
  }
}
