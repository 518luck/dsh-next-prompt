# dsh-next-prompt

DeepSeek Harness Web 插件的输入框增强：**下一句预测**、**bash 风格历史召回**、**终端式剪贴板**。

三块功能彼此独立，设置里可分别开关。全部在浏览器本地运行，预测只调用当前会话配置的模型。

---

## 1. 下一句预测

会话回合结束后，用当前会话的模型预测你接下来可能发的那句话，在输入框里浅色显示。

- **`→` 或 `Tab`** 接受，**`Esc`** 忽略，**`Ctrl/Cmd+Shift+Space`** 立即预测一条
- 输入框为空且回合结束自动触发；同一段上下文命中缓存不重复请求
- 请求期间显示浅色「正在预测下一条…」
- 用**真实会话节点**构建上下文（合法 `user` / `assistant` 角色 + `providerMetadata`），不是 DOM 文本拼接
- 结构化 JSON 输出 + 回声防线 + 硬截止时间

输入框左工具栏的「详情」按钮可查看每次预测的调用轨迹。

## 2. 方向键历史召回

终端的输入历史搬进输入框，语义对齐 readline / bash：

| 动作 | 结果 |
| --- | --- |
| 空输入按 `↑` | 召回最新一条发送过的消息 |
| 有草稿按 `↑` | 存下草稿，召回最近一条**以它为前缀**的历史（bash `history-search-backward`） |
| 继续 `↑` | 往前翻（带前缀时只在前缀匹配内翻） |
| `↓` 翻到底部 | **恢复你翻历史之前正在输入的那一行**（pending line），退出浏览 |
| 翻到某条后动手编辑 | 放弃 pending line，退出浏览（该条视为你的新草稿） |
| `/` 或 `@` 菜单打开时 | 方向键归菜单，历史不抢键 |

- 历史来自会话自身的用户消息节点（`user` / `steering`），提交即入历史，滚动窗口滑走也不丢
- 可选**跨会话历史记忆**：存在浏览器本地，上限 200 条
- 空历史时方向键保持原生行为（例如 `↓` 仍能移动光标）

## 3. 剪贴板

- **右键直接粘贴**：在输入框上右键即粘贴剪贴板内容，不弹菜单（Linux 终端手感）。走与 `Ctrl+V` 完全一致的管线，图片与引用 chip 行为一致；`execCommand` 被限制时回退到 Clipboard API 手动插入
- **选区工具栏**（默认）：在页面任意位置选中文字（聊天消息、代码块、输入框），选区上方出现「复制」「引用」按钮
  - **复制**：点击才写剪贴板
  - **引用**：把选中文本以 `>` 引用块插入输入框
- **选中即复制**（可切换）：终端风格，选中直接写系统剪贴板

---

## 安装

```sh
dsh plugin --profile web add github:518luck/dsh-next-prompt
```

本地开发时在 profile 里 `link:` 本目录，然后在设置页开启对应开关。

## 开发

```sh
pnpm install
pnpm typecheck     # tsc --noEmit
pnpm test          # node --test tests/*.test.mjs
pnpm build         # 产出 lib/index.js（node 半区）+ lib/client.js（浏览器闭包格式）
pnpm dev           # 配合 pnpm run dev:web 时可热重载客户端
```

`src/` 是源码，`lib/` 是构建产物（不入仓库；`prepare` 脚本会在安装时现场构建）。

### 目录

```
src/
  index.ts               # Host 半区：注册预测服务
  predict.ts             # 预测服务：路由解析 / 消息构造 / 解析 / 回声防线
  prompt.ts              # 内置系统提示词
  context.ts             # 上下文预算与压缩
  client/
    index.ts             # 客户端 apply：注册槽位 + 设置卡
    NextPrompt.tsx       # 输入框槽位：按键链（预测 → 历史召回）
    predict.ts           # RPC 桥
    usePredict.ts        # 预测编排：触发、缓存、防抖、accept
    overlay.ts           # ghost 浮层（vanilla DOM）
    contextSelector.ts   # 会话节点 → 预测上下文的惰性投影
    nodes.ts             # 节点归一化（跨 DSH 版本）+ 历史消息提取
    browse.ts            # 历史浏览的纯函数：前缀匹配、BrowseState
    useBrowse.ts         # ↑/↓ 按键处理（pending line 恢复）
    useHistory.ts        # 历史的填充与重置
    historyRing.ts       # 跨会话 ring + 折叠规则
    useClipboard.ts      # 右键粘贴、选区复制、引用插入
    feedback.ts          # 复制提示 pill 与选区工具栏
    editor.ts            # 输入框定位、选区读写、光标放置
    prefs.ts             # 设置存储
    i18n.ts              # 中英文案
    SettingsSection.tsx  # 设置卡
    TraceButton.tsx      # 预测轨迹入口
```

## 兼容性

- 仅 Web GUI（客户端插件，状态存浏览器本地）
- 节点读取跨版本归一化：旧 `session.nodes` / 0.1.2+ `legacy.nodes` / 新版 `order`+store、`data.content`
- 输入框兼容旧 `<textarea>` 与 0.1.2+ 的 Lexical contenteditable（`[data-composer-input]`）

## 相对 `dsh-prompt-history` 的范围

本插件的预测、历史召回、右键粘贴、选区复制/引用移植或重写自 `dsh-prompt-history`。以下**未**包含：历史补全 ghost、上下文预测建议（已由本插件自己的预测取代）、会话目录 TOC、侧聊面板。
