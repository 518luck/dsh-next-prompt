/**
 * Renderer for the trace panel body.
 *
 * Kept apart from the panel's state module so the DOM shape has one owner: the
 * panel tracks which tab is open and what the last status was; this file turns
 * that into elements.
 *
 * @module dsh-next-prompt/client/tracePanelView
 */
import { DEFAULT_PROMPT } from '../prompt.ts'
import { T } from './i18n.ts'
import { getPrefs, setPref } from './prefs.ts'
import type { ModelChoice, PredictStatus } from './predict.ts'
import {
  activeEfforts, activeWindow, currentSessionId, currentTab, getRouteChoice, panelStatus, routeChoices,
  resolveRoute, setRouteChoice, setTab,
} from './tracePanel.ts'

/** Human labels for the host's scene identifiers. */
const SCENE_LABELS: Readonly<Record<string, string>> = {
  options: '助手给了选项',
  awaiting_action: '等待我操作',
  action_completed: '我已回报结果',
  delivered: '助手已交付',
  unclear: '信息不足',
}

/**
 * One titled group of rows.
 * @param title - the group's caption.
 * @returns the group element (append rows to it).
 */
function group(title: string): HTMLElement {
  const wrap = document.createElement('section')
  wrap.className = 'dsh-np-group'
  const caption = document.createElement('p')
  caption.className = 'dsh-np-group-title'
  caption.textContent = title
  wrap.appendChild(caption)
  return wrap
}

/**
 * One labelled row.
 * @param label - the row's name.
 * @param control - the control element.
 * @returns the row.
 */
function row(label: string, control: HTMLElement): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'dsh-np-row'
  const name = document.createElement('span')
  name.className = 'dsh-np-row-name'
  name.textContent = label
  wrap.append(name, control)
  return wrap
}

/**
 * One status chip.
 * @param text - the chip's text.
 * @param tone - visual weight.
 * @returns the chip.
 */
function badge(text: string, tone: 'on' | 'off' | 'idle'): HTMLElement {
  const el = document.createElement('span')
  el.className = `dsh-np-badge dsh-np-badge--${tone}`
  el.textContent = text
  return el
}

/**
 * One entry of a select: a plain option, or a vendor group of them.
 *
 * `optgroup` is what makes a twenty-model list scannable: the headings are not
 * selectable, so grouping costs no extra clicks, and the native popup already
 * renders them the way the platform expects.
 */
type SelectEntry =
  | { readonly value: string; readonly label: string }
  | { readonly group: string; readonly options: readonly { readonly value: string; readonly label: string }[] }

/**
 * A select element over `entries`.
 * @param entries - options and/or groups, in order.
 * @param selected - the current value.
 * @param onChange - called with the new value.
 * @returns the select.
 */
function select(
  entries: readonly SelectEntry[],
  selected: string,
  onChange: (value: string) => void,
): HTMLSelectElement {
  const el = document.createElement('select')
  el.className = 'dsh-np-select'
  for (const entry of entries) {
    if ('group' in entry) {
      const optgroup = document.createElement('optgroup')
      optgroup.label = entry.group
      for (const option of entry.options) optgroup.appendChild(optionElement(option, selected))
      el.appendChild(optgroup)
      continue
    }
    el.appendChild(optionElement(entry, selected))
  }
  el.addEventListener('change', () => { onChange(el.value) })
  return el
}

/**
 * One `<option>`, selected when it matches.
 * @param option - value and label.
 * @param selected - the current value.
 * @returns the option element.
 */
function optionElement(
  option: { readonly value: string; readonly label: string },
  selected: string,
): HTMLOptionElement {
  const item = document.createElement('option')
  item.value = option.value
  item.textContent = option.label
  if (option.value === selected) item.selected = true
  return item
}

/** Write only changed text/styles, keeping native controls and selection intact. */
function text(el: HTMLElement, value: string): void {
  if (el.textContent !== value) el.textContent = value
}
function display(el: HTMLElement, shown: boolean): void {
  const value = shown ? '' : 'none'
  if (el.style.display !== value) el.style.display = value
}
function chip(el: HTMLElement, value: string, tone: 'on' | 'off' | 'idle'): void {
  text(el, value)
  const className = `dsh-np-badge dsh-np-badge--${tone}`
  if (el.className !== className) el.className = className
}

/** One shared switch surface for prediction and local acceptance recording. */
function preferenceSwitch(label: string, className: string, change: () => void): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = `dsh-np-toggle ${className}`
  button.setAttribute('role', 'switch')
  button.setAttribute('aria-label', label)
  button.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    change()
  })
  return button
}
function updateSwitch(button: HTMLButtonElement, checked: boolean, label: string, title: string): void {
  const value = String(checked)
  if (button.getAttribute('aria-checked') !== value) button.setAttribute('aria-checked', value)
  text(button, label)
  if (button.title !== title) button.title = title
}

const optionKeys = new WeakMap<HTMLSelectElement, string>()
function updateOptions(el: HTMLSelectElement, entries: readonly SelectEntry[]): void {
  const key = JSON.stringify(entries)
  if (optionKeys.get(el) === key) return
  optionKeys.set(el, key)
  const fragment = document.createDocumentFragment()
  for (const entry of entries) {
    if ('group' in entry) {
      const optgroup = document.createElement('optgroup')
      optgroup.label = entry.group
      for (const item of entry.options) optgroup.appendChild(optionElement(item, el.value))
      fragment.appendChild(optgroup)
    } else fragment.appendChild(optionElement(entry, el.value))
  }
  el.replaceChildren(fragment)
}
function selectValue(el: HTMLSelectElement, value: string): void {
  if (el.value !== value) el.value = value
}

/** A stable details element: updates never close it or replace its scroll area. */
function detailsBlock(label: string): { el: HTMLDetailsElement; title: HTMLElement; content: HTMLElement } {
  const el = document.createElement('details')
  el.className = 'dsh-np-details'
  const title = document.createElement('summary')
  title.textContent = label
  const content = document.createElement('pre')
  content.className = 'dsh-np-pre'
  el.append(title, content)
  return { el, title, content }
}

/** Only these runtime values change on status frames. */
function createRunView(host: HTMLElement): (status: PredictStatus | null) => void {
  const run = document.createElement('section')
  run.className = 'dsh-np-group dsh-np-run'
  const header = document.createElement('div')
  header.className = 'dsh-np-run-head'
  const heading = document.createElement('p')
  heading.className = 'dsh-np-group-title'
  heading.textContent = '本次预测'
  const state = badge('', 'idle')
  header.append(heading, state)
  const suggestion = document.createElement('p')
  suggestion.className = 'dsh-np-prediction-text'
  const metadata = document.createElement('div')
  metadata.className = 'dsh-np-run-meta'
  const context = document.createElement('span')
  const route = document.createElement('span')
  metadata.append(context, route)
  const failure = document.createElement('p')
  failure.className = 'dsh-np-note'
  failure.dataset.predictionError = ''
  const reasoning = detailsBlock('思考内容')
  const noReasoning = document.createElement('p')
  noReasoning.className = 'dsh-np-note'
  noReasoning.textContent = '思考内容：当前没有思考'
  run.append(header, suggestion, metadata, failure, noReasoning, reasoning.el)
  host.appendChild(run)
  return (status) => {
    const failed = Boolean(status?.error)
    const running = status?.active === true
    const answer = !failed && !running && !status?.empty ? status?.output?.trim() ?? '' : ''
    chip(state, failed ? T('trace.failed') : running ? '生成中' : answer !== '' ? '已生成'
      : status?.empty ? '暂无建议' : '尚未预测', failed ? 'off' : answer !== '' || running ? 'on' : 'idle')
    text(suggestion, answer || (failed ? '本次未生成建议。' : running ? '正在生成下一句建议…'
      : status?.empty ? '这段对话暂时没有合适的续写。' : '会话回复结束后，建议会显示在输入框中。'))
    const suggestionClass = `dsh-np-prediction-text${answer === '' ? '' : ' dsh-np-prediction-text--ready'}`
    if (suggestion.className !== suggestionClass) suggestion.className = suggestionClass
    const used = status?.inputTokens
    const window = activeWindow()
    text(context, used === undefined || used === 0 ? '尚未发起预测'
      : window === undefined ? `上下文 ${used.toLocaleString()} tokens`
      : `上下文 ${used.toLocaleString()} / ${window.toLocaleString()}（${Math.min(100, Math.round((used / window) * 100))}%）`)
    const model = status?.model?.split('/').pop() ?? ''
    text(route, [model, status?.effort].filter(Boolean).join(' · '))
    const fullRoute = status?.provider === undefined ? '' : `${status.provider} / ${status.model ?? ''}`
    if (route.title !== fullRoute) route.title = fullRoute
    display(route, model !== '')
    display(failure, failed)
    text(failure, status?.error ? `${status.error} 按 Ctrl/Cmd+Shift+Space 可重新预测。` : '')
    const reasoningText = status?.reasoning ?? ''
    const hasReasoning = reasoningText.trim() !== ''
    display(noReasoning, !hasReasoning)
    display(reasoning.el, hasReasoning)
    text(reasoning.title, `思考内容（${reasoningText.length} 字符）`)
    text(reasoning.content, reasoningText)
  }
}

/** Build native settings controls once; status frames only update their values. */
function createSettings(host: HTMLElement): (status: PredictStatus | null, choices: readonly ModelChoice[]) => void {
  const modelGroup = group('常用设置')
  const modelSelect = select([], '', (value) => {
    const [provider = '', model = ''] = value.split('\u0000')
    setRouteChoice(value === '' ? {} : { provider, model })
    void resolveRoute(provider, model, currentSessionId())
  })
  const routeNote = document.createElement('p')
  routeNote.className = 'dsh-np-note'
  const effortSelect = select([], '', (effort) => { setRouteChoice({ ...getRouteChoice(), effort }) })
  const temperatures = [
    { value: '0', label: '稳定 0.0' }, { value: '0.3', label: '保守 0.3' },
    { value: '0.5', label: '均衡 0.5' }, { value: '0.8', label: '发散 0.8' }, { value: '1', label: '随机 1.0' },
  ]
  const temperature = select(temperatures, '', (value) => { setPref('temperature', Number(value)) })
  modelGroup.append(row('预测模型', modelSelect), routeNote)
  const advanced = document.createElement('details')
  advanced.className = 'dsh-np-advanced'
  const advancedTitle = document.createElement('summary')
  advancedTitle.textContent = '高级设置'
  const advancedBody = document.createElement('div')
  advancedBody.className = 'dsh-np-advanced-body'
  const options = document.createElement('div')
  options.className = 'dsh-np-advanced-options'
  options.append(row('思考难度', effortSelect), row('温度', temperature))
  advancedBody.appendChild(options)
  advanced.append(advancedTitle, advancedBody)

  const promptArea = document.createElement('textarea')
  promptArea.className = 'dsh-np-prompt'
  promptArea.rows = 8
  promptArea.spellcheck = false
  let storedPrompt = getPrefs().promptOverride
  promptArea.value = storedPrompt === '' ? DEFAULT_PROMPT : storedPrompt
  promptArea.addEventListener('blur', () => {
    const next = promptArea.value
    setPref('promptOverride', next.trim() === DEFAULT_PROMPT.trim() ? '' : next)
  })
  const promptBlock = document.createElement('div')
  promptBlock.className = 'dsh-np-prompt-block'
  const promptHead = document.createElement('div')
  promptHead.className = 'dsh-np-prompt-head'
  const promptName = document.createElement('span')
  promptName.className = 'dsh-np-row-name'
  promptName.textContent = '系统提示词'
  const promptReset = document.createElement('button')
  promptReset.type = 'button'
  promptReset.className = 'dsh-np-reset'
  promptReset.textContent = '恢复默认'
  promptReset.addEventListener('click', () => {
    promptArea.value = DEFAULT_PROMPT
    setPref('promptOverride', '')
  })
  promptHead.append(promptName, promptReset)
  const promptNote = document.createElement('p')
  promptNote.className = 'dsh-np-note'
  promptNote.textContent = '结束编辑后自动保存；可随时恢复内置提示词。'
  promptBlock.append(promptHead, promptArea, promptNote)
  advancedBody.appendChild(promptBlock)
  const metricsGroup = document.createElement('section')
  metricsGroup.className = 'dsh-np-preference'
  const metricsHeader = document.createElement('div')
  metricsHeader.className = 'dsh-np-preference-head'
  const metricsName = document.createElement('span')
  metricsName.className = 'dsh-np-preference-title'
  metricsName.textContent = T('metrics.label')
  const metrics = preferenceSwitch(T('metrics.label'), 'dsh-np-metrics-toggle', () => {
    setPref('metrics', !getPrefs().metrics)
  })
  metricsHeader.append(metricsName, metrics)
  const metricsNote = document.createElement('p')
  metricsNote.className = 'dsh-np-note'
  metricsNote.textContent = T('metrics.note')
  metricsNote.title = '~/.dsh/dsh-next-prompt/metrics.jsonl'
  metricsGroup.append(metricsHeader, metricsNote)
  advancedBody.appendChild(metricsGroup)
  host.appendChild(modelGroup)
  const updateRun = createRunView(host)
  host.appendChild(advanced)
  const noModels = document.createElement('p')
  noModels.className = 'dsh-np-note'
  noModels.textContent = '模型列表暂不可用，仍在跟随会话。'
  modelGroup.appendChild(noModels)
  let lastChoices: readonly ModelChoice[] | null = null
  let lastSessionRoute = ''
  const collator = new Intl.Collator(undefined, { sensitivity: 'base' })
  return (status, choices) => {
    const route = getRouteChoice()
    const sessionProvider = status?.sessionProvider ?? ''
    const sessionModel = status?.sessionModel ?? ''
    const sessionRoute = `${sessionProvider}\u0000${sessionModel}`
    if (choices !== lastChoices || sessionRoute !== lastSessionRoute) {
      lastChoices = choices
      lastSessionRoute = sessionRoute
      const groups = new Map<string, ModelChoice[]>()
      for (const choice of choices) {
        const vendor = choice.providerLabel ?? choice.provider
        const bucket = groups.get(vendor) ?? []
        bucket.push(choice)
        groups.set(vendor, bucket)
      }
      updateOptions(modelSelect, [
        { value: '', label: `跟随会话${sessionProvider === '' ? '' : ` · ${sessionModel || sessionProvider}`}` },
        ...[...groups.entries()].sort(([a], [b]) => collator.compare(a, b)).map(([vendor, bucket]) => ({
          group: vendor,
          options: bucket.map((choice) => ({ value: `${choice.provider}\u0000${choice.model}`, label: choice.modelLabel ?? choice.model })),
        })),
      ])
    }
    const following = route.provider === undefined || route.model === undefined
    selectValue(modelSelect, following ? '' : `${route.provider}\u0000${route.model}`)
    const activeProvider = route.provider ?? sessionProvider
    const activeModel = route.model ?? sessionModel
    const choice = choices.find((entry) => entry.provider === activeProvider && entry.model === activeModel)
    const description = choice === undefined ? `${activeModel} · ${activeProvider}`
      : `${choice.modelLabel ?? choice.model} · ${choice.providerLabel ?? choice.provider}`
    text(routeNote, following ? '默认跟随当前会话，切换会话时自动使用对应模型。' : '此模型仅用于生成下一句建议。')
    if (routeNote.title !== description) routeNote.title = description
    const efforts = choice?.efforts.length ? choice.efforts : activeEfforts()
    updateOptions(effortSelect, [{ value: '', label: '自动（最低档）' }, ...efforts.map((effort) => ({ value: effort, label: effort }))])
    selectValue(effortSelect, route.effort ?? '')
    const prefs = getPrefs()
    const nearest = temperatures.reduce((best, item) => Math.abs(Number(item.value) - prefs.temperature) < Math.abs(Number(best.value) - prefs.temperature) ? item : best, temperatures[2] ?? temperatures[0]!)
    selectValue(temperature, nearest.value)
    // An unsaved textarea draft belongs to the user, not a trace snapshot.
    if (storedPrompt !== prefs.promptOverride && document.activeElement !== promptArea) {
      storedPrompt = prefs.promptOverride
      promptArea.value = storedPrompt === '' ? DEFAULT_PROMPT : storedPrompt
    }
    updateSwitch(metrics, prefs.metrics, T(prefs.metrics ? 'metrics.on' : 'metrics.off'), T(prefs.metrics ? 'metrics.disable' : 'metrics.enable'))
    display(noModels, choices.length === 0)
    updateRun(status)
  }
}

/** Keep existing log rows and append only genuinely new events. */
function createTrace(host: HTMLElement): (status: PredictStatus | null) => void {
  const unavailable = document.createElement('p')
  unavailable.className = 'dsh-np-note'
  unavailable.textContent = T('trace.unavailable')
  const head = document.createElement('div')
  head.className = 'dsh-np-trace-head'
  const active = badge('', 'idle')
  const meta = document.createElement('span')
  head.append(active, meta)
  const scene = badge('', 'idle')
  const sceneRow = row('场景', scene)
  const failure = document.createElement('p')
  failure.className = 'dsh-np-note'
  failure.dataset.predictionError = ''
  host.append(unavailable, head, sceneRow, failure)
  const rows: Array<{ el: HTMLElement; time: HTMLElement; body: HTMLElement }> = []
  return (status) => {
    display(unavailable, status === null)
    display(head, status !== null)
    display(sceneRow, status !== null)
    const events = status?.events ?? []
    while (rows.length > events.length) rows.pop()?.el.remove()
    if (status === null) return
    chip(scene, status.scene === undefined ? '尚未判定' : SCENE_LABELS[status.scene] ?? status.scene, status.scene === undefined ? 'idle' : 'on')
    chip(active, status.error ? T('trace.failed') : status.active ? T('trace.active') : T('trace.done'), status.error ? 'off' : status.active ? 'on' : 'idle')
    display(failure, Boolean(status.error))
    text(failure, status.error ? `${status.error} 按 Ctrl/Cmd+Shift+Space 可重新预测。` : '')
    text(meta, [status.provider === undefined ? '' : `${status.provider}/${status.model ?? ''}`,
      status.effort === undefined ? '' : `effort=${status.effort}`,
      status.inputTokens === undefined ? '' : `${status.inputTokens.toLocaleString()} in`,
    ].filter(Boolean).join(' · '))
    events.forEach((event, index) => {
      let item = rows[index]
      if (item === undefined) {
        const el = document.createElement('div')
        el.className = 'dsh-np-trace-line'
        const time = document.createElement('span')
        time.className = 'dsh-np-trace-time'
        const body = document.createElement('span')
        body.className = 'dsh-np-trace-text'
        el.append(time, body)
        host.appendChild(el)
        item = { el, time, body }
        rows.push(item)
      }
      text(item.time, `${(event.t / 1000).toFixed(1)}s`)
      text(item.body, event.text)
    })
  }
}

interface PanelView {
  readonly settings: HTMLElement
  readonly trace: HTMLElement
  readonly settingsButton: HTMLElement
  readonly traceButton: HTMLElement
  readonly predictionToggle: HTMLButtonElement
  readonly updateSettings: ReturnType<typeof createSettings>
  readonly updateTrace: ReturnType<typeof createTrace>
}
const views = new WeakMap<HTMLDivElement, PanelView>()

/** Reconcile the panel without replacing native controls, focus or scroll. */
export function paintPanel(host: HTMLDivElement): void {
  let view = views.get(host)
  if (view === undefined) {
    const tabs = document.createElement('div')
    tabs.className = 'dsh-np-tabs'
    const buttons = (['settings', 'trace'] as const).map((key) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = key === 'settings' ? '设置' : '轨迹'
      button.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        setTab(key)
      })
      tabs.appendChild(button)
      return button
    })
    const predictionToggle = preferenceSwitch(T('settings.enabled'), 'dsh-np-enable', () => {
      setPref('enabled', !getPrefs().enabled)
    })
    tabs.appendChild(predictionToggle)
    const settings = document.createElement('div')
    settings.className = 'dsh-np-panel-body'
    const trace = document.createElement('div')
    trace.className = 'dsh-np-panel-body'
    host.append(tabs, settings, trace)
    view = { settings, trace, settingsButton: buttons[0]!, traceButton: buttons[1]!, predictionToggle,
      updateSettings: createSettings(settings), updateTrace: createTrace(trace) }
    views.set(host, view)
  }
  const enabled = getPrefs().enabled
  updateSwitch(view.predictionToggle, enabled, T(enabled ? 'prediction.on' : 'prediction.off'), T(enabled ? 'prediction.disable' : 'prediction.enable'))
  const settings = currentTab() === 'settings'
  display(view.settings, settings)
  display(view.trace, !settings)
  const settingsClass = `dsh-np-tab${settings ? ' dsh-np-tab--on' : ''}`
  const traceClass = `dsh-np-tab${settings ? '' : ' dsh-np-tab--on'}`
  if (view.settingsButton.className !== settingsClass) view.settingsButton.className = settingsClass
  if (view.traceButton.className !== traceClass) view.traceButton.className = traceClass
  if (settings) view.updateSettings(panelStatus(), routeChoices())
  else view.updateTrace(panelStatus())
}
