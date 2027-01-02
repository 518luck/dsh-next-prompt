/**
 * Translations for dsh-next-suggestion, following the DSH app locale.
 *
 * @module dsh-next-suggestion/client/i18n
 */

/** Locale namespace this plugin registers under. */
export const NS = 'dsh-next-suggestion'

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
  'metrics.note': '在本机统计建议展示和采纳次数、发送时保留的字数、耗时和模型用量。关闭后也会停止保存完整预测记录，已有数据会保留。',
  'settings.assistance.note': '设置输入框里的按键提示，以及用方向键能查找哪些历史消息。',
  'settings.learning.note': '查看你常用的表达方式和消息意图。可以单独开启学习，无需开启跨会话历史记忆。',
  'settings.personalize': '跨会话学习表达和意图偏好',
  'settings.personalize.note': '模型根据你发过的消息统计常见意图和表达方式，供默认提示词参考。同一 DSH 宿主的窗口共享计数。学习功能不保存原文，关闭会清空计数。',
  'settings.customLearning.note': '自定义提示词不会附加偏好统计。只有模型返回 previous 标签时才会计数。',
  'learning.scene.note': '按助手的回复类型分组，查看你接下来通常想做什么。',
  'learning.style.note': '按你的消息意图分组，查看你通常会怎样表达。',
  'learning.reply.note': '你发送这条消息之前，助手做了什么，例如列出方案或完成修改。',
  'learning.intent.note': '你发送消息想达到的目的，例如排查问题或验证结果。',
  'learning.intents.note': '在这类回复之后，你的各种消息意图各出现了多少次、占多少比例。',
  'learning.shapes.note': '表达同一意图时，你用提问、指令、选择或反馈结果的次数和占比。',
  'learning.samples.note': '这一行实际统计的消息条数。模型可能只识别出意图或表达方式，所以两张表的总数可能不同。',
  'learning.loading': '正在读取 DSH 的偏好学习设置…',
  'learning.unavailable': '暂时无法连接 DSH 偏好存储，学习已暂停。普通预测仍可使用。',
  'learning.failed': 'DSH 未能保存本次更改。请检查存储状态后重试。',
  'settings.saveContexts': '保存完整预测上下文和建议',
  'settings.saveContexts.note': '在本机以明文保存预测时实际发给模型的完整内容和建议，可能含敏感信息。空建议也会记录，缓存命中不重复保存。关闭只影响新请求。',
  'storage.title': '本机磁盘占用',
  'storage.title.note': '预测记录和采纳统计占用的磁盘空间总和。清空任一项都会保留原会话和学习计数。',
  'storage.metrics.note': '包括当前和上一次的统计日志。旧版日志可能含对话片段。清空这项会删除这两份日志，保留独立的预测记录。',
  'storage.directory': '默认目录',
  'storage.contexts': '预测记录',
  'storage.count': '条',
  'storage.metrics': '采纳统计（含旧日志）',
  'storage.retention': '每条记录包含一次预测的输入和建议。超过条数或容量上限时，自动删除最旧的记录。单条过大则跳过。',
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
  'settings.enabled.note': '助手回复结束后，自动预测你接下来可能说的话。输入框为空时会显示浅色建议，采纳后仍可编辑。',
  'settings.model.note': '选择用哪个模型阅读对话并预测下一句。可以跟随当前会话，也可以单独指定，不影响聊天使用的模型。',
  'settings.generation.note': '调整预测时的思考强度和措辞变化。修改后从下一次预测开始生效。',
  'settings.effort.note': '强度越高，模型通常会花更多时间思考。自动模式优先使用模型支持的低档位。',
  'settings.temperature.note': '调低后建议更稳定，调高后措辞更多样。',
  'settings.prompt.note': '设定模型如何预测下一句，自动预测和手动刷新共用。离开编辑框后保存。请保留 YAML 格式，previous 标注刚发送的消息，next.text 存放建议。',
  'settings.backup.note': '旧版模板已停用。可将需要的指令复制到上方编辑框，保留新版 YAML 输出格式。',
  'settings.hint': '显示「按 → 键接受」提示',
  'settings.hint.note': '在建议旁显示按键提示，采纳一次后自动隐藏。关闭提示后快捷键仍可用。\n→ 或 Tab 采纳，Esc 忽略。\nCtrl/Cmd+Shift+Space 重新预测并保留草稿。',
  'settings.history': '方向键历史召回',
  'settings.history.note': '光标在末尾时，按 ↑ 查找发过的消息，按 ↓ 翻到底恢复草稿。先输入几个字，就只查找以这些字开头的消息。',
  'settings.globalHistory': '跨会话历史记忆',
  'settings.globalHistory.note': '用 ↑ 和 ↓ 也能翻到其他会话里发过的消息。浏览器在本机最多保存 200 条消息原文，关闭后不会删除已有历史。',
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
  'metrics.note': 'Track displays, insertions, retention, latency and usage locally. Turning this off also stops saving prediction records and keeps existing data.',
  'settings.assistance.note': 'Choose when to show key hints and which past messages the arrow keys can recall.',
  'settings.learning.note': 'See your common phrasing and intents. Learning works independently of cross-session history.',
  'settings.personalize': 'Learn phrasing and intent preferences across conversations',
  'settings.personalize.note': 'The model labels your latest message to guide later predictions. Learning stores only counts, shared across windows on this DSH host. Turning it off clears them.',
  'settings.customLearning.note': 'Custom prompts omit preference statistics. Only responses with previous labels are counted.',
  'learning.scene.note': 'See what you usually want to do after each kind of assistant reply.',
  'learning.style.note': 'See how you tend to phrase messages with a given intent.',
  'learning.reply.note': 'What the assistant did before your message, such as listing options or making a change.',
  'learning.intent.note': 'What you wanted to achieve, such as diagnosing a problem or verifying a result.',
  'learning.intents.note': 'Counts and percentages for each intent after this kind of assistant reply.',
  'learning.shapes.note': 'How often you ask a question, give an instruction, choose an option or report a result for this intent.',
  'learning.samples.note': 'Messages counted in this row. Totals may differ if the model recognized only intent or phrasing.',
  'learning.loading': 'Loading learning settings from DSH…',
  'learning.unavailable': 'DSH preference storage is unavailable. Learning is paused. Predictions still work.',
  'learning.failed': 'DSH could not save the change. Check storage and try again.',
  'settings.saveContexts': 'Save full prediction context and suggestions',
  'settings.saveContexts.note': 'Save the exact model input and suggestion locally in plain text, including empty suggestions. Cache hits are skipped. Records may contain sensitive information. Turning this off affects new requests only.',
  'storage.title': 'Local disk usage',
  'storage.title.note': 'Total disk space used by predictions and usage metrics. Clearing either keeps conversations and learned preferences.',
  'storage.metrics.note': 'Includes the current and previous logs. Older versions may have logged conversation excerpts. Clearing deletes both logs and keeps prediction records.',
  'storage.directory': 'Default folder',
  'storage.contexts': 'Prediction records',
  'storage.count': 'records',
  'storage.metrics': 'Usage metrics (including old logs)',
  'storage.retention': 'Each record includes prediction input and the suggestion. The oldest records are removed at either limit. A record larger than the storage limit is skipped.',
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
  'settings.enabled.note': 'Suggest your next message after each reply. Suggestions appear in the empty composer and remain editable after acceptance.',
  'settings.model.note': 'Choose the model that receives conversation context and suggests your next message. Follow the chat model or pick a separate one without changing the chat.',
  'settings.generation.note': 'Adjust reasoning and wording variety starting with the next prediction.',
  'settings.effort.note': 'Higher effort usually takes longer. Auto prefers a low effort level supported by the model.',
  'settings.temperature.note': 'Lower values produce more consistent suggestions. Higher values vary the wording.',
  'settings.prompt.note': 'Instructions for both automatic and manual predictions. Changes are saved on blur. Keep the YAML format with previous for your last message and next.text for the suggestion.',
  'settings.backup.note': 'The old template is inactive. Copy useful instructions into the editor above and keep the new YAML format.',
  'settings.hint': 'Show the "Press → to accept" hint',
  'settings.hint.note': 'Show a hint until the next acceptance. → or Tab accepts, Esc dismisses, and Ctrl/Cmd+Shift+Space refreshes without replacing your draft. Shortcuts also work with hints off.',
  'settings.history': 'Arrow-key history recall',
  'settings.history.note': 'With the cursor at the end, ↑ recalls earlier messages and ↓ at the bottom restores your draft. Type a prefix first to recall matching messages.',
  'settings.globalHistory': 'Cross-session history memory',
  'settings.globalHistory.note': 'Use ↑ and ↓ to recall messages across sessions. This browser stores up to 200 messages locally. Turning this off keeps existing history.',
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
