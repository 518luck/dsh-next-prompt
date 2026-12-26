/**
 * Translations for dsh-next-prompt, following the DSH app locale.
 *
 * @module dsh-next-prompt/client/i18n
 */

/** Locale namespace this plugin registers under. */
export const NS = 'dsh-next-prompt'

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'suggest.pending': '正在预测下一条…',
  'suggest.accept': '按 → 键接受',
  'suggest.trace': '详情',
  'trace.title': '输入助手',
  'trace.unavailable': '当前会话暂无预测记录。',
  'trace.locale': 'zh',
  'trace.checks': '预测触发检查',
  'trace.active': '进行中',
  'trace.done': '已结束',
  'trace.failed': '预测失败',
  'prediction.on': '预测已开启',
  'prediction.off': '预测已关闭',
  'prediction.enable': '点击开启预测',
  'prediction.disable': '点击关闭预测',
  'metrics.label': '记录采纳数据',
  'metrics.on': '已开启',
  'metrics.off': '已关闭',
  'metrics.enable': '点击开启采纳记录',
  'metrics.disable': '点击关闭采纳记录',
  'metrics.note': '本机统计展示、采纳、保留字数、耗时和模型用量。关闭后也停止保存预测记录。',
  'settings.personalize': '跨会话学习表达和意图偏好',
  'settings.personalize.note': '模型在预测下一句时标注你刚发送的消息，内置预测会参考各类次数和占比。同一 DSH 宿主的窗口共享计数，关闭会清空计数。',
  'learning.loading': '正在读取 DSH 的偏好学习设置…',
  'learning.unavailable': '暂时无法连接 DSH 偏好存储，学习已暂停。普通预测仍可使用。',
  'learning.failed': 'DSH 未能保存本次更改。请检查存储状态后重试。',
  'settings.saveContexts': '保存完整预测上下文和建议',
  'settings.saveContexts.note': '在本机保存每次预测的完整模型输入和建议，可能含敏感信息。空建议也会记录，缓存命中不重复保存。关闭后仅影响新请求。',
  'storage.title': '本机磁盘占用',
  'storage.directory': '默认目录',
  'storage.contexts': '预测记录',
  'storage.count': '条',
  'storage.metrics': '采纳统计（含旧日志）',
  'storage.retention': '预测记录超过条数或容量上限时，自动删除最旧的记录。单条超过容量上限时，整条跳过。',
  'storage.refresh': '刷新',
  'storage.clear': '清空',
  'storage.cancel': '取消',
  'storage.confirm': '确认清空',
  'storage.confirm.contexts': '清空本机所有预测记录？此操作无法撤销，原会话和学习偏好会保留。',
  'storage.confirm.metrics': '清空本机采纳统计和旧日志？此操作无法撤销，预测记录、原会话和学习偏好会保留。',
  'storage.loading': '正在读取磁盘占用…',
  'storage.clearing': '正在清空…',
  'storage.loadError': '无法读取磁盘占用，请刷新重试。',
  'storage.clearError': '清空失败，请刷新后重试。',
  'settings.nav': '输入助手',
  'settings.title': '下一句预测',
  'settings.enabled': '启用预测',
  'settings.enabled.note': '每轮回复结束后自动预测一次。按 → 或 Tab 采纳，Esc 忽略，Ctrl/Cmd+Shift+Space 重新预测并替换本轮结果。长会话可能额外调用模型生成摘要。',
  'settings.hint': '显示「按 → 键接受」提示',
  'settings.hint.note': '首次接受预测后自动隐藏。',
  'settings.history': '方向键历史召回',
  'settings.history.note': '输入框内按 ↑ 召回上一条发送过的消息，继续按 ↑ 往前翻；按 ↓ 翻回底部时恢复你翻历史之前正在输入的那一行。输入前缀后按 ↑ 只匹配以它开头的历史。',
  'settings.globalHistory': '跨会话历史记忆',
  'settings.globalHistory.note': '开启后 ↑/↓ 历史在会话之间保持，存在浏览器本地（上限 200 条）。',
  'settings.note': '设置存于浏览器本地，修改立即生效。',
} as const

/** English dictionary (keys mirror the Chinese one). */
export const en: Record<keyof typeof zh, string> = {
  'suggest.pending': 'Predicting the next message…',
  'suggest.accept': 'Press → to accept',
  'suggest.trace': 'Details',
  'trace.title': 'Input Assistant',
  'trace.unavailable': 'No prediction recorded for this conversation.',
  'trace.locale': 'en',
  'trace.checks': 'Prediction checks',
  'trace.active': 'running',
  'trace.done': 'finished',
  'trace.failed': 'failed',
  'prediction.on': 'Prediction on',
  'prediction.off': 'Prediction off',
  'prediction.enable': 'Enable prediction',
  'prediction.disable': 'Disable prediction',
  'metrics.label': 'Record suggestion decisions',
  'metrics.on': 'On',
  'metrics.off': 'Off',
  'metrics.enable': 'Enable local recording',
  'metrics.disable': 'Disable local recording',
  'metrics.note': 'Track displays, insertions, retention, latency and usage locally. Turning this off also stops saving prediction records.',
  'settings.personalize': 'Learn phrasing and intent preferences across conversations',
  'settings.personalize.note': 'The model labels your latest message while predicting the next one. Built-in predictions use counts and percentages. Windows on this DSH host share the counts. Turning learning off clears them.',
  'learning.loading': 'Loading learning settings from DSH…',
  'learning.unavailable': 'DSH preference storage is unavailable. Learning is paused. Predictions still work.',
  'learning.failed': 'DSH could not save the change. Check storage and try again.',
  'settings.saveContexts': 'Save full prediction context and suggestions',
  'settings.saveContexts.note': 'Save the exact input and suggestion locally after each prediction, including empty suggestions. Cache hits are skipped. Records may contain sensitive information. Turning this off affects new requests only.',
  'storage.title': 'Local disk usage',
  'storage.directory': 'Default folder',
  'storage.contexts': 'Prediction records',
  'storage.count': 'records',
  'storage.metrics': 'Usage metrics (including old logs)',
  'storage.retention': 'The oldest predictions are removed if either limit would be exceeded. A single record larger than the storage limit is skipped in full.',
  'storage.refresh': 'Refresh',
  'storage.clear': 'Clear',
  'storage.cancel': 'Cancel',
  'storage.confirm': 'Confirm deletion',
  'storage.confirm.contexts': 'Delete all local prediction records? This is permanent. Conversations and learned preferences will remain.',
  'storage.confirm.metrics': 'Delete all local usage metrics and old logs? This is permanent. Prediction records, conversations and learned preferences will remain.',
  'storage.loading': 'Reading disk usage…',
  'storage.clearing': 'Clearing…',
  'storage.loadError': 'Unable to read disk usage. Refresh to try again.',
  'storage.clearError': 'Unable to clear data. Refresh and try again.',
  'settings.nav': 'Input Assistant',
  'settings.title': 'Next message prediction',
  'settings.enabled': 'Enable prediction',
  'settings.enabled.note': 'Predict once after each reply. → or Tab accepts, Esc dismisses, Ctrl/Cmd+Shift+Space refreshes the prediction for this turn. Long conversations may need extra summary calls.',
  'settings.hint': 'Show the "Press → to accept" hint',
  'settings.hint.note': 'Hidden automatically after the first acceptance.',
  'settings.history': 'Arrow-key history recall',
  'settings.history.note': 'In the composer, ↑ recalls the previous prompt and keeps walking back; ↓ at the bottom restores the line you were typing before browsing. With a prefix typed, ↑ matches only entries starting with it.',
  'settings.globalHistory': 'Cross-session history memory',
  'settings.globalHistory.note': 'Keep the ↑/↓ history across sessions, stored in this browser (200 entries max).',
  'settings.note': 'Settings are browser-local and take effect immediately.',
}

/** The dictionary key union (also the locale namespace's value shape). */
export type TranslationKeys = keyof typeof zh

/** Translate function shape. */
export type Translate = (key: TranslationKeys) => string

/** The active translator (installed by apply). */
let translator: Translate | null = null

/**
 * Install the translator used by the vanilla-DOM overlays.
 * @param translate - the locale-bound translate function.
 */
export function setTranslator(translate: Translate): void {
  translator = translate
}

/**
 * Translate one key, falling back to the key itself before apply ran.
 * @param key - the dictionary key.
 * @returns the localized string.
 */
export function T(key: keyof typeof zh): string {
  return translator === null ? key : translator(key)
}
