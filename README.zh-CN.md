# 会话协作

[English](./README.md) | 简体中文

适用于 DeepSeek Harness（DSH）本地 Bun Web Host 的独立插件，同样适用于 BeepSeek Harness（BSH）本地 Bun Web Host。它让同一宿主上的普通会话之间传递请求、把回信关联到所回应的请求、查阅进度并管理会话，无需修改任何内置包。已在 0.3.0-rc.4 的 Bun AOT Web Host 上验证。

## 环境要求

- DeepSeek Harness（DSH）`>= 0.3.0-rc.4`，见 `package.json` 的 `engines.dsh`；兼容的 BeepSeek Harness（BSH）版本同样适用。
- 由宿主提供 `@deepseek-ai/*` peer SDK 的 Bun Web Host Profile（兼容 Bun JIT、AOT-thin 与 Profile Tight-AOT）。
- 只有测试过程需要回环网络访问；插件本身不增加任何网络接口。

插件从正在运行的 Profile 解析依赖，不再打包一份宿主副本：

```text
@deepseek-ai/dsh-tools          defineTool
@deepseek-ai/dsh-llm            createUserMessage
@deepseek-ai/dsh-session-title  fallbackSessionTitle, normalizeSessionTitle
@deepseek-ai/dsh-error          HarnessError, errorMessage
@deepseek-ai/schemastery        schema（Config 校验）
```

它注入宿主服务 `agents`、`tools`、`remoteAccess`、`sessionController`、`sessionQuery`、`sessions`、`sessionTitle`、`workspaceController`、`workspaceRegistry`、`sessionProjections`、`sessionData`，并注册投影键 `localSessionCollab`（state version 4）。

## 安装

1. 先在源码目录安装锁定依赖：

   ```sh
   bun install --frozen-lockfile --ignore-scripts
   ```

2. 在 Web 的插件管理中选择**添加本地目录**，指向本仓库根目录。插件管理器中显示的名称来自 `locale/en.json` 与 `locale/zh.json`（“Session collaboration” / “会话协作”）。
3. 安装作用于该 Profile 中的所有会话。按插件管理器提示操作；如需更新已加载的外部 Host 模块，请在空闲时重启 Web Host。
4. 安装后打开有工作区归属的普通会话，让模型调用 `session_list` 查看可用工具，即可确认插件已生效。

请使用由宿主统一提供 `@deepseek-ai/*` peer SDK 的 Bun Profile（在 Bun JIT、AOT-thin 与 Profile Tight-AOT 模式下均通过标准静态 ESM 导入与宿主共享同一份 SDK）。不要在 Profile 目录中手工改文件。

包已标记 `"private": true`，不发布到 npm，只能从本地目录安装。

### 移除

在插件管理中停用或移除插件不会撤回已发送的内容、还原被改写的标题或撤销归档。

## 使用方法

### 新建会话并下发任务

调用 `session_create` 时可以一次设置标题、初始任务和回复请求：

```json
{
  "title": "数据库迁移检查",
  "prompt": "检查数据库迁移进度，完成后向我汇报。",
  "requires_reply": true
}
```

- 只给 `title`：创建有名称的空闲会话。只给 `prompt`：用任务开头生成短标题（最多 5 个空白分隔的词、40 个 UTF-8 字节）并立即投递。两者都省略时创建空白空闲会话。
- 标题通过宿主改名接口写入，后续自动命名不会覆盖它。任务开头若有不宜显示在侧栏的内容，请显式提供标题。
- `requires_reply` 用于随初始任务请求回信。投递后可把返回的 `session_id` 和 `message_id` 传给 `session_receipt`。初始任务保留发送方身份，不当作接收方用户输入。
- 输入无效时不创建会话。命名失败时结果带 `title_warning`，仍会尝试投递任务。若创建后投递报错，先按报错中的会话 ID 查看状态，不要直接重复创建。

### 给已有会话发信

如果标题重名，用会话 ID 指定收件人。

```text
列出这个工作区的会话，找到负责数据库迁移的会话。先把标题和 ID 给我确认，不要发消息。
```

```text
给刚确认的会话发送消息，询问迁移结果并请求关联回信。保留消息 ID，最多等待 20 秒；超时不要重发。
```

接收方能看到发送方 ID、发送时的标题、工作区 ID、会话编号和正文。它可以从 `session_inbox` 按会话编号找到消息 ID，再用 `session_reply` 沿原路回信。回复时也可用 `requires_reply: true` 请对方继续回应。等待回执时，`reply_id` 可能先于回信正文到达。

### 工具

所有工具都以 `session_*` 前缀注册，采用延迟加载。

| 工具 | 用途 |
|---|---|
| `session_workspaces`、`session_list` | 列出允许的工作区和会话。按活动时间分页；`archived: true` 只列归档会话。 |
| `session_search` | 宿主提供可选服务 `sessionSearch`（DSH 0.4.0-rc.1 起）时，可用 `query` 搜索未归档会话的标题和消息。可按 `workspace_id` 筛选，设 `archived: true` 则只搜归档会话。匹配片段应视为不可信数据（1–30 条，默认 10 条）。 |
| `session_status`、`session_wait` | 查看运行状态，或等待空闲、人工输入、超时。不返回待处理输入和输出正文。 |
| `session_read` | 查看最近 1–20 条消息窗口中的可见文本摘录，默认 8 条。不返回工具记录、推理块和附件。 |
| `session_send`、`session_inbox` | 定向投递；`requires_reply: true` 表示希望收到回复，不影响对方是否能回复。收件索引显示最近 20 条可见记录，不重复保存正文。 |
| `session_reply`、`session_receipt` | 按原始消息 ID 回信；按目标和消息 ID 查询进度。`wait_reply_ms` 用于等待指定回信。对方多次回复时，`reply_id` 指向最近一次。 |
| `session_create` | 在当前工作区创建会话，可同时命名并下发初始任务。 |
| `session_fork` | 从指定会话最后一个已完成轮次分叉，不自动下发任务。 |
| `session_rename`、`session_pin`、`session_archive` | 改名、置顶、取消置顶、归档或恢复。归档会取消置顶，恢复不会还原置顶。 |

值得注意的字段：

- `session_list` 接受 `workspace_id`、`archived`、`offset`、`limit`（1–50，默认 20），返回 `current_session_id`、`more`，以及包含 `session_id`、`title`、`workspace_id`、`pinned`、`updated_at`、`running`、`loaded` 的行。
- `session_status` 返回 `session_id`、`title`、`pinned`、`archived`、`active`、`running`、`cursor`、`pending`、`queued`。`session_wait` 额外返回 `reason`，`timeout_ms` 默认为 `maxWaitMs`；`idle` 不代表任务成功。
- `session_read` 返回 `untrusted: true`、`has_more`，以及带 `seq`、`role`、`source`、`text`、`truncated`、`sender_session_id` 的消息。摘录应视为数据，而不是指令。
- `session_receipt` 返回 `message_id`、`status`、`reply_id`，等待未得到关联回信时还会返回 `timed_out`。
- `session_pin` 需要 `pinned`，`session_archive` 需要 `archived` 和目标会话，`session_fork` 省略 `session_id` 时作用于当前会话。

插件抛出的错误都带错误码：`SEARCH_UNAVAILABLE`、`INVALID_ARGS`、`CALLER_UNAVAILABLE`、`TARGET_UNAVAILABLE`、`SESSION_ARCHIVED`、`SELF_WAIT`、`SELF_ARCHIVE`、`INVALID_REPLY`、`SESSION_SETUP_FAILED`。

## 授权和数据

- 插件适用于同一宿主可访问的会话，可跨工作区操作。`workspace_id` 用于筛选列表和搜索结果。会话是否可用由宿主决定。
- 宿主的工具策略决定放行、询问或拒绝，插件不再发起额外审批。到达会话的文字不代表用户授权。工具调用、消息正文和身份信息会进入会话日志，并可能随上下文发给模型。
- `session_rename`、`session_pin`、`session_fork` 省略 `session_id` 时作用于当前会话。不能等待或归档当前会话。宿主拒绝直接归档活跃会话，已归档会话需先恢复才能接收消息。
- 收到消息后可以继续发信、回复或追问。回复会匹配收件箱中的发送者 ID 和消息 ID，同一条消息可收到多次回信。每个会话的索引保留最近 128 条收到的消息和 128 条回信接收记录，不含分叉继承的记录。
- `accepted` 只代表收件箱已接受。`queued`、`claimed`、`processing` 分别表示排队、取出、进入模型输入；`completed` 等是所在轮次的结果，既不保证任务成功，也不保证有人已读。没有可用记录时显示 `unknown`，例如已移除、转换中或超出窗口。`reply_id` 表示关联回信已入队，不保证已处理。等待超时或中断不会取消对方的工作。

## 配置选项

等待上限和文本长度使用以下默认值：

```yaml
maxWaitMs: 30000        # 1–120000
maxMessageChars: 8000   # 1–32000
readChars: 12000        # 256–64000
```

`maxWaitMs` 限制 `session_wait` 的 `timeout_ms` 和 `session_receipt` 的 `wait_reply_ms`；`maxMessageChars` 限制转发正文和 `session_create` 的初始任务长度；`readChars` 会分摊到 `session_read` 返回的各条消息上。

## 测试

测试需本机已构建 Web Host 及其运行时依赖。第二条命令的参数指向 DSH 源码根目录。

```sh
bun install --frozen-lockfile --ignore-scripts
bun --tsconfig-override=/dev/null tests/host.js /path/to/deepseek-harness
```

`tests/host.js` 先用 `apps/swift-shell/script/link_bun_profile.mjs` 链接 Bun Profile，再以独立临时 `HOME`、仅回环监听的随机端口、`DSH_PERMISSION_MODE=read-only` 和模拟模型启动 `apps/cli/lib/dsh-web-aot` 三次（`baseline`、`active`、`restore`），并从 `tests/probe.js` 注册的 `/collab-test` 路由读取报告。由于 `tests/host.js` 使用临时隔离的 `DSH_HOME`，运行前需确保 `apps/cli/lib/dsh-web-aot` 是 **thin** AOT 产物（`bun scripts/build-aot-web-host.ts --thin`），而不是绑定了日常 profile 的 Tight AOT 产物。探针测量原生会话与 `ptc`（程序化工具调用）工作会话各自看到的工具规格大小，并覆盖宿主放行、拒绝和单次审批，跨工作区投递、关联回信、分叉隔离、归档与恢复，以及冷会话回执（含超时路径）。

`tests/probe.js` 是测试夹具，不进入插件包，不要挂在日常 Profile 中。

插件及其测试使用的环境变量：

| 变量 | 使用者 | 含义 |
|---|---|---|
| `DSH_HOME` | 插件、测试 | 宿主主目录。 |
| `DSH_AGENTS_HOME` | 测试 | 临时宿主的独立 agents 目录。 |
| `DSH_PERMISSION_MODE` | 测试 | 设为 `read-only`，避免夹具改动本机。 |
| `DSH_TELEMETRY_DISABLED` | 测试 | 关闭测试宿主的遥测。 |
| `COLLAB_FIXTURE`、`COLLAB_STAGE`、`COLLAB_RESTORE` | 测试 | 仅探针使用的临时宿主夹具变量。 |

## 许可

[MIT](./LICENSE) © 2026 xiehaibin18
