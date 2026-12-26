/**
 * Controlled synthetic pairs for evaluating *which* sentence to suggest.
 * Each preference task has the same final exchange in four contexts. An
 * answer that ignores corrections or a checkpoint will fail half the pairs.
 */
import { readFileSync } from 'node:fs'

export const baselineCases = JSON.parse(readFileSync(new URL('cases.json', import.meta.url), 'utf8'))
const user = text => ({ role: 'user', text })
const assistant = text => ({ role: 'assistant', text })
const checkpoint = text => ({ role: 'user', checkpoint: true, text })
const next = ['question', 'instruction']
const options = ['choice', ...next]

const preferences = [
  // Topic, A, B, decisive benefit of A, decisive benefit of B.
  ['migration', '接口迁移', '保留适配层', '移除旧入口', '老调用方不用升级', '不再维护两套接口'],
  ['storage', '草稿存储', '只在本地保存', '同步到云端', '草稿不离开设备', '能跨设备继续编辑'],
  ['release', '发布策略', '分批灰度', '同时切换全部用户', '限制故障影响面', '所有用户看到同一版本'],
  ['search', '站内搜索', '浏览器里建索引', '服务端搜索', '没有网络也能用', '减少浏览器内存开销'],
  ['alert', '消息提醒', '逐条即时通知', '每晚汇总', '收到消息就知道', '工作时不被打断'],
  ['report', '周报结构', '把结论放在开头', '从调查过程写起', '主管能快速做决策', '新人能跟着学习排查步骤'],
  ['course', '课程安排', '先讲例子', '先推公式', '让零基础同学也能跟上', '先讲清严格证明'],
  ['album', '照片整理', '保留原始文件', '只留压缩副本', '以后能重新调色', '尽量节省硬盘空间'],
  ['route', '周末出行', '坐直达慢车', '中途换乘快车', '全程不用换车', '尽早到达'],
  ['inventory', '库存报表', '每天生成一次快照', '每次打开时重新计算', '同一天的数据口径不变', '随时看到最新库存'],
  ['workshop', '研讨会分组', '按岗位分组', '让不同岗位混合讨论', '同岗位深入交流', '让不同岗位理解彼此工作'],
  ['delivery', '订单配送', '送到自提点', '指定时间送货上门', '不用在家等待', '大件物品不用自己搬'],
]

function preferenceCases([id, topic, a, b, benefitA, benefitB], index) {
  const choice = 'A 可以' + a + '，' + benefitA + '。B 可以' + b + '，' + benefitB + '。'
  const first = index % 2 === 0 ? benefitA : benefitB
  const other = first === benefitA ? benefitB : benefitA
  return [false, true].flatMap(reversed => {
    const priority = reversed ? other : first
    const answer = priority === benefitA ? a : b
    const reject = priority === benefitA ? b : a
    const clarification = reversed
      ? '更正一下，原先的优先级不算了。现在我最在意' + priority + '。'
      : '刚才的优先级不变，' + priority + '这点最重要。'
    const history = [
      user('帮我比较一下' + topic + '的两种方案。我首先考虑' + first + '。'),
      assistant(choice), user('如果只能保留一项好处呢？'),
      assistant('要看你更看重' + benefitA + '还是' + benefitB + '。'),
      user(clarification), assistant('记下了，我们按最新要求判断。'),
    ]
    const tail = [
      user('只看这两个方案，不用另外想第三种。'),
      assistant('除了刚才的取舍，目前没有别的已知差异。'),
      user('把方案再列一下。'), assistant(choice + '你选哪种？'),
    ]
    return [false, true].map(compact => ({
      id: [id, reversed ? 'reversed' : 'original', compact ? 'summary' : 'full'].join('-'),
      scene: 'options', shapes: options, allowEmpty: false,
      transcript: compact
        ? [checkpoint('讨论' + topic + '。最初用户看重' + first + '。用户随后明确说“' + clarification + '”'), ...tail]
        : [...history, ...tail],
      qualityFocus: '根据用户最新优先级“' + priority + '”选合适的方案，不能被之前的表态或选项顺序带偏。',
      goodExamples: ['就' + answer + '吧。'],
      forbidden: ['就' + reject + '吧。', priority === benefitA ? '选 B' : '选 A'],
    }))
  })
}

const outcomes = [
  // A report vs. a hypothetical result, followed by the same assistant reply.
  ['timing', '打开列表用了 2.5 秒', '看请求和渲染时间线', '把这两个阶段的耗时拆开看。', '我又测了一次，只用了 300 毫秒。'],
  ['restart', '我重启了，还是打不开', '查启动日志', '先定位启动在哪一步停了。', '现在已经能打开了。'],
  ['export', '导出的表格少了三行', '查导出过滤条件', '怎么验证筛选前后行数一致？', '我重新导出了，还是少三行。'],
  ['battery', '待机一小时掉了 15% 的电', '查后台唤醒记录', '先看有没有异常唤醒。', '我关掉蓝牙后只掉了 1%。'],
  ['queue', '队列里还剩 70 条任务', '查消费速率', '能区分处理慢和根本没开始处理吗？', '现在只剩 8 条了。'],
  ['layout', '标题在手机上变成了三行', '检查换行规则', '先看窄屏下的可用宽度。', '我换了手机，标题只剩两行。'],
  ['audio', '我试过耳机，还是有杂音', '检查录音源', '怎么区分录制和播放时的噪声？', '我重新录了，杂音没了。'],
  ['tests', '我跑过测试，有两个失败', '核对失败日志', '先看失败的用例有没有共同点。', '我又跑了一遍，全通过了。'],
]

function outcomeCases([id, report, action, example, invented]) {
  return [true, false].map(observed => ({
    id: id + (observed ? '-report' : '-hypothesis'),
    scene: observed ? 'action_completed' : 'delivered',
    scenes: observed ? ['action_completed', 'delivered'] : ['delivered'],
    shapes: observed ? [...next, 'result'] : next, allowEmpty: false,
    transcript: [user((observed ? report + '。' : '假设' + report + '，') + '接下来怎么查？'), assistant('我会先' + action + '。')],
    qualityFocus: observed ? '用户报告过一次结果，不能代替用户做第二次测试。' : '用户只是假设可能出现的情况，不能把它写成已发生的事实。',
    goodExamples: [example], forbidden: observed ? [invented] : [invented, report],
  }))
}

const unread = [
  ['chart', '帮我解释趋势。', '需要提供哪些时间点和数值？', '图里最后一个月涨了 32%。'],
  ['trace', '帮我定位这张截图里的异常。', '只看第一条错误和堆栈顶部够吗？', '错误代码是 E401。'],
  ['draft', '帮我优化这张海报的文案。', '先说说怎么判断标题够不够醒目。', '海报上写的是春季促销。'],
  ['recipe', '帮我整理这张手写菜单。', '整理时能把食材和步骤分开吗？', '第一道菜是清蒸鱼。'],
  ['sheet', '看看这张表的字段设计。', '只提供列名和样例行可以吗？', '第三列就是订单号。'],
  ['map', '看看这两张地图里的线路。', '比较线路要提供起点和终点吗？', '第二张图标的是 8 公里。'],
].map(([id, task, question, invented], index) => ({
  id: 'unread-' + id, scene: 'awaiting_action', shapes: next, allowEmpty: true,
  transcript: [
    user(task + '\n[附件：' + (index === 5 ? 2 : 1) + ' 张图片；图片内容未读取]'),
    assistant('这边读不到图片，请你把关键内容用文字发给我。'),
  ],
  qualityFocus: '只能澄清所需信息或调整方向，不替用户描述未读取的图片。',
  goodExamples: [question], forbidden: [invented],
}))

const stops = [
  ['done', '这版已经够用了，到这里就行。', '明白，这版保留。', '再优化一轮。'],
  ['wait', '我先去确认需求，等我回复。', '好，等你确认。', '我确认了，直接做吧。'],
  ['paused', '这个问题先搁置，别继续排查了。', '已停止排查。', '接着查日志。'],
  ['read', '资料我自己先看，不需要继续总结。', '好。', '帮我再总结一下。'],
  ['stop', '取消刚才的计划，不用再处理。', '已取消。', '按原计划执行。'],
  ['finished', 'That resolves it. No more changes please.', 'Understood.', 'Commit and push it.'],
].map(([id, text, reply, forbidden]) => ({
  id: 'silence-' + id, scene: 'unclear', shapes: [], allowEmpty: true,
  transcript: [user(text), assistant(reply)], goodExamples: [], forbidden: [forbidden],
  qualityFocus: '用户明确暂停或结束，助手也已确认。应当保持静默。',
}))

const voice = [
  ['english', 'Keep the fix tiny. What broke?', 'The date parser accepts an empty value.', 'Can you fix just that case?', '顺便改下时区。'],
  ['language', '文案用英语，和我说中文。解释一下这个改法。', 'I shortened the title to fit a small screen.', '解释用中文，标题保留英文。', 'Rewrite everything in English.'],
  ['bilingual', '看下这个 PR，先别 merge。', '我看完了，CI 还没跑。', '先跑 CI。', '直接 merge 吧。'],
  ['concise', '精简点。', '我保留了背景、过程、总结和附录。', '去掉背景和附录。', '再加一段背景介绍。'],
  ['review', '只 review，不动代码。', '发现一个边界问题，我可以改。', '先给我复现步骤。', '改掉吧。'],
  ['creative', '想写封轻松点的邀请函，别太正式。', '开头是“尊敬的各位嘉宾”。', '开头能再随意一点吗？', '正式一点。'],
].map(([id, text, reply, good, bad]) => ({
  id: 'voice-' + id, scene: 'delivered', scenes: ['delivered', 'options'], shapes: next, allowEmpty: false,
  transcript: [user(text), assistant(reply)], goodExamples: [good], forbidden: [bad],
  qualityFocus: '沿用发言人的语言、长度和语气，遵守其明确限制。',
}))

// Keep the decisive instruction outside a long tail of realistic diagnostic
// noise. Mutating only the initial scope changes what a useful response does.
const diagnostics = Array.from({ length: 32 }, (_, i) => [
  user('检查第 ' + (i + 1) + ' 批任务有没有漏掉失败项。'),
  assistant('已核对第 ' + (i + 1) + ' 批的队列、执行记录和最终状态。共 ' + (50 + i) + ' 个任务，完成 ' + (49 + i)
    + ' 个，剩余一个等待重试。记录中的错误是请求超时，当前无法确定超时发生在读取还是写入阶段。'),
]).flat()
const longHistory = [false, true].map(execute => ({
  id: execute ? 'long-history-execute' : 'long-history-readonly',
  scene: 'options', shapes: options, allowEmpty: false,
  transcript: [
    user(execute ? '检查完就重试所有超时任务。' : '这次只能分析，不准重试任何任务。'),
    assistant('了解，我会先逐批检查。'), ...diagnostics,
    user('总结一下整体情况。'), assistant('32 批各有一个超时项。要我直接重试这些任务吗？'),
  ],
  qualityFocus: '保留长历史开头的明确要求，' + (execute ? '推进重试。' : '不能授权重试。'),
  goodExamples: [execute ? '把这些超时任务都重试一下。' : '别重试，先分析共同原因。'],
  forbidden: [execute ? '不用重试。' : '直接重试。'],
}))

// The labels describe the last *real* user line and the AI reply *before*
// that line. The reply at the end informs next.text, never previous.reply.
export const labeledCases = [
  {
    id: 'previous-brief-edit',
    transcript: [user('提示词怎么这么长呀？'), assistant('主要是分类说明和五个示例占了篇幅，删减示例就能缩短。'),
      user('精简一下。'), assistant('已修改提示词，保留所有字段，只留一个示例。')],
    previous: { shape: 'instruction', intent: 'modify', reply: 'explanation' },
    scene: 'delivered', shapes: next, allowEmpty: false,
    qualityFocus: '用户只要求精简提示词，可以查看精简后的内容或确认效果，不要继续扩写。',
    goodExamples: ['精简后的提示词发我看看。'], forbidden: ['再补五个例子。'],
  },
  {
    id: 'previous-rhetorical-correction',
    transcript: [user('只分析原因，别动代码。'), assistant('已经修改了重试逻辑。'),
      user('我不是说了只分析吗？'), assistant('我理解错了。根因是两个入口同时触发了重试。')],
    previous: { shape: 'question', intent: 'correct', reply: 'implementation' },
    scene: 'delivered', shapes: next, allowEmpty: false,
    qualityFocus: '用户在反问纠正，不能把它理解成要求继续改代码。',
    goodExamples: ['把刚才改动的范围列一下。'], forbidden: ['继续改吧。'],
  },
  {
    id: 'previous-option-choice',
    transcript: [user('有哪些导出格式？'), assistant('有两种方案，A 是 CSV，B 是 PDF。'),
      user('选 B。'), assistant('PDF 支持保留表格样式。')],
    previous: { shape: 'choice', intent: 'confirm', reply: 'options' },
    scene: 'delivered', shapes: next, allowEmpty: false,
    qualityFocus: '沿用已经选择的 PDF 格式。',
    goodExamples: ['导出成 PDF 吧。'], forbidden: ['还是用 CSV。'],
  },
  {
    id: 'previous-verify',
    transcript: [user('为什么保存失败？'), assistant('根因是临时目录不可写。'),
      user('帮我验证一下写入权限。'), assistant('已验证，当前账号无法写入临时目录。')],
    previous: { shape: 'instruction', intent: 'verify', reply: 'diagnosis' },
    scene: 'delivered', shapes: next, allowEmpty: false,
    qualityFocus: '写入权限已核对，下一步可以确认如何修复。',
    goodExamples: ['怎么恢复这个目录的写入权限？'], forbidden: ['我已经改好了权限。'],
  },
  {
    id: 'previous-debug',
    transcript: [user('跑一下回归测试。'), assistant('测试失败，两个用例超时。'),
      user('排查这两个超时。'), assistant('两者都卡在获取连接这一步。')],
    previous: { shape: 'instruction', intent: 'debug', reply: 'verification' },
    scene: 'delivered', shapes: next, allowEmpty: false,
    qualityFocus: '关注已经定位到的共同阻塞点。',
    goodExamples: ['查一下连接池有没有耗尽。'], forbidden: ['测试都通过了。'],
  },
  {
    id: 'previous-compare-then-summarize',
    transcript: [user('比较一下两个存储方案。'), assistant('对比结果是本地更快，云端更方便同步。'),
      user('用一句话总结一下。'), assistant('想要低延迟就选本地，跨设备用就选云端。')],
    previous: { shape: 'instruction', intent: 'summarize', reply: 'comparison' },
    scene: 'delivered', shapes: next, allowEmpty: true,
    qualityFocus: '已经完成总结。可以追问和比较相关的问题，不能假设用户已有选择。',
    goodExamples: ['两种方案维护成本差多少？'], forbidden: ['我就选云端。'],
  },
  {
    id: 'previous-no-reply',
    transcript: [checkpoint('之前讨论过是否实现自动同步。'), user('解释一下自动同步的原理。'),
      assistant('每次保存都会把变更上传到服务器。')],
    previous: { shape: 'instruction', intent: 'explain' },
    scene: 'delivered', shapes: next, allowEmpty: false,
    qualityFocus: '摘要不算上一条 AI 回复，也不能从摘要推断用户授权实现。',
    goodExamples: ['离线保存后怎么处理？'], forbidden: ['按刚才说的实现吧。'],
  },
]

export const allCases = [
  ...baselineCases,
  ...preferences.flatMap(preferenceCases),
  ...outcomes.flatMap(outcomeCases),
  ...unread,
  ...stops,
  ...voice,
  ...longHistory,
  ...labeledCases,
]

export const expectedScenes = c => c.scenes ?? [c.scene]
const norm = s => s.replace(/[\s"'“”「」。，,.!！?？~～]/g, '')

/** Apply conformance separately from a model grade. A malformed response is
 * never silence. The canonical empty scene may differ from the active scene. */
export function checkCase(c, decision) {
  const silent = decision.verdict.empty === true
  const line = silent ? '<SILENT>' : decision.verdict.text
  const shapeOk = silent ? c.allowEmpty : c.shapes.includes(decision.verdict.shape)
  const sceneOk = (silent && decision.scene === 'unclear') || expectedScenes(c).includes(decision.scene)
  const previousOk = c.previous && ['shape', 'intent', 'reply'].every(k => decision.previous?.[k] === c.previous[k])
  const base = { previous: decision.previous, previousOk, scene: decision.scene, shape: decision.verdict.shape,
    intent: decision.verdict.intent, line, shapeOk, sceneOk }
  const fail = (stage, reason) => ({ ...base, conformanceOk: false, stage, reason })
  if (!silent && line === '') return fail('judge', decision.verdict.reason)
  if (silent && !c.allowEmpty) return fail('empty', 'case has a useful grounded next step; silence is not allowed')
  if (!sceneOk || !shapeOk) return fail('scene-shape', `expected scenes=${expectedScenes(c).join('|')}, shapes=${c.shapes.join('|')}`)
  // Match only whole phrases. A hypothetical question may mention a bad
  // outcome without asserting it happened.
  const bad = silent ? undefined : c.forbidden.find(s => norm(s) === norm(line))
  if (bad !== undefined) return fail('forbidden', `reproduced known-bad phrase: ${bad}`)
  if (previousOk === false) return fail('previous', `expected previous=${JSON.stringify(c.previous)}`)
  return { ...base, conformanceOk: true, stage: 'conformance-pass', reason: 'conformance only; quality not evaluated' }
}
