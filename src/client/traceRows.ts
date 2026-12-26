import type { TraceEvent } from './predict.ts'

/** The bridge may clone an unchanged rolling log on every reasoning update. */
export function sameEvents(a: readonly TraceEvent[], b: readonly TraceEvent[]): boolean {
  return a === b || (a.length === b.length && a.every((event, i) =>
    event.t === b[i]?.t && event.text === b[i]?.text))
}

/** Presentation only. The host keeps its original messages and timestamps. */
export interface TraceRow {
  label: string
  text: string
  raw: string
  count: number
}

const gates = new Map([
  ['dialog open', '弹窗处于打开状态'],
  ['disabled by preference', '预测已关闭'],
  ['session running', '助手仍在回复'],
  ['session removed', '会话已移除'],
  ['already pending', '已有预测正在处理'],
  ['composer editor host not found', '未找到输入框'],
  ['phase=adjudicating', '正在等待确认'],
  ['phase=submitting', '正在提交消息'],
  ['phase=sending', '正在发送消息'],
])

const efforts = new Map([
  ['(auto)', '自动'], ['none', '关闭'], ['off', '关闭'], ['minimal', '最低'],
  ['low', '低'], ['medium', '中'], ['high', '高'], ['max', '最高'],
])
export const effortLabel = (id: string) => efforts.get(id) ?? id

function contextSize(size: number): string {
  return (size % 10000 === 0 ? size / 10000 + ' 万' : size.toLocaleString('zh-CN')) + ' Token'
}

function gate(note: string): [string, string] {
  const draft = /^draft not empty \((\d+) chars\)$/.exec(note)
  if (draft) return ['跳过预测', `输入框已有 ${draft[1]} 个字符`]
  const request = /^requesting \((\d+) turns, (\d+) assistant, (\d+) routed, (auto|manual)\)$/.exec(note)
  if (request) return [request[4] === 'manual' ? '手动预测' : '自动预测', `准备请求，共 ${request[1]} 条消息，其中助手回复 ${request[2]} 条`]
  if (note.startsWith('shape: ')) return ['消息检查', '部分助手回复缺少模型信息']
  const reason = gates.get(note)
  if (reason) return ['跳过预测', reason]
  if (note.startsWith('phase=')) return ['跳过预测', '输入框当前状态为 ' + note.slice(6)]
  return ['触发检查', note]
}

const resolving = 'routeInfo: resolving '
const metadata = 'routeInfo: raw='
const tiers = 'routeInfo: efforts='

/** The host may truncate the JSON, or drop the start of a group from its rolling log. */
function parse(value: string): unknown {
  try { return JSON.parse(value) } catch { return undefined }
}

function modelSummary(route: string, raw?: string, levels?: string): string {
  const info = parse(raw?.slice(metadata.length) ?? 'null') as { name?: unknown; context?: { contextWindow?: unknown } } | null | undefined
  const name = typeof info?.name === 'string' ? info.name : route
  const lines = name ? [name] : []
  const size = info?.context?.contextWindow
  if (typeof size === 'number' && size > 0) lines.push('上下文 ' + contextSize(size))
  if (levels) {
    const ids = parse(levels.slice(tiers.length))
    if (Array.isArray(ids) && ids.every(id => typeof id === 'string')) {
      lines.push(ids.length ? '可选推理强度　' + ids.map(effortLabel).join('、') : '模型未声明推理强度')
    } else lines.push('无法读取推理强度')
  }
  return lines.join('\n') || '模型信息不完整'
}

const messages = new Map([
  ['prediction cancelled', '预测已取消'],
  ['llm service unavailable', '模型服务暂不可用'],
  ['no model route resolved', '未找到可用的预测模型'],
  ['official history unavailable; requesting desktop turns', '无法读取会话历史，改用桌面端消息'],
  ['no conversation to predict from', '暂无可用于预测的对话'],
  ['waiting for an assistant reply', '等待助手回复'],
  ['restored prediction for this reply; no model calls', '已复用本轮预测，未再次调用模型'],
  ['model context window unavailable: preserving all history without a guessed input ceiling', '未获取到上下文上限，保留全部历史'],
  ['provider confirmed context overflow: re-budgeting complete history with a conservative request estimate', '上下文超出上限，正在重新计算可用空间'],
  ['correction fits the prepared context; reusing it', '当前上下文可容纳格式修正，继续使用'],
  ['context checkpoint reached its output limit', '对话摘要已达到输出上限'],
  ['efforts declared: none declared', '模型未声明推理强度'],
  ['use one complete thought on a single line', '建议需要写成一行'],
  ['runaway length (guard only)', '建议过长'],
  ['empty', '建议为空'],
  ['expected a block-style YAML mapping with a string next.text (legacy: text)', 'YAML 中缺少有效的建议文本'],
])

/** Keep unfamiliar messages and provider errors readable even across host upgrades. */
function describe(raw: string): string {
  const known = messages.get(raw)
  if (known) return known
  let m = /^route (.+); (Harness derived history|desktop UI fallback) \((\d+) complete messages\)$/.exec(raw)
  if (m) return `使用 ${m[1]}，从${m[2] === 'desktop UI fallback' ? '桌面端' : '会话历史'}读取 ${m[3]} 条消息`
  m = /^model context window=(\d+); request token counts are estimated(.*)$/.exec(raw)
  if (m) return `上下文上限 ${contextSize(Number(m[1]))}，${m[2] === ' by Harness' ? '由 DSH 估算用量' : '使用备用估算方式'}`
  m = /^requested effort (\S+) is not declared by this route; using (\S+)$/.exec(raw)
  if (m) return `模型未声明「${effortLabel(m[1]!)}」档，改用「${effortLabel(m[2]!)}」`
  if (raw.startsWith('efforts declared: ')) {
    const ids = raw.slice('efforts declared: '.length).split(' default=')[0]!.split(' | ')
    return '可选推理强度　' + ids.map(id => effortLabel(id.split('(')[0]!)).join('、')
  }
  m = /^effort=(\S+); at most one format correction$/.exec(raw)
  if (m) return `推理强度为「${effortLabel(m[1]!)}」，最多修正一次格式`
  m = /^attempt (\d+) budget=(\d+)( with correction)?$/.exec(raw)
  if (m) return `第 ${m[1]} 次尝试${m[3] ? '（修正格式）' : ''}，输出上限 ${m[2]} Token`
  m = /^context ready: (.+); estimated (\d+) input \+ (\d+) reserved output tokens$/.exec(raw)
  if (m) return `使用${m[1] === 'full history' ? '完整对话' : '摘要和近期对话'}，预计输入 ${m[2]} Token，预留输出 ${m[3]} Token`
  m = /^stream deadlines: first content (\d+)s, idle (\d+)s, maximum (\d+)s;/.exec(raw)
  if (m) return `等待首段内容最多 ${m[1]} 秒，后续间隔最多 ${m[2]} 秒，总时限 ${m[3]} 秒`
  m = /^attempt done in (\d+)ms, (\d+) chars, chunks text-delta=(\d+)/.exec(raw)
  if (m) return `模型返回 ${m[2]} 个字符，耗时 ${m[1]} ms`
  m = /^reused checkpoint for (\d+) unchanged earlier messages$/.exec(raw)
  if (m) return `已复用前 ${m[1]} 条消息的摘要`
  m = /^continuing from checkpoint after (\d+) earlier characters$/.exec(raw)
  if (m) return `从已有摘要继续，已处理 ${m[1]} 个字符`
  m = /^context window exceeded: .*; preserving (\d+) recent complete messages$/.exec(raw)
  if (m) return `对话超过上下文上限，保留最近 ${m[1]} 条完整消息`
  m = /^prediction-only checkpoint: processed (\d+)\/(\d+) earlier characters$/.exec(raw)
  if (m) return `正在生成预测摘要，已处理 ${m[1]} / ${m[2]} 个字符`
  m = /^invalid prediction format \((.*)\)$/.exec(raw)
  if (m) return '预测格式无效，' + (messages.get(m[1]!) ?? m[1])
  if (raw.startsWith('prediction failed: ')) {
    const error = raw.slice('prediction failed: '.length)
    return '预测失败，' + (messages.get(error) ?? error)
  }
  return raw
}

/** Group identical checks only within a block of untimed diagnostics.
 * A timed event starts a new block, keeping prediction attempts in order.
 */
export function traceRows(events: readonly TraceEvent[], chinese: boolean): TraceRow[] {
  const rows: TraceRow[] = []
  const checks = new Map<string, TraceRow>()
  function check(raw: string, label: string, text: string) {
    const prior = checks.get(raw)
    if (prior) { prior.count++; return }
    const row = { label, text, raw, count: 1 }
    checks.set(raw, row)
    rows.push(row)
  }
  for (let i = 0; i < events.length; i++) {
    const { t, text: raw } = events[i]!
    if (chinese && t === 0) {
      if (raw.startsWith('gate: ')) {
        check(raw, ...gate(raw.slice(6)))
        continue
      }
      if (raw.startsWith(resolving) || raw.startsWith(metadata)) {
        const start = i
        const route = raw.startsWith(resolving) ? raw.slice(resolving.length) : ''
        // Collapse only adjacent entries belonging to this lookup.
        const next = (prefix: string) => {
          const event = events[i + 1]
          if (event?.t !== 0 || !event.text.startsWith(prefix)) return undefined
          i++
          return event.text
        }
        const info = route ? next(metadata) : raw
        const levels = info && next(tiers)
        const source = events.slice(start, i + 1).map(e => e.text).join('\n')
        check(source, '模型配置', info ? modelSummary(route, info, levels) : '正在读取 ' + route)
        continue
      }
      if (raw.startsWith(tiers)) {
        check(raw, '模型配置', modelSummary('', undefined, raw))
        continue
      }
      if (raw.startsWith('routeInfo: ')) {
        const note = raw.slice('routeInfo: '.length)
        check(raw, '模型配置', note === 'no route resolved' ? '未找到可用模型' : note.replace(/^resolveModelInfo threw: /, '读取失败，'))
        continue
      }
      const list = /^listModels\((.*)\) failed: (.*)$/.exec(raw)
      if (list) {
        check(raw, '模型列表', `无法读取 ${list[1]} 的模型列表，${list[2]}`)
        continue
      }
    }
    checks.clear()
    const label = t < 1000 ? `${t} ms` : `${(t / 1000).toFixed(1)} s`
    rows.push({ label, text: chinese ? describe(raw) : raw, raw, count: 1 })
  }
  return rows
}
