/** Built-in prediction settings and the read-only preview. */
import { isMap, parseDocument } from 'yaml'
import { CONFIG_SOURCE } from './configSource.ts'

const hintKeys = ['intro', 'shape', 'intent', 'boundary'] as const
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

/** Each dynamic line must keep the sample size and distribution together. */
function parseHints(value: unknown, current?: PreferenceHints): PreferenceHints {
  if (value === undefined && current) return current
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('preferenceHints 需要填写分组的偏好提示词。')
  }
  for (const key of Object.keys(value)) {
    if (!hintKeys.some(name => name === key)) throw new Error(`不支持的偏好配置项「${key}」。`)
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
export function parseSettings(source: string, current?: PredictionSettings): PredictionSettings {
  const doc = parseDocument(source, { resolveKnownTags: false })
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

export const DEFAULT_SETTINGS = parseSettings(CONFIG_SOURCE)
if (!DEFAULT_SETTINGS.prompt.trim()) throw new Error('内置预测提示词不能为空。')

/** Keep only user changes so an untouched installation follows new bundled defaults. */
export function hintOverride(value: unknown): PreferenceHints | null {
  const defaults = DEFAULT_SETTINGS.preferenceHints
  if (!value) return null
  try {
    const hints = parseHints(value, defaults)
    return hintKeys.some(key => hints[key] !== defaults[key]) ? hints : null
  } catch {
    return null
  }
}

/** Show current settings with the built-in comments and block style. */
export function settingsYaml(settings: PredictionSettings): string {
  const doc = parseDocument(CONFIG_SOURCE)
  for (const key of fields) doc.set(key, settings[key])
  for (const key of hintKeys) doc.setIn(['preferenceHints', key], settings.preferenceHints[key])
  return doc.toString({ lineWidth: 0 })
}
