import { replyKey, type ContextEntry } from '../context.ts'

/** One automatic attempt per session and settled assistant reply.
 * Changes to generation settings only affect the next request or refresh. */
export function predictionKey(input: {
  readonly sessionId: string
  readonly turns: readonly (ContextEntry & { readonly replyId?: string })[]
}): string {
  // replyKey is already JSON. Embed it directly so a long legacy transcript
  // isn't serialized and escaped a second time just to scope it to a session.
  return `[${JSON.stringify(input.sessionId)},${replyKey(input.turns, input.turns.at(-1)?.replyId)}]`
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
  private dispatched = false
  private cached: T | undefined

  /** Move to a different reply, invalidating both old work and data. */
  sync(key: string): boolean {
    if (key === this.key) return false
    this.key = key
    this.restart()
    return true
  }

  /** Only a new turn or explicit refresh resets an attempted prediction. */
  restart(): void {
    this.cancel()
    this.dispatched = false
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

  /** Cancelling the debounce is free. Once sent, only a refresh may try again. */
  markDispatched(ticket: PredictionTicket): void {
    if (this.owns(ticket)) this.dispatched = true
  }

  get attempted(): boolean {
    return this.dispatched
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
    this.dispatched = true
    this.active = null
    this.cached = value
    return true
  }
}
