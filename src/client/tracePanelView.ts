/**
 * Renderer for the trace panel body.
 *
 * Kept apart from the panel's state module so the DOM shape has one owner: the
 * panel tracks which tab is open and what the last status was; this file turns
 * that into elements.
 *
 * @module dsh-next-suggestion/client/tracePanelView
 */
import { DEFAULT_SETTINGS, settingsYaml } from '../config.ts'
import type { StorageTarget, StorageUsage } from '../recordTypes.ts'
import { DEFAULT_PROMPT, SHAPE_LABELS as SHAPES, INTENT_LABELS as INTENTS } from '../prompt.ts'
import type { ReplyKind } from './learning.ts'
import { T } from './i18n.ts'
import { getPrefs, learningSummary, setPref } from './prefs.ts'
import { panelIcon } from './panelIcons.ts'
import { describeHelp, helpText, mountSettingsHelp } from './settingsHelp.ts'
import { effortLabel, sameEvents, traceRows } from './traceRows.ts'
import { modelId, modelOptions, type RoutePickers } from './routePickers.ts'
import { getActiveBridge, type ModelChoice, type PredictStatus } from './predict.ts'
import {
  currentTab, getRouteChoice, panelComposer, panelRoute, watchSettings, panelStatus, routeChoices, setRouteChoice, setTab,
} from './tracePanel.ts'

/** Human labels for the host's scene identifiers. */
const SCENE_LABELS: Readonly<Record<string, string>> = {
  options: '助手给了选项',
  awaiting_action: '等待我操作',
  action_completed: '我已回报结果',
  delivered: '助手已交付',
  unclear: '信息不足',
  unknown: '未判定',
}

const LEARNING_LABELS = { ...SHAPES, ...INTENTS }
const REPLIES: Record<ReplyKind, string> = {
  options: '列出方案', comparison: '对比方案', implementation: '完成修改',
  verification: '报告测试结果', diagnosis: '诊断问题', explanation: '解释原理',
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, name: string, label = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  el.className = 'dsh-np-' + name
  if (label) el.textContent = label
  return el
}

function action(name: string, label: string, onClick: () => void): HTMLButtonElement {
  const button = element('button', name, label)
  button.type = 'button'
  button.addEventListener('click', onClick)
  return button
}

function settingLabel(tag: 'h3' | 'span' | 'strong', name: string, label: string, help: string): HTMLElement {
  const title = element(tag, name)
  title.appendChild(helpText(label, help))
  return title
}

function predictionRow(label: string, help: string, control: HTMLElement, kind = 'row'): HTMLElement {
  const row = element('div', kind)
  row.append(settingLabel('span', 'row-name', label, help), control)
  return row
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

/** Show the current composer's suggestion, even when a host snapshot is older. */
function createRunView(host: HTMLElement): (status: PredictStatus | null) => void {
  const preview = element('div', 'preview')
  const suggestion = element('p', 'prediction-text')
  suggestion.setAttribute('role', 'status')
  const inserted = badge('', 'on')
  const retry = action('retry', '', () => {
    const composer = panelComposer()
    if (!retry.disabled && composer?.canRequest && !composer.refreshing()) composer.requestNow()
  })
  const retryLabel = element('span', 'action-label', '重新预测')
  retry.append(panelIcon('refresh'), retryLabel)
  preview.append(suggestion, retry)
  const failure = element('p', 'note')
  failure.dataset.predictionError = ''
  const summary = element('div', 'spec')
  const model = element('span', 'model')
  const response = element('span', 'response')
  summary.append(model, inserted, response)
  host.append(preview, failure, summary)

  return (status) => {
    const enabled = getPrefs().enabled
    const composer = panelComposer()
    const draft = enabled ? composer?.draft : undefined
    const answer = enabled ? composer?.suggestion() : undefined
    const accepted = !!draft && !!answer && composer?.acceptedSuggestion() === answer
    const fallback = !!draft && !answer && !composer?.running
    // A session-wide trace cannot supply the current reply's prediction.
    if (composer?.running || (draft && status?.output && status.output !== answer)) status = null
    const running = enabled && (composer?.refreshing() || (!answer && status?.active === true))
    const failed = enabled && !running && !answer && !!status?.error
    const connected = getActiveBridge() !== null
    const ready = connected && composer?.canRequest
    const message = !enabled ? T('prediction.off')
      : composer?.running ? '等待助手回复结束'
      : running ? '正在预测…'
      : failed ? T('trace.failed')
      : !connected ? '预测服务暂不可用'
      : ready ? '暂无建议' : '等待可预测的助手回复'
    text(suggestion, fallback ? draft : answer || message)
    chip(inserted, accepted ? '已采纳' : fallback ? '当前草稿' : '', accepted ? 'on' : 'idle')
    display(inserted, accepted || fallback)
    display(retry, enabled)
    text(retryLabel, running ? '预测中…' : '重新预测')
    retry.disabled = !ready || running
    retry.title = running ? '正在预测' : !ready ? '助手回复结束且输入框可用后可重新预测'
      : draft ? '仅更新面板中的建议，保留当前草稿' : '重新预测当前回合'
    display(failure, failed)
    text(failure, failed ? failureMessage(status) : '')

    const route = panelRoute() ?? getRouteChoice()
    const id = status?.model || route.model
    const provider = status?.model ? status.provider : route.provider
    const choice = routeChoices().find(item => item.model === id && item.provider === provider)
    text(model, choice?.modelLabel || id?.split('/').pop() || '跟随会话')
    model.title = [provider, id].filter(Boolean).join(' / ')
    const usage = status?.usage
    text(response, running ? '进行中' : fallback && answer === '' && !failed ? '暂无新建议'
      : usage ? (usage.cached ? '缓存命中 · ' : '') + usage.elapsedMs + ' ms' : '')
  }
}

function failureMessage(status: PredictStatus | null): string {
  return status?.error ? `${status.error} 按 Ctrl/Cmd+Shift+Space 可重新预测。` : ''
}

function createRunDetails(host: HTMLElement): (status: PredictStatus | null) => void {
  const output = element('p', 'run-output')
  const hint = element('p', 'hint-summary')
  const labels = element('div', 'labels')
  function field(label: string) {
    const item = element('span', 'label')
    const value = element('strong', 'label-value')
    item.append(element('span', 'label-key', label), value)
    labels.appendChild(item)
    return { item, value }
  }
  const scene = field('场景')
  const shape = field('表达')
  const intent = field('意图')
  const usageDetails = element('details', 'cost')
  const metadata = element('summary', 'run-meta')
  const context = element('span', 'context')
  const latency = element('span', 'latency')
  metadata.append(context, latency)
  const usageLine = element('p', 'note')
  usageLine.dataset.predictionUsage = ''
  const usageBody = element('div', 'usage-body')
  usageBody.appendChild(usageLine)
  usageDetails.append(metadata, usageBody)
  const reasoning = detailsBlock('思考内容')
  host.append(output, labels, hint, usageDetails, reasoning.el)
  return (status) => {
    const answer = !status?.error && !status?.active && !status?.empty ? status?.output?.trim() ?? '' : ''
    text(output, answer)
    display(output, !!answer)
    const samples = status?.learningSamples
    const applied = [samples?.style && `表达 ${samples.style} 条`, samples?.intent && `意图 ${samples.intent} 条`].filter(Boolean)
    text(hint, applied.length ? '本次提供的统计 · ' + applied.join(' / ') : '')
    display(hint, applied.length > 0)
    display(labels, !!answer || !!status?.scene)
    display(shape.item, !!answer)
    display(intent.item, !!answer)
    text(scene.value, status?.scene ? SCENE_LABELS[status.scene] ?? '未判定' : '未判定')
    text(shape.value, answer && status?.shape ? SHAPES[status.shape] ?? '未分类' : '未分类')
    text(intent.value, answer && status?.intent ? INTENTS[status.intent] ?? '未分类' : '未分类')
    const used = status?.inputTokens
    const window = status?.contextWindow
    const usage = status?.usage
    display(usageDetails, !!usage || !!used)
    display(usageLine, usage !== undefined)
    text(latency, usage ? [usage.cached ? '命中缓存' : '用量明细', usage.elapsedMs + ' ms'].join(' · ') : '调用详情')
    text(usageLine, usage === undefined ? '' : usage.cached
      ? `命中预测缓存 · 无新增模型调用 · ${usage.elapsedMs} ms`
      : [
        `累计输入 ${usage.inputTokens.toLocaleString()}，输出 ${usage.outputTokens.toLocaleString()} tokens${usage.estimated ? '（含估算）' : ''}`,
        `预测 ${usage.predictionCalls} 次，摘要 ${usage.summaryCalls} 次`,
        usage.summaryCalls ? `摘要输入 ${usage.summaryTokens.toLocaleString()}` : '',
        usage.correctionTokens ? `纠正输入 ${usage.correctionTokens.toLocaleString()}` : '',
        usage.cacheReadTokens ? `缓存读取 ${usage.cacheReadTokens.toLocaleString()}` : '',
        usage.cacheWriteTokens ? `缓存写入 ${usage.cacheWriteTokens.toLocaleString()}` : '',
        `${usage.elapsedMs} ms`,
      ].filter(Boolean).join(' · '))
    text(context, used === undefined || used === 0 ? (usage?.cached ? '缓存结果' : '尚未发起预测')
      : window === undefined ? `上下文 ${used.toLocaleString()} tokens`
      : `上下文 ${used.toLocaleString()} / ${window.toLocaleString()}（${Math.min(100, Math.round((used / window) * 100))}%）`)
    const reasoningText = status?.reasoning ?? ''
    const hasReasoning = reasoningText.trim() !== ''
    display(reasoning.el, hasReasoning)
    text(reasoning.title, `思考内容（${reasoningText.length} 字符）`)
    text(reasoning.content, reasoningText)
  }
}

/** Read when the preview opens so it reflects the latest saved edits. */
function currentSettingsYaml(): string {
  const { provider = '', model = '', effort = '' } = getRouteChoice()
  const { temperature, promptOverride, preferenceHints } = getPrefs()
  return settingsYaml({
    provider, model, effort, temperature, prompt: promptOverride.trim() ? promptOverride : DEFAULT_PROMPT,
    preferenceHints: preferenceHints ?? DEFAULT_SETTINGS.preferenceHints,
  })
}

function savePrompt(value: string): void {
  setPref('promptOverride', !value.trim() || value.trim() === DEFAULT_PROMPT ? '' : value)
}

export interface PredictionControls extends RoutePickers {
  config: { host: HTMLElement; read: () => string; followModel: string }
}

type RenderControls = (controls: PredictionControls | null) => void

/** Keep the form stable while React renders the DSH menus and configuration viewer. */
function createSettings(host: HTMLElement, configHost: HTMLElement, renderControls: RenderControls): (status: PredictStatus | null, choices: readonly ModelChoice[]) => void {
  const modelGroup = element('section', 'model-group')
  const modelRow = element('div', 'model-row')
  const modelInfo = element('div', 'model-info')
  const modelName = element('span', 'model-name')
  const provider = element('p', 'note')
  const providerName = element('span', 'model-provider')
  provider.append(element('span', 'provider-label', '提供商'), providerName)
  modelInfo.append(modelName, provider)
  const modelHost = element('div', 'picker')
  modelRow.append(modelInfo, modelHost)
  modelGroup.append(settingLabel('h3', 'section-title', '预测模型', T('settings.model.note')), modelRow)

  const generationGroup = element('section', 'generation-group')
  const parameters = element('div', 'parameters')
  const effortHost = element('div', 'picker')
  const temperature = element('input', 'temperature')
  temperature.type = 'range'
  temperature.min = '0'
  temperature.max = '1'
  temperature.step = '0.01'
  temperature.setAttribute('aria-label', '温度')
  const readout = element('span', 'temperature-value')
  const slider = element('span', 'slider')
  slider.append(temperature, readout)
  let storedTemperature: number | undefined
  temperature.addEventListener('input', () => text(readout, temperature.value))
  temperature.addEventListener('change', () => setPref('temperature', Number(temperature.value)))
  parameters.append(
    predictionRow('推理强度', T('settings.effort.note'), effortHost),
    predictionRow('温度', T('settings.temperature.note'), slider),
  )
  generationGroup.append(settingLabel('h3', 'section-title', '生成参数', T('settings.generation.note')), parameters)

  const advanced = element('details', 'advanced')
  const summary = document.createElement('summary')
  const promptState = element('span', 'prompt-state')
  summary.append(settingLabel('h3', 'section-title', '系统提示词', T('settings.prompt.note')), promptState)

  const promptArea = document.createElement('textarea')
  promptArea.className = 'dsh-np-prompt'
  promptArea.setAttribute('aria-label', '系统提示词')
  promptArea.rows = 8
  promptArea.spellcheck = false
  let storedPrompt = getPrefs().promptOverride
  promptArea.value = storedPrompt === '' ? DEFAULT_PROMPT : storedPrompt
  promptArea.addEventListener('blur', () => {
    // An unchanged focused editor must not undo edits from another window.
    if (promptArea.value !== (storedPrompt || DEFAULT_PROMPT)) savePrompt(promptArea.value)
    storedPrompt = getPrefs().promptOverride
    promptArea.value = storedPrompt || DEFAULT_PROMPT
  })
  const promptBlock = element('div', 'prompt-block')
  const promptHead = element('div', 'prompt-head')
  const promptReset = action('reset', '恢复默认', () => {
    promptArea.value = DEFAULT_PROMPT
    setPref('promptOverride', '')
  })
  promptHead.appendChild(promptReset)
  const backup = detailsBlock('')
  backup.title.appendChild(helpText('查看旧版提示词备份（仅本机）', T('settings.backup.note')))
  promptBlock.append(promptHead, promptArea, backup.el)
  advanced.append(summary, promptBlock)
  host.append(modelGroup, generationGroup, advanced)
  let previous: { choices: readonly ModelChoice[]; key: string; controls: PredictionControls } | undefined
  return (status, choices) => {
    const route = getRouteChoice()
    const info = panelRoute()
    const following = route.provider === undefined || route.model === undefined
    const sessionProvider = info?.sessionProvider ?? (following ? info?.provider : undefined) ?? status?.sessionProvider ?? ''
    const sessionModel = info?.sessionModel ?? (following ? info?.model : undefined) ?? status?.sessionModel ?? ''
    const followLabel = following || !sessionProvider ? '跟随会话' : `跟随会话 · ${sessionModel || sessionProvider}`
    const activeProvider = route.provider ?? sessionProvider
    const activeModel = route.model ?? sessionModel
    const routeId = [activeProvider, activeModel].filter(Boolean).join('/')
    const followModel = following && activeModel ? routeId : ''
    const choice = choices.find((entry) => entry.provider === activeProvider && entry.model === activeModel)
    const selectedId = modelId(route)
    const sameModel = status?.provider === activeProvider && status?.model === activeModel
    const efforts = info && !info.error ? info.efforts
      : choice?.efforts.length ? choice.efforts : (sameModel ? status?.efforts : undefined) ?? []
    // Reuse the same React state on trace frames unrelated to the menus.
    const key = JSON.stringify([followLabel, followModel, selectedId, route.effort, efforts])
    if (!previous || previous.choices !== choices || previous.key !== key) {
      const controls: PredictionControls = {
        config: { host: configHost, read: currentSettingsYaml, followModel },
        model: {
          host: modelHost, label: '预测模型', selectedId, options: modelOptions(choices, followLabel, route),
          buttonLabel: following ? '跟随会话' : '指定模型',
        },
        effort: {
          host: effortHost, label: '推理强度',
          selectedId: route.effort && efforts.includes(route.effort) ? route.effort : '',
          options: ['', ...efforts].map(effort => ({
            id: effort, label: effort || '自动（最低档）', route: { ...route, effort },
          })),
        },
        select: setRouteChoice,
      }
      previous = { choices, key, controls }
    }
    renderControls(previous.controls)
    const prefs = getPrefs()
    if (storedTemperature !== prefs.temperature) {
      storedTemperature = prefs.temperature
      temperature.value = String(storedTemperature)
      text(readout, String(storedTemperature))
    }
    // An unsaved textarea draft belongs to the user, not a trace snapshot.
    if (storedPrompt !== prefs.promptOverride && document.activeElement !== promptArea) {
      storedPrompt = prefs.promptOverride
      promptArea.value = storedPrompt === '' ? DEFAULT_PROMPT : storedPrompt
    }
    text(backup.content, prefs.legacyPrompt)
    display(backup.el, Boolean(prefs.legacyPrompt))
    const promptLabel = prefs.promptOverride ? '已自定义' : '使用默认'
    text(promptState, prefs.legacyPrompt ? promptLabel + ' · 有旧版备份' : promptLabel)
    // Prefer the host's display names. A provider or model ID can itself contain slashes.
    text(modelName, choice?.modelLabel || activeModel || '暂未获取会话模型')
    text(providerName, choice?.providerLabel || activeProvider)
    display(provider, Boolean(activeProvider))
    if (modelInfo.title !== routeId) modelInfo.title = routeId
  }
}

function inputGroup(host: HTMLElement, name: string, label: string, help: string): HTMLElement {
  const section = element('section', name)
  const options = element('div', 'input-options')
  section.append(settingLabel('h3', 'section-title', label, help), options)
  host.appendChild(section)
  return options
}

function createAssistance(host: HTMLElement): () => void {
  const assistance = inputGroup(host, 'assistance', '输入辅助', T('settings.assistance.note'))
  const modifier = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform) ? '⌘' : 'Ctrl'
  const helpers = ([
    ['showHint', '显示按键提示', 'hint'],
    ['promptHistory', '方向键召回历史', 'history'],
    ['globalHistory', '跨会话历史记忆', 'globalHistory'],
  ] as const).map(([key, label, note]) => {
    const help = T(`settings.${note}.note`).replace('Ctrl/Cmd', modifier)
    const { line, button } = switchRow(label, help, 'helper-switch', () => setPref(key, !getPrefs()[key]))
    assistance.appendChild(line)
    return () => updateSwitch(button, getPrefs()[key], '', label)
  })
  return () => { for (const sync of helpers) sync() }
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
  const failure = document.createElement('p')
  failure.className = 'dsh-np-note'
  failure.dataset.predictionError = ''
  host.append(unavailable, head, failure)
  const details = createRunDetails(host)
  const rows: Array<{ el: HTMLElement; time: HTMLElement; body: HTMLElement; count?: HTMLElement }> = []
  let previous: { events: PredictStatus['events']; chinese: boolean } | undefined
  return (status) => {
    display(unavailable, status === null)
    display(head, status !== null)
    details(status)
    display(failure, Boolean(status?.error))
    if (status === null) {
      previous = undefined
      while (rows.length) rows.pop()?.el.remove()
      return
    }
    const chinese = T('trace.locale') !== 'en'
    const checksOnly = !status.startedAt && !status.usage && !status.output && status.events.length > 0
      && status.events.every(event => /^(routeInfo: |gate: |listModels\()/.test(event.text))
    const state = status.error ? T('trace.failed') : status.active ? T('trace.active') : checksOnly ? T('trace.checks') : T('trace.done')
    chip(active, state, status.error ? 'off' : status.active ? 'on' : 'idle')
    text(failure, failureMessage(status))
    const effort = chinese && status.effort ? effortLabel(status.effort) : status.effort
    text(meta, [status.provider, status.model, effort].filter(Boolean).join(' / '))
    if (previous?.chinese === chinese && sameEvents(previous.events, status.events)) return
    previous = { events: status.events, chinese }
    const events = traceRows(status.events, chinese)
    while (rows.length > events.length) rows.pop()?.el.remove()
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
      text(item.time, event.label)
      text(item.body, event.text)
      if (event.count > 1 && !item.count) {
        item.count = element('span', 'trace-count')
        item.el.appendChild(item.count)
      }
      if (item.count) {
        display(item.count, event.count > 1)
        text(item.count, event.count > 1 ? `${event.count} 次` : '')
      }
      if (item.el.title !== event.raw) item.el.title = event.raw
    })
  }
}

/** Switch between the two local conditional distributions. Never show example counts. */
function createLearning(host: HTMLElement): (visible: boolean) => void {
  const head = element('div', 'preference-head')
  const status = element('p', 'note')
  status.setAttribute('role', 'status')
  const warning = element('div', 'confirm')
  const toggle = preferenceSwitch(T('settings.personalize'), 'dsh-np-learning-switch', () => {
    if (!getPrefs().personalize) setPref('personalize', true)
    else display(warning, true)
  })
  const learningTitle = element('span', 'row-name')
  const learningHelp = helpText('跨会话学习', T('settings.personalize.note'))
  learningTitle.appendChild(learningHelp)
  head.append(learningTitle, toggle)
  warning.append(element('span', 'confirm-text', '关闭会清空同一 DSH 宿主下所有窗口共享的学习计数。'),
    action('reset', '取消', () => display(warning, false)),
    action('reset', '关闭并清空', () => setPref('personalize', false)))
  display(warning, false)
  const title = element('div', 'learning-head')
  title.append(head, status, warning)

  const data = element('div', 'learning-data')
  const chooser = element('div', 'segments')
  let byScene = true
  function segment(label: string, help: string, scene: boolean) {
    const button = action('segment', '', () => { byScene = scene; update(true) })
    button.appendChild(helpText(label, help))
    chooser.appendChild(button)
    return button
  }
  const sceneButton = segment('场景与意图', T('learning.scene.note'), true)
  const styleButton = segment('意图与表达', T('learning.style.note'), false)
  const table = element('table', 'counts')
  const headers = element('tr', 'counts-head')
  function column(name: string, label: string, help: string) {
    const cell = element('th', name)
    const caption = helpText(label, help)
    cell.appendChild(caption)
    headers.appendChild(cell)
    return (title: string, note: string) => {
      text(caption, title)
      describeHelp(caption, note)
    }
  }
  const source = column('source', '上一条回复', T('learning.reply.note'))
  const value = column('value-label', '意图分布', T('learning.intents.note'))
  column('samples', '样本数', T('learning.samples.note'))
  const thead = document.createElement('thead')
  thead.appendChild(headers)
  const body = document.createElement('tbody')
  table.append(thead, body)
  function createRow() {
    const tr = document.createElement('tr')
    const name = element('th', 'count-name')
    name.scope = 'row'
    const label = element('td', 'count-label')
    const number = element('td', 'samples')
    tr.append(name, label, number)
    body.appendChild(tr)
    return { tr, name, label, number }
  }
  const rows: ReturnType<typeof createRow>[] = []
  data.append(chooser, table)
  inputGroup(host, 'learning', '偏好学习', T('settings.learning.note')).append(title, data)
  function update(visible: boolean): void {
    const prefs = getPrefs()
    if (!visible || !prefs.personalize) display(warning, false)
    if (!visible) return
    const stats = learningSummary()
    toggle.disabled = prefs.learningStatus === 'loading' || prefs.learningStatus === 'unavailable'
    const label = prefs.learningStatus === 'loading' ? '读取中' : toggle.disabled ? '不可用' : prefs.personalize ? '已开启' : '已关闭'
    updateSwitch(toggle, prefs.personalize, label, T('settings.personalize'))
    display(data, !!stats)
    describeHelp(learningHelp, T('settings.personalize.note')
      + (prefs.promptOverride.trim() ? '\n' + T('settings.customLearning.note') : ''))
    text(status, prefs.learningStatus === 'ready' ? '' : T(`learning.${prefs.learningStatus}`))
    display(status, prefs.learningStatus !== 'ready')
    if (!stats) {
      while (rows.length) rows.pop()?.tr.remove()
      return
    }
    sceneButton.setAttribute('aria-pressed', String(byScene))
    styleButton.setAttribute('aria-pressed', String(!byScene))
    source(byScene ? '上一条回复' : '消息意图', T(byScene ? 'learning.reply.note' : 'learning.intent.note'))
    value(byScene ? '意图分布' : '表达分布', T(byScene ? 'learning.intents.note' : 'learning.shapes.note'))
    const items = byScene
      ? [{ name: '所有场景', ...stats.intent }, ...stats.byReply.filter(s => s.total > 0).map(s => ({ name: REPLIES[s.key], ...s }))]
      : [{ name: '所有意图', ...stats.style }, ...stats.byIntent.filter(s => s.total > 0).map(s => ({ name: INTENTS[s.key], ...s }))]
    while (rows.length > items.length) rows.pop()?.tr.remove()
    items.forEach((item, i) => {
      const { name, label, number } = (rows[i] ??= createRow())
      text(name, item.name)
      const lines = item.entries.filter(entry => entry.count > 0)
        .map(entry => `${LEARNING_LABELS[entry.key]} ${entry.count} 条（${entry.percent}）`)
      text(label, lines.join('\n') || '暂无记录')
      text(number, String(item.total))
    })
  }
  return update
}

/** Keep help and the setting itself independently operable. */
function switchRow(label: string, help: string, name: string, change: () => void) {
  const button = preferenceSwitch(label, 'dsh-np-' + name, change)
  return { line: predictionRow(label, help, button, 'switch-row'), button }
}

function diskSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const unit = bytes < 1024 ** 2 ? 1024 : 1024 ** 2
  return `${Number((bytes / unit).toFixed(2))} ${unit === 1024 ? 'KiB' : 'MiB'}`
}

/** Query the host on entering this tab or refreshing, never for trace frames. */
function createStorage(host: HTMLElement): (visible: boolean) => void {
  let source: ReturnType<typeof getActiveBridge> | undefined
  let revision = 0
  let selected: StorageTarget | undefined
  const section = element('section', 'storage')
  const header = element('div', 'preference-head')
  const total = element('span', 'storage-total')
  const refresh = action('storage-refresh', '', () => void load())
  refresh.append(panelIcon('refresh'), element('span', 'link-label', T('storage.refresh')))
  const diskHelp = T('storage.title.note') + '\n' + T('storage.directory') + ' ~/.dsh/dsh-next-suggestion/'
  header.append(settingLabel('strong', 'learning-title', T('storage.title'), diskHelp), total, refresh)
  const feedback = element('p', 'note')
  feedback.setAttribute('role', 'status')
  const confirm = element('div', 'confirm')
  const question = element('span', 'confirm-text')
  confirm.append(question, action('reset', T('storage.cancel'), () => ask()),
    action('reset', T('storage.confirm'), () => { if (selected) void load(selected) }))
  function ask(target?: StorageTarget): void {
    selected = target
    if (target) text(question, T(`storage.confirm.${target}`))
    display(confirm, !!target)
  }
  function entry(target: StorageTarget) {
    const line = element('div', 'storage-row')
    const label = T(`storage.${target}`)
    const value = element('span', 'storage-value')
    const clear = action('reset', T('storage.clear'), () => ask(target))
    clear.dataset.clear = target
    clear.setAttribute('aria-label', `${T('storage.clear')} ${label}`)
    const help = T(target === 'contexts' ? 'storage.retention' : 'storage.metrics.note')
    line.append(settingLabel('span', 'storage-label', label, help), value, clear)
    return { line, clear, value }
  }
  const contexts = entry('contexts')
  const metrics = entry('metrics')
  section.append(header, contexts.line, metrics.line, feedback, confirm)
  host.appendChild(section)
  function render(usage: StorageUsage | undefined, message = ''): void {
    display(feedback, !!message)
    text(feedback, message)
    text(total, usage ? diskSize(usage.contextBytes + usage.metricBytes) : '')
    text(contexts.value, usage
      ? `${usage.contextCount} / ${usage.maxCount} ${T('storage.count')} · ${diskSize(usage.contextBytes)} / ${diskSize(usage.maxBytes)}`
      : '—')
    text(metrics.value, usage ? `${diskSize(usage.metricBytes)} / ${diskSize(usage.maxMetricBytes)}` : '—')
    contexts.clear.disabled = !usage?.contextCount
    metrics.clear.disabled = !usage?.metricBytes
  }
  async function load(target?: StorageTarget): Promise<void> {
    const bridge = getActiveBridge()
    const request = ++revision
    ask()
    refresh.disabled = true
    render(undefined, T(target ? 'storage.clearing' : 'storage.loading'))
    try {
      if (!bridge || (target && bridge !== source)) throw new Error('Host unavailable')
      const usage = await (target ? bridge.clearStorage(target) : bridge.storageUsage())
      if (request === revision) render(usage)
    } catch {
      if (request === revision) render(undefined, T(target ? 'storage.clearError' : 'storage.loadError'))
    } finally {
      if (request === revision) refresh.disabled = false
    }
  }
  return visible => {
    const next = visible ? getActiveBridge() : undefined
    if (source === next) return
    source = next
    if (visible) void load()
    else revision++
  }
}

function createPrivacy(host: HTMLElement): (visible: boolean) => void {
  const metrics = switchRow(T('metrics.label'), T('metrics.note'), 'metrics-toggle',
    () => setPref('metrics', !getPrefs().metrics))
  const capture = switchRow(T('settings.saveContexts'), T('settings.saveContexts.note'), 'contexts-toggle',
    () => setPref('saveContexts', !getPrefs().saveContexts))
  host.append(metrics.line, capture.line)
  const storage = createStorage(host)
  return visible => {
    storage(visible)
    if (!visible) return
    const prefs = getPrefs()
    updateSwitch(metrics.button, prefs.metrics, '', T(prefs.metrics ? 'metrics.disable' : 'metrics.enable'))
    updateSwitch(capture.button, prefs.saveContexts, '', T('settings.saveContexts'))
    display(capture.line, prefs.metrics)
  }
}

/** Settings pages have their own lifetime and never start a prediction stream. */
export function mountAssistantSettings(host: HTMLElement, renderControls: RenderControls): () => void {
  const tabs = element('nav', 'tabs')
  const header = element('div', 'settings-header')
  const configHost = element('div', 'config-host')
  const title = element('h2', 'settings-title', T('settings.nav'))
  tabs.setAttribute('aria-label', T('settings.nav'))
  header.append(title, configHost)
  host.append(header, tabs)
  const names = { model: '预测设置', input: '输入与偏好', privacy: '数据与隐私' }
  type Page = keyof typeof names
  let selected: Page = 'model'
  function page(key: Page) {
    const button = action('tab', '', () => {
      help.hide()
      if (selected === key) return
      if (selected === 'model') renderControls(null)
      if (selected === 'input') learning?.(false)
      if (selected === 'privacy') updatePrivacy?.(false)
      selected = key
      showPage()
      update()
    })
    button.dataset.tab = key
    button.append(panelIcon(key === 'model' ? 'prediction' : key), element('span', 'tab-name', names[key]))
    tabs.appendChild(button)
    const pane = element('section', 'pane')
    pane.setAttribute('aria-label', names[key])
    host.appendChild(pane)
    return { key, button, pane }
  }
  const pages = [page('model'), page('input'), page('privacy')] as const
  const [model, input, privacy] = pages
  const enabled = switchRow(T('settings.enabled'), T('settings.enabled.note'), 'settings-enable',
    () => setPref('enabled', !getPrefs().enabled))
  model.pane.appendChild(enabled.line)
  const settings = createSettings(model.pane, configHost, renderControls)
  const help = mountSettingsHelp(host)
  help.register(model.pane)
  let assistance: ReturnType<typeof createAssistance> | undefined
  let learning: ReturnType<typeof createLearning> | undefined
  let updatePrivacy: ReturnType<typeof createPrivacy> | undefined
  function showPage(): void {
    for (const { key, button, pane } of pages) {
      display(pane, selected === key)
      button.setAttribute('aria-pressed', String(selected === key))
    }
    if (selected === 'input' && !assistance) {
      assistance = createAssistance(input.pane)
      learning = createLearning(input.pane)
      help.register(input.pane)
    } else if (selected === 'privacy' && !updatePrivacy) {
      updatePrivacy = createPrivacy(privacy.pane)
      help.register(privacy.pane)
    }
  }
  function update(): void {
    if (selected === 'model') {
      updateSwitch(enabled.button, getPrefs().enabled, '', T('settings.enabled'))
      settings(panelStatus(), routeChoices())
    } else if (selected === 'input') {
      assistance?.()
      learning?.(true)
    } else updatePrivacy?.(true)
  }
  showPage()
  const unsubscribe = watchSettings(update)
  return () => {
    help.dispose()
    unsubscribe()
    updatePrivacy?.(false)
    const field = document.activeElement
    if (field instanceof HTMLTextAreaElement && host.contains(field)) field.blur()
    host.replaceChildren()
  }
}

/** Only the current turn's result and its drill-down live next to the composer. */
function createPanel(host: HTMLDivElement, openSettings: () => boolean): () => void {
  const header = element('div', 'panel-head')
  const title = element('h2', 'panel-title')
  title.append(panelIcon('prediction'), element('span', 'title-label', T('settings.title')))
  const prediction = preferenceSwitch(T('settings.enabled'), 'dsh-np-enable', () => setPref('enabled', !getPrefs().enabled))
  header.append(title, prediction)
  const home = element('section', 'quick')
  const run = createRunView(home)
  const log = element('section', 'log')
  let trace: ReturnType<typeof createTrace> | undefined
  const footer = element('div', 'panel-foot')
  const inspect = action('inspect', '', () => setTab('trace'))
  inspect.append(panelIcon('trace'), element('span', 'link-label', '查看调用轨迹'))
  const back = action('back', '', () => setTab('prediction'))
  back.append(panelIcon('back'), element('span', 'link-label', '返回预测结果'))
  const help = element('p', 'note', '请在 DSH 的「设置 → 输入助手」中调整配置。')
  help.setAttribute('role', 'status')
  display(help, false)
  const settings = action('open-settings', '', () => display(help, !openSettings()))
  settings.append(panelIcon('settings'), element('span', 'link-label', '设置'))
  footer.append(inspect, back, settings)
  host.append(header, home, log, footer, help)
  return () => {
    const enabled = getPrefs().enabled
    updateSwitch(prediction, enabled, '', T(enabled ? 'prediction.disable' : 'prediction.enable'))
    const inspecting = currentTab() === 'trace'
    display(home, !inspecting)
    display(log, inspecting)
    display(inspect, !inspecting)
    display(back, inspecting)
    if (inspecting) {
      trace ??= createTrace(log)
      trace(panelStatus())
    } else run(panelStatus())
  }
}

const views = new WeakMap<HTMLDivElement, () => void>()

export function paintPanel(host: HTMLDivElement, openSettings: () => boolean): void {
  let update = views.get(host)
  if (!update) {
    update = createPanel(host, openSettings)
    views.set(host, update)
  }
  update()
}
