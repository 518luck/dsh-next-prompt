/** Validation shared by the build and direct source consumers. */
import { isMap, isScalar, parseDocument } from 'yaml'

export const hintKeys = ['intro', 'shape', 'intent', 'boundary'] as const
export type PreferenceHints = Readonly<Record<typeof hintKeys[number], string>>

export interface PredictionSettings {
  readonly provider: string
  readonly model: string
  readonly effort: string
  readonly temperature: number
  readonly prompt: string
  readonly preferenceHints: PreferenceHints
}

const fields = ['provider', 'model', 'effort', 'temperature', 'prompt'] as const

export function isHintKey(key: string): key is keyof PreferenceHints {
  return hintKeys.some(name => name === key)
}

/** Each dynamic line must keep the sample size and distribution together. */
export function parseHints(value: unknown, current?: PreferenceHints): PreferenceHints {
  if (value === undefined && current) return current
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('preferenceHints 需要填写分组的偏好提示词。')
  }
  for (const key of Object.keys(value)) {
    if (!isHintKey(key)) throw new Error(`不支持的偏好配置项「${key}」。`)
  }
  const merged = { ...current, ...value }
  function phrase(key: typeof hintKeys[number]): string {
    const line = merged[key]
    if (typeof line !== 'string' || !line.trim()) throw new Error(`preferenceHints.${key} 不能为空。`)
    let rest = line
    if (key === 'shape' || key === 'intent') {
      for (const token of [`{{${key}}}`, '{{total}}']) {
        if (!line.includes(token)) throw new Error(`preferenceHints.${key} 需保留 ${token}。`)
        rest = rest.replaceAll(token, '')
      }
    }
    if (/\{\{|\}\}/.test(rest)) {
      throw new Error(`请检查 preferenceHints.${key} 中的占位符。`)
    }
    return line.trim()
  }
  return { intro: phrase('intro'), shape: phrase('shape'), intent: phrase('intent'), boundary: phrase('boundary') }
}

/** Validate the prediction settings and their preference templates. */
function validate(doc: ReturnType<typeof parseDocument>, current?: PredictionSettings): PredictionSettings {
  const problem = doc.errors[0] ?? doc.warnings[0]
  if (problem) {
    const line = problem.linePos?.[0]?.line
    throw new Error(line ? `请检查 YAML 第 ${line} 行的格式或缩进。` : '请检查 YAML 格式。')
  }
  if (!isMap(doc.contents) || doc.contents.items.length === 0) throw new Error('请填写预测配置。')
  const data = doc.toJS({ maxAliasCount: 0 }) as Record<string, unknown>
  for (const key of Object.keys(data)) {
    if (key !== 'preferenceHints' && !fields.some(field => field === key)) throw new Error(`不支持的配置项「${key}」。`)
  }
  function read(key: 'provider' | 'model' | 'effort' | 'prompt'): string {
    const value = Object.hasOwn(data, key) ? data[key] : current?.[key]
    if (typeof value !== 'string' || (key !== 'prompt' && /[\r\n\0]/.test(value))) {
      throw new Error(`${key} 需要填写文本，留空请写 ""。`)
    }
    return key === 'prompt' ? value : value.trim()
  }
  const temperature = Object.hasOwn(data, 'temperature') ? data.temperature : current?.temperature
  if (typeof temperature !== 'number' || !Number.isFinite(temperature) || temperature < 0 || temperature > 1) {
    throw new Error('temperature 应为 0 到 1 之间的数。')
  }
  const provider = read('provider')
  const model = read('model')
  if (Object.hasOwn(data, 'provider') !== Object.hasOwn(data, 'model') || Boolean(provider) !== Boolean(model)) {
    throw new Error('请同时填写 provider 和 model，或将两者都设为 "" 以跟随会话。')
  }
  const preferenceHints = parseHints(data.preferenceHints, current?.preferenceHints)
  return { provider, model, effort: read('effort'), temperature, prompt: read('prompt'), preferenceHints }
}

export function parseSettings(source: string, current?: PredictionSettings): PredictionSettings {
  return validate(parseDocument(source, { resolveKnownTags: false }), current)
}

/** Extract the comments and field order once. The client only fills the scalar slots. */
export function compileConfig(raw: string) {
  const source = raw.replaceAll('\r\n', '\n')
  const doc = parseDocument(source, { resolveKnownTags: false })
  const settings = validate(doc)
  if (!settings.prompt.trim()) throw new Error('内置预测提示词不能为空。')
  const slots = [...fields, ...hintKeys].map(key => {
    const path = isHintKey(key) ? ['preferenceHints', key] : [key]
    const node = doc.getIn(path, true)
    if (!isScalar(node) || !node.range) throw new Error(`内置配置缺少字段 ${key}。`)
    const [start, end] = node.range
    return { key, start, end, literal: node.type === 'BLOCK_LITERAL' }
  }).sort((a, b) => a.start - b.start)

  let offset = 0
  const parts = slots.map(({ key, start, end, literal }) => {
    const prefix = source.slice(offset, start)
    // A literal block includes the line break after the value in its YAML range.
    offset = source[end - 1] === '\n' ? end - 1 : end
    return { prefix, key, literal }
  })
  return { settings, preview: { parts, suffix: source.slice(offset) } }
}
