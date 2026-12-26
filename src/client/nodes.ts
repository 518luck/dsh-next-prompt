/**
 * Conversation reading for the predictor: session nodes in, role-tagged
 * messages out.
 *
 * This is the plugin's reason to exist. The DOM only exposes rendered text, so
 * a predictor built on it can never send a legal assistant message (that needs
 * `source: { kind: 'model', provider, model }`) and has to fake roles with
 * `user:` / `assistant:` prefixes. The session's own nodes carry the real
 * blocks and the provider metadata, which is exactly what a forked-thread
 * prediction needs.
 *
 * Node shapes differ across DSH generations and are normalized here:
 *   ≤ 0.1.1  `{ kind, seq, content: ContentBlock[] }`
 *   0.1.2 rc the same old-shaped array exposed as `chat.legacy.nodes`
 *   2.0.x    `chatNode`-shaped `{ key, kind, anchorSeq, data }`, blocks under
 *            `data.blocks` (assistant) or `data.content` (user)
 *   0.4.x    the same Chat snapshot, but the assistant view node is
 *            `kind: 'assistant-step'` with `data: { blocks, finalNode, ... }`
 *
 * @module dsh-next-prompt/client/nodes
 */
import { buildPredictionContext, predictionText } from '../context.ts'

/** One role-tagged message ready for the wire. */
export interface Turn {
  readonly role: 'user' | 'assistant'
  readonly text: string
  readonly replyId?: string
  /** Present on assistant turns: the route that produced the message. */
  readonly provider?: string
  readonly model?: string
}

/** Missing/loading snapshots must not manufacture a new selector value. */
const EMPTY_NODES: readonly unknown[] = Object.freeze([])

/** A node as any generation hands it over. */
type NodeLike = {
  key?: unknown
  kind?: unknown
  seq?: unknown
  anchorSeq?: unknown
  content?: unknown
  blocks?: unknown
  data?: unknown
  providerMetadata?: unknown
}

/** Structural view of `providerMetadata` on an assistant node. */
interface ProviderMetadataLike {
  provider?: unknown
  model?: unknown
}

/** The node's ordering identity: anchorSeq (new), then seq (old), then data.seq. */
export function nodeSeq(node: NodeLike): number {
  for (const key of ['anchorSeq', 'seq'] as const) {
    const value = node[key]
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  const data = node.data as { seq?: unknown } | undefined
  return typeof data?.seq === 'number' && Number.isFinite(data.seq) ? data.seq : 0
}

/** Local identity of the last real user node in this projection. Never put it on the wire. */
export function lastUserSeq(nodes: readonly unknown[]): number | undefined {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i] as NodeLike | null | undefined
    if (node?.kind === 'user' || node?.kind === 'steering') return nodeSeq(node)
  }
  return undefined
}

/** The node's content blocks across generations (data.blocks / data.content / content). */
function blocksOf(node: NodeLike): readonly unknown[] {
  const data = node.data as { blocks?: unknown; content?: unknown } | undefined
  for (const candidate of [data?.blocks, data?.content, node.blocks, node.content]) {
    if (Array.isArray(candidate)) return candidate
  }
  return []
}

/**
 * Concatenate the plain-text blocks of one node.
 *
 * Assistant blocks are `{ kind: 'text' | 'reasoning' | 'image' | 'tool-call' }`;
 * user content blocks are `{ type: 'text' | 'image' | ... }`. Images are marked
 * as unread attachments; reasoning and tool traffic are excluded.
 * @param node - one conversation node.
 * @returns trimmed text, or '' when the node carries none.
 */
function textOf(node: NodeLike): string {
  return predictionText(blocksOf(node))
}

/** Assistant view-node kinds: the older `assistant` and 0.4.x `assistant-step`. */
function isAssistantKind(kind: unknown): boolean {
  return kind === 'assistant' || kind === 'assistant-step'
}

/** The provider/model that produced an assistant node, when recorded. */
function routeOf(node: NodeLike): { provider?: string; model?: string } {
  const data = node.data as {
    providerMetadata?: ProviderMetadataLike
    finalNode?: { providerMetadata?: ProviderMetadataLike }
  } | undefined
  const meta = (node.providerMetadata as ProviderMetadataLike | undefined)
    ?? data?.providerMetadata
    ?? data?.finalNode?.providerMetadata
  const provider = typeof meta?.provider === 'string' ? meta.provider : undefined
  const model = typeof meta?.model === 'string' ? meta.model : undefined
  return { ...(provider === undefined ? {} : { provider }), ...(model === undefined ? {} : { model }) }
}

/**
 * Normalize one node into a turn, or null when it is not conversation.
 * @param node - one conversation node.
 * @returns the turn, or null for tool/unknown/empty nodes.
 */
export function toTurn(node: unknown): Turn | null {
  const n = node as NodeLike | null | undefined
  if (n === null || n === undefined) return null
  const kind = n.kind
  if (kind !== 'user' && kind !== 'steering' && !isAssistantKind(kind)) return null
  const text = textOf(n)
  if (text === '') return null
  if (isAssistantKind(kind)) {
    const seq = nodeSeq(n)
    const replyId = seq ? String(seq) : typeof n.key === 'string' ? n.key : undefined
    return { role: 'assistant', text, ...routeOf(n), ...(replyId ? { replyId } : {}) }
  }
  return { role: 'user', text }
}

/**
 * Extract the ordered node array from whichever snapshot shape is present.
 * @param snapshot - the chat/session snapshot.
 * @returns the nodes in conversation order.
 */
export function rawNodes(snapshot: unknown): readonly unknown[] {
  const snapshotLike = snapshot as
    | { legacy?: { nodes?: unknown }; order?: readonly string[]; nodes?: unknown }
    | null
    | undefined
  if (snapshotLike === null || snapshotLike === undefined) return EMPTY_NODES
  const legacy = snapshotLike.legacy?.nodes
  if (Array.isArray(legacy)) return legacy
  const order = snapshotLike.order
  const store = snapshotLike.nodes as { get?: (key: string) => unknown } | null | undefined
  if (Array.isArray(order) && typeof store?.get === 'function') {
    const nodes: unknown[] = []
    for (const key of order) {
      const node = store.get(key)
      if (node !== null && node !== undefined) nodes.push(node)
    }
    return nodes.length > 0 ? nodes : EMPTY_NODES
  }
  if (Array.isArray(snapshotLike.nodes)) return snapshotLike.nodes
  return EMPTY_NODES
}

/**
 * Build the complete conversation text from a desktop session snapshot.
 *
 * Keep full messages so the host can budget for the actual model window.
 * @param nodes - conversation nodes in order.
 * @returns role-tagged turns, oldest → newest.
 */
export function buildTurns(nodes: readonly unknown[]): readonly Turn[] {
  const all: Turn[] = []
  for (const node of nodes) {
    const turn = toTurn(node)
    if (turn !== null) all.push(turn)
  }
  return buildPredictionContext(all)
}

/**
 * Flatten turns into the single-message fallback shape.
 *
 * Used when the roled request is refused or a turn lacks route metadata: the
 * flat form is what the previous implementation always sent, and it demonstrably
 * reaches the model.
 * @param turns - role-tagged turns.
 * @returns `user: …\nassistant: …` blocks, oldest → newest.
 */
export function flatten(turns: readonly Turn[]): string {
  return turns.map((turn) => `${turn.role}: ${turn.text}`).join('\n\n')
}

/**
 * Describe the raw shape of the first assistant node, for the trace.
 *
 * `providerMetadata` is optional on the contract, and the node may be wrapped
 * (`data.providerMetadata`) or flat depending on generation; this reports what
 * was actually there so the fallback is never a mystery.
 * @param nodes - conversation nodes.
 * @returns a one-line shape summary, or '' when no assistant node exists.
 */
export function describeAssistantShape(nodes: readonly unknown[]): string {
  for (const raw of nodes) {
    const node = raw as Record<string, unknown> | null | undefined
    if (node === null || node === undefined) continue
    const data = node.data as Record<string, unknown> | undefined
    const kind = node.kind ?? data?.kind
    if (!isAssistantKind(kind)) continue
    const keys = Object.keys(node).join(',')
    const dataKeys = data === undefined ? '' : Object.keys(data).join(',')
    const finalNode = data?.finalNode as Record<string, unknown> | undefined
    const pm = node.providerMetadata ?? data?.providerMetadata ?? finalNode?.providerMetadata
    const pmShape = pm === undefined ? 'none' : `{${Object.keys(pm as object).join(',')}}`
    return `assistant keys=[${keys}] data=[${dataKeys}] providerMetadata=${pmShape}`
  }
  return ''
}

/** Whether every assistant turn carries the route metadata a legal message needs. */
export function roledReady(turns: readonly Turn[]): boolean {
  return turns.length > 0 && turns.every((turn) => turn.role === 'user' || (turn.provider !== undefined && turn.model !== undefined))
}

/** One submitted user prompt, for the composer's ↑/↓ history. */
export interface PromptMessage {
  /** Stable order identity for append-once dedup. */
  readonly seq: number
  /** Trimmed plain text of the prompt, or null when the node carried none. */
  readonly text: string | null
}

/** The node's user-typed text blocks (old `content` or new `data.content`). */
function promptBlocks(node: NodeLike): readonly unknown[] {
  if (Array.isArray(node.content)) return node.content
  const data = node.data as { content?: unknown } | undefined
  return Array.isArray(data?.content) ? data.content : []
}

/**
 * Normalize one node into a recallable prompt, or null when it is not one.
 *
 * Only the user's own turns become history (`user` and `steering`): the
 * composer recalls what was typed, never what the model answered.
 * @param node - one conversation node.
 * @returns the prompt, or null for non-user/empty nodes.
 */
export function promptMessage(node: unknown): PromptMessage | null {
  const n = node as NodeLike | null | undefined
  if (n === null || n === undefined) return null
  if (n.kind !== 'user' && n.kind !== 'steering') return null
  let text = ''
  for (const block of promptBlocks(n) as ReadonlyArray<{ type?: unknown; text?: unknown }>) {
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      text += block.text
    }
  }
  const trimmed = text.trim()
  if (trimmed === '') return null
  return { seq: nodeSeq(n), text: trimmed }
}
