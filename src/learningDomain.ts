/** One host owns the DSH domain. Every window subscribes to its committed state. */
import type { Context } from '@deepseek-ai/cordis'
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { LatestValue } from './hostRuntime.ts'
import { LEARNABLE_INTENTS, SHAPES } from './prompt.ts'
import { REPLY_KINDS } from './client/learning.ts'
import { applyLearning, emptyLearning, learningTotals, type LearningChange, type LearningFrame, type LearningState } from './learningState.ts'

const style = z.enum(SHAPES)
const intent = z.enum(LEARNABLE_INTENTS)
const reply = z.enum(REPLY_KINDS)
const count = z.number().int().min(0)
const styles = z.partialRecord(style, count)
const intents = z.partialRecord(intent, count)
const record = z.strictObject({
  enabled: z.boolean(), style: styles, intent: intents,
  byIntent: z.partialRecord(intent, styles),
  byReply: z.partialRecord(reply, intents),
})
const command = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('enable'), enabled: z.boolean() }),
  z.strictObject({ kind: z.literal('sample'), shape: style.optional(), intent: intent.optional(), reply: reply.optional() }),
])

const spec = defineDomain({
  name: 'dsh_next_suggestion_learning',
  version: 1,
  tables: { preferences: domainTable<string, LearningState>(record) },
})
const KEY = 'profile'

export class LearningDomain {
  private readonly updates = new LatestValue<LearningFrame>({ status: 'loading' })
  private readonly ctx: Context
  private opening?: Promise<Domain<typeof spec>>
  private closed = false

  constructor(ctx: Context) { this.ctx = ctx }

  /** Use the committed snapshot shared with settings, without opening storage on the prediction path. */
  predictionStats() {
    const frame = this.updates.current
    if (frame.status !== 'ready' || !frame.state.enabled) return undefined
    const stats = learningTotals(frame.state)
    return stats.style.total || stats.intent.total ? stats : undefined
  }

  private async open(): Promise<Domain<typeof spec>> {
    const facility = this.ctx.get('storageDomain')
    if (!facility) throw new Error('DSH storageDomain unavailable')
    const domain = await facility.open(spec)
    try {
      const table = domain.table('preferences')
      // Only this shared opening promise can create the row. All later writes use update.
      if (!table.get(KEY)) await table.put(KEY, emptyLearning())
      this.updates.publish({ status: 'ready', state: table.get(KEY)! })
      return domain
    } catch (error) {
      await domain.close()
      throw error
    }
  }

  private ready(): Promise<Domain<typeof spec>> {
    if (this.closed) return Promise.reject(new Error('Learning domain closed'))
    return this.opening ??= this.open().catch(error => {
      delete this.opening
      this.updates.publish({ status: 'unavailable' })
      throw error
    })
  }

  observe(signal?: AbortSignal): AsyncIterable<LearningFrame> {
    void this.ready().catch(() => { /* The UI receives an unavailable frame. */ })
    return this.updates.subscribe(signal)
  }

  async update(change: LearningChange): Promise<{ saved: boolean }> {
    if (!command.safeParse(change).success || (change.kind === 'sample' && !change.shape && !change.intent)) {
      return { saved: false }
    }
    try {
      const table = (await this.ready()).table('preferences')
      const state = await table.update(KEY, current => applyLearning(current, change))
      this.updates.publish({ status: 'ready', state })
      return { saved: true }
    } catch {
      // Failed writes never change the counters or report a successful reset.
      return { saved: false }
    }
  }

  async close(): Promise<void> {
    this.closed = true
    this.updates.close()
    const domain = await this.opening?.catch(() => undefined)
    await domain?.close()
  }
}
