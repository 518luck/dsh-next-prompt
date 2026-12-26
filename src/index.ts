import type { Context } from '@deepseek-ai/cordis'
import { NextPromptService } from './predict.ts'

export function apply(ctx: Context): void {
  ctx.plugin(NextPromptService)
}

export { NextPromptService }
export type { StorageUsage, StorageTarget } from './recordTypes.ts'
export type { LearningChange, LearningFrame, LearningState } from './learningState.ts'
export type { PredictRequest, PredictResult, PredictStatus, TraceEvent, WireTurn } from './predict.ts'
