/** Only file counts, sizes and limits cross the bridge to the settings page. */
export interface StorageUsage {
  readonly contextCount: number
  readonly contextBytes: number
  readonly metricBytes: number
  readonly maxCount: number
  readonly maxBytes: number
  readonly maxMetricBytes: number
}

export type StorageTarget = 'contexts' | 'metrics'

/** Exactly the prediction input passed to the host model, without its AbortSignal. */
export interface ModelInput {
  readonly provider: string
  readonly model: string
  readonly system: string
  readonly messages: readonly {
    readonly role: 'user'
    readonly content: readonly { readonly type: 'text'; readonly text: string }[]
  }[]
  readonly maxTokens: number
  readonly temperature: number
  readonly reasoningEffort?: string
}

/** The original attempt ID also identifies this record on later cache hits. */
export interface PredictionRecord {
  readonly ts: number
  readonly attemptId: string
  readonly request: ModelInput
  readonly candidate: string
}
