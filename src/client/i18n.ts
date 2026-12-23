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
  'trace.title': '预测调用轨迹',
  'trace.unavailable': '轨迹不可用（重启 DSH 后生效）',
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
  'metrics.note': '仅保存在本机，包含对话片段、候选建议与采纳或忽略记录。',
  'settings.nav': '下一句预测',
  'settings.title': '下一句预测',
  'settings.enabled': '启用预测',
  'settings.enabled.note': '会话回合结束后，用当前模型预测你的下一句，浅色显示在输入框；→ 接受（Tab 也行），Esc 忽略，Ctrl+Shift+Space 立即预测。每次预测会消耗少量模型额度。',
  'settings.hint': '显示「按 → 键接受」提示',
  'settings.hint.note': '首次接受预测后自动隐藏。',
  'settings.history': '方向键历史召回',
  'settings.history.note': '输入框内按 ↑ 召回上一条发送过的消息，继续按 ↑ 往前翻；按 ↓ 翻回底部时恢复你翻历史之前正在输入的那一行。输入前缀后按 ↑ 只匹配以它开头的历史。',
  'settings.globalHistory': '跨会话历史记忆',
  'settings.globalHistory.note': '开启后 ↑/↓ 历史在会话之间保持，存在浏览器本地（上限 200 条）。',
  'settings.rightClickPaste': '右键直接粘贴',
  'settings.rightClickPaste.note': '在输入框上右键即粘贴剪贴板内容，不弹菜单。',
  'settings.copyMode': '选中文字的复制方式',
  'settings.copyMode.note': '「工具栏」在选区上方显示复制/引用按钮，点击才写入剪贴板；「自动」选中即复制（终端风格）。',
  'settings.copyMode.toolbar': '工具栏',
  'settings.copyMode.auto': '自动',
  'toolbar.copy': '复制',
  'toolbar.quote': '引用',
  'pill.copied': '已复制',
  'pill.quoted': '已引用',
  'settings.note': '设置存于浏览器本地，修改立即生效。',
} as const

/** English dictionary (keys mirror the Chinese one). */
export const en: Record<keyof typeof zh, string> = {
  'suggest.pending': 'Predicting the next message…',
  'suggest.accept': 'Press → to accept',
  'suggest.trace': 'Details',
  'trace.title': 'Prediction trace',
  'trace.unavailable': 'Trace unavailable (restart DSH)',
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
  'metrics.note': 'Stored only on this device: conversation excerpts, suggestions, and acceptance or dismissal records.',
  'settings.nav': 'Next message',
  'settings.title': 'Next message prediction',
  'settings.enabled': 'Enable prediction',
  'settings.enabled.note': 'After a turn ends, predict your next message with the current model and ghost it in the composer. → accepts (Tab works too), Esc dismisses, Ctrl+Shift+Space predicts now. Each prediction costs a small model call.',
  'settings.hint': 'Show the "Press → to accept" hint',
  'settings.hint.note': 'Hidden automatically after the first acceptance.',
  'settings.history': 'Arrow-key history recall',
  'settings.history.note': 'In the composer, ↑ recalls the previous prompt and keeps walking back; ↓ at the bottom restores the line you were typing before browsing. With a prefix typed, ↑ matches only entries starting with it.',
  'settings.globalHistory': 'Cross-session history memory',
  'settings.globalHistory.note': 'Keep the ↑/↓ history across sessions, stored in this browser (200 entries max).',
  'settings.rightClickPaste': 'Right-click to paste',
  'settings.rightClickPaste.note': 'Right-clicking the composer pastes the clipboard directly instead of opening a menu.',
  'settings.copyMode': 'Copy on selection',
  'settings.copyMode.note': '"Toolbar" shows copy/quote buttons above the selection and writes the clipboard only on click; "Auto" copies as soon as the selection settles (terminal-style).',
  'settings.copyMode.toolbar': 'Toolbar',
  'settings.copyMode.auto': 'Auto',
  'toolbar.copy': 'Copy',
  'toolbar.quote': 'Quote',
  'pill.copied': 'Copied',
  'pill.quoted': 'Quoted',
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
