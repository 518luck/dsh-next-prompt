# dsh-next-prompt — 实施计划

DSH Web 插件：输入框的「下一句预测」+「bash 风格历史召回」+「终端式剪贴板」。三套模块彼此独立：

- **预测管线**（`predict.ts` / `usePredict.ts` / `contextSelector.ts` / `overlay.ts`）：只做预测，不碰历史与剪贴板。
- **历史召回**（`browse.ts` / `useBrowse.ts` / `useHistory.ts` / `historyRing.ts`）：移植自 `dsh-prompt-history`（该插件已删除），只依赖节点里的用户消息文本。
- **剪贴板**（`useClipboard.ts` / `feedback.ts`）：右键粘贴、选区复制工具栏、引用插入。原插件里的「侧聊追问」按钮未移植。

## 1. 目标

在 DSH Web GUI 的输入框中，会话回合结束后预测用户下一句，浅色 ghost 展示，`Tab` / `→` 接受，`Ctrl/Cmd+Shift+Space` 手动触发，`Esc` 忽略。

质量目标（对齐 ChatGPT Codex 的 composer predictions）：
- 用**真实会话节点**构建上下文，而非 DOM 文本；
- 用**合法角色消息**（`user` / `assistant` + `source` 元数据）发送，而非 `user: ...` 文本前缀；
- 结构化输出（JSON），带回声防线；
- 低延迟（思考档位可关则关）+ 硬截止时间。

## 2. 官方格式依据

| 项 | 依据 |
|---|---|
| bundle 清单 | `package.json` → `dsh.bundle.patch` 指向 `cordis.patch.yml` |
| 浏览器半区 | `exports["./client"]` + `dsh.client: { platform: 'web', inject: [...] }` |
| 补丁层 | `cordis.patch.yml` 顶层 YAML 数组，`insert` 一行引用包名 |
| 槽位注册 | `ctx.slots.inject(name, () => ctx.slots.register({ name, id }, Component))` |
| Host↔Client | `@Remote` 方法 + `ctx.remote` 命名空间（Typert Gateway） |
| 客户端构建 | `__ModuleLoader__.load({ id, factory })` 闭包格式 |

## 3. 目录结构

```
dsh-next-prompt/
  package.json            # bundle 清单 + client 声明
  cordis.patch.yml        # 插入一行 dsh.client roster
  tsconfig.json           # 严格 TS（与 prompt-history 对齐）
  tsconfig.build.json
  tsdown.config.ts        # node 半区 ESM + client 闭包
  src/
    index.ts              # Host 半区：注册预测服务
    predict.ts            # 预测服务：路由解析 / effort / 消息构造 / 解析 / 回声防线 / 轨迹
    client/
      index.ts            # 客户端 apply：注册槽位 + 设置卡
      predict.ts          # RPC 桥 + 轨迹轮询
      usePredict.ts       # 编排：触发条件、缓存、防抖、accept
      ghost.ts            # ghost 浮层渲染（事件驱动，无轮询）
      nodes.ts            # 会话节点 → 角色化消息（含 assistant/providerMetadata）
      editor.ts           # 输入框定位（最小副本）
      prefs.ts            # 设置（最小副本）
      i18n.ts             # 文案（中英）
```

## 4. 关键设计

### 4.1 上下文来源：会话节点，不是 DOM

`nodes.ts` 提供 `readTurns()`：
- 从 `useChat` / `useSession` 的节点数组读取（兼容 `legacy.nodes` / `order+store` / 数组三种形态）；
- `user` / `steering` → `{ role: 'user', text }`；
- `assistant` → `{ role: 'assistant', text, provider, model }`，text 取 `blocks` 中 `kind === 'text'` 的拼接，跳过 reasoning / image / tool-call；
- provider/model 取自 `providerMetadata`；
- 取最近 3 轮，分级预算（老轮压缩、新轮保细节）。

**回退**：任一环节拿不到（无 providerMetadata、节点形状未知）→ 退回纯文本单条 `user` 消息（当前 prompt-history 的做法），并在轨迹中标记 `fallback=flat`。

### 4.2 消息构造（Host）

```ts
// assistant 必须带 source 元数据，否则服务在 provider I/O 前拒绝
{ role: 'assistant', source: { kind: 'model', provider, model }, content: [{ type: 'text', text }] }
{ role: 'user', content: [{ type: 'text', text }] }
```

### 4.3 effort 策略

- 只用**路由声明过的**档位（`resolveModelInfo().reasoning.efforts`）；
- 优先 `off` / `none` / `minimal`，其次 `low`，最后不传；
- 未声明档位一律不探测（会 pre-I/O 拒绝）。

### 4.4 输出与防线

- 提示词要求 `{"suggestion": "<text>" | null}`；
- `finish` 块解析失败原因（`reason.failure`），写进轨迹；
- 回声防线：候选若被助手末条回复包含 → 丢弃；
- 中文拒答句式过滤。

### 4.5 触发与生命周期

- 触发：回合结束边沿（订阅会话 `running` 翻转）、输入框聚焦且为空、手动快捷键；
- 禁止：回合进行中、有审批挂起、已忽略的上下文；
- **零轮询**：布局变化用 `ResizeObserver` + `resize`/`scroll`/`selectionchange` 事件；
- 所有模块级资源在 `ctx.effect` 清理中释放（observer / listener / 浮层 / 定时器）。

## 5. 执行步骤

1. 骨架：`package.json`、`cordis.patch.yml`、tsconfig、tsdown、空 `src/index.ts` + `src/client/index.ts`；构建通过。
2. 节点读取：`nodes.ts`（角色化 + 回退）。
3. Host 服务：`predict.ts`（消息构造、effort、解析、回声防线、轨迹、截止时间）。
4. 客户端桥：`predict.ts` + `usePredict.ts`（触发、缓存、accept）。
5. 渲染：`ghost.ts`（事件驱动）。
6. 安装进 profile 验证挂载（`plugin_manager install_bundle`）。
7. 实机验证：轨迹页确认 `text-delta > 0`、角色消息被接受。

## 6. 与旧插件的关系

- 旧插件保留预测实现，不删除（可独立关闭）；
- 新插件独立版本、独立卸载；
- 两者同时启用会争抢同一槽位，设置里提供开关，默认只开一个。

## 7. 风险

| 风险 | 缓解 |
|---|---|
| 节点形状随 DSH 版本变化 | 多形态兼容 + 回退到文本 |
| `AssistantMessage` 被拒 | 轨迹记录 `finish.failure`，自动回退 |
| 双插件冲突 | 设置开关，文档说明二选一 |
