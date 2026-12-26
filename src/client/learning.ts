/** Fixed labels for the assistant reply that preceded the actual user message. */
export const REPLY_KINDS = [
  'comparison', 'options', 'implementation', 'verification', 'diagnosis', 'explanation',
] as const
export type ReplyKind = typeof REPLY_KINDS[number]
