# MakeEpoch integration boundary

This downstream reuses Fei2411/DS-Bot. The exact baseline is pinned in [upstream.json](../.makeepoch/upstream.json). No DSH source code is modified.

## Native UI

`src/client/mek/index.jsx` registers one `sidebar.panellist` entry and one `main` pane, using the public slots API. There is no outer Agent shortcut, iframe wrapper, second DSH application or second plugin load.

`mek/view.jsx` composes the existing `TeamSidebar`, `HeaderPill`, `Chat`, `Overlays` and settings components, using `src/client/bot-view/team.js`'s existing state/feed controller. Bot/group/new/settings forms stay at their upstream paths. The original global-shell takeover entry `src/client/index.js` is not invoked.

The native build binds upstream view modules to local DOM/window facades and a scene-local portal helper. CSS uses `@scope (.mek-bot-scene)`; root selectors are mapped without changing class names. Geometry and pointer coordinates are relative to the pane. No browser global, prototype, DSH service or another plugin is replaced. Child effect cleanup remains safe after the containing pane has detached, and owned listeners are removed. Dynamic details-panel styles retain their scope and CSSOM style rule.

Scene-owned portal targets are preserved, including the transient activity outlet at the end of the single-chat flow. Targets outside the scene are redirected to the scene root. The row reuses running/tool/streaming state and never persists a chat item; tail following respects users reading earlier messages. Pending interactive `show_view` cards render from roster state even when no tool-history row is available. The native entry reads Session status through the optional `useSessionStatus` hook supplied by the public `main` slot. Bot chat remains available when the hook is missing. `mek/native-question.jsx` uses the hook for the shown Session’s question and plan-review cards and preserves the host’s answer and dismiss callbacks, question IDs and option labels. Closed carriers disappear; review carriers are read-only. Submission locks prevent duplicates and rejected submissions retain input for retry. This does not bind Bot to DSH main-view retention or add the native right sidebar; other unpublished host-panel requests remain outside the adapter.

With `dsh-mek-events` enabled in the same DSH profile, Bot subscribes to `bot.events` for private chat and native notices, `bot.team` for team state, and `bot.room-chat.*` for the displayed group on `/api/mek/events`. The shared service multiplexes these with WechatPad and other MEK topics. Switching the Bot panel or group changes topics on the open stream. Standalone Bot installations use `/api/bot/feed`. Visible documents use a base-path-scoped BroadcastChannel to keep one live stream. A heartbeat elects a replacement when the owner leaves. Browsers without BroadcastChannel use one stream per visible document. Hidden tabs release their subscriptions to keep slots available for DSH navigation, assets and APIs.

The selected Bot panel in a visible document subscribes to team state on the same SSE stream. The stream includes a full snapshot on entry or reconnection, then sends only changed sections. The host coalesces changes in 300 ms windows and reconciles catalog and capability fields once a minute while a panel is subscribed. Revision-only updates produce no state frame. The shared connection carries team state while any participating document has its Bot panel open, and a late subscriber receives the merged snapshot from the current owner. If the stream fails to deliver its state frame, the panel falls back to a conditional `state` read and then at most one read per minute. Closing the panel, selecting another DSH view or hiding the tab cancels in-flight reads and timers. Actions that need immediate confirmation can request a conditional read. Task state includes summaries and unread fingerprints. Full reports load when their cards open.

The task and to-do recovery loops save when recovery changes durable state. Failed writes retain their pending state for the next recovery pass.

Outside the Bot panel, desktop notification monitoring starts only where the browser has granted notification permission. The initial SSE snapshot and subsequent changes carry pending approvals and unread team attention notices. With a healthy stream, notifications need no POST calls. A hidden tab or a stream that fails to deliver its snapshot reads the compact `mek-notices` view after a short grace period and then at most once per minute until the stream recovers. That read carries display and routing metadata, without the full roster, approval arguments, transcript or task reports.

The Bot list stays in the top header. Navigation mode never reserves a left column, collapses DSH's sidebar, intercepts its sidebar shortcut or adds an account footer. The header menu exposes Usage, Connectors and Bot settings. A ResizeObserver measures the native pane, including changes caused by DSH's own panels. Bot details use that available width and overlay the conversation when narrow, with their width contained inside the pane. A roster watcher clears deleted subjects from the selected conversation and overlays, including deletions made in another window. Retiring panels transfer focus before becoming inert and aria-hidden. Composer hooks remain unconditional when a target disappears. Capability guards omit scheduled-task controls in settings, details and the composer. Logout and surface-mode switching are absent. The optional DSH Agent stays in the Bot list, with upstream create/open/archive/rename behavior, and opens plain sessions through public DSH workspace navigation.

`mek/group-chat.jsx` reuses upstream group replies and composer components. `src/host/mek-room-chat.js` pages the durable group Session through `sessionController.events`, with `page` available on older DSH hosts, preserving earlier rounds and speaker identities. The first page skips empty parts and hidden records using the same rules as the transcript. Each history request probes up to four raw pages. The earlier-messages control appears when a visible page was found, and a separate search control continues when the probe reached its limit.

The visible group subscribes by its stable room ID. The Host batches projected message rows by their physical Session, sequence and block, and publishes a round snapshot when in-progress replies change. The browser opens the first page after subscription readiness and merges arrivals during the read. After reconnect, it reads only the rows after its last processed sequence, following continuation cursors across larger gaps. Earlier pages already on screen stay available. A new physical Session starts a new latest page with a history cursor for the preceding part. Closing or switching the conversation aborts its reads and releases the subscription. Bot-only installations use room change signals on the existing Bot feed to trigger the same cursor reads. The Bot RPC continues to serve on-demand history and message writes.

The native group transcript appends one transient activity row per member in `work.rooms[roomId]`, including members still working after their round yields. It shares member-state labels, avatars and elapsed clocks, scopes approvals to this group, and excludes private-chat and other-group activity. Native round replies use the pushed progress snapshot. The activity rows disappear on completion or stop and follow the tail while the reader stays there.

Small UI seams export existing Composer/GroupReplies/GroupMessage components and the standalone controller's refresh/state sources. The details pane tolerates detached cleanup and scoped CSS rules. Upstream defaults remain unchanged when a capability is present.

Embedded group navigation keeps the group ID selected when its underlying Session changes. A roster refresh after a folder change preserves the open group settings panel. Clicking the selected group still toggles its details.

`mek/permissions.jsx` retains only the displayed Bot part through public `ctx.sessions.retain` with its own reference source and reads the `permissions` projection. It releases its reference on teardown and ignores late acquisition results. The current-session permission entry explicitly opens that exact Session through public `uiWorkspace` navigation; native DSH owns the selector, catalog, experimental badge and risk confirmation. It neither executes `/permission auto` on the user’s behalf nor changes the Bot preset. Existing cross-session Bot permissions remain in a separately labelled disclosure with their original propagation behavior. DSH’s `conversation.input.permission` child slot has one declaration owner; redeclaring it breaks composition, and this version exposes no reusable public permission component. The abandoned embedding prototype was removed. This explicit navigation is independent of binding the Bot pane to DSH’s main conversation or adding its right sidebar.

## Host and installation

`mek.js` wraps upstream `index.js`. Team state defaults to `DSH_HOME/mek-bot`. `team-registration.js` uses DSH 0.2.2's tool admission condition for team sessions; ordinary DSH sessions do not receive team tools. Optional browser tools use the same seam. `autoGreet: false` avoids automatic model greetings, and downstream automatic update checking is disabled.

On DSH alpha.3, scoped deny rules can register before an inherited tool appears. The Bot registers those rules directly so startup and task recovery do not depend on the retired `tools.schemas()` API. The registry's model-facing list can contain only `run_code` in PTC mode. Older hosts still enumerate available names before adding their deny rules. The web bundles resolve DSH UI primitives from the alpha.3 client entry with a fallback for earlier hosts.

During an in-place plugin reload, the runtime rebuilds activity from the live DSH agent registry and restores surviving turn records from `inflight.json`. Owned agents regain their core and downstream tools after extension setup. The surviving turn keeps its original delegation route, and a later request gets its own reply.

Unloading the policy marks in-flight model usage incomplete and in-flight resource leases stale and uncertain. Completion callbacks from that policy instance let the DSH result through after its state lock has been released.

Group relays carry image attachments from the lines a member can read, including formal group dispatches. Each synthesized relay gets unique arguments for DSH’s repeat-tool detector. On two consecutive empty output cut-offs, the idle part checks whether its history fits a fresh Session before switching without a generated note.

The bundle adds only this plugin. It does not change DSH search, presets, native sidebar/composer settings or other plugins. The original `ds-bot` bundle must not be enabled at the same time, because both implement the same Bot API.

Use `npm pack --ignore-scripts` and a content-hashed archive for production. Keep `autoInstallPeers: false`. Host API modules are optional peers, supplied by DSH's loader; never install a second Cordis/tools/scope/LLM core to satisfy raw Node imports. Development dependencies stay in `dev/harness`.

Uninstalling leaves team state and DSH history in place. Native visual scoping is not an access-control sandbox: normal DSH authentication and model/tool permissions still apply.

## Task coordination

### Project board and official Timeline

The separate `dsh-mek-board` plugin owns the project drawer and board records. Bot supplies the optional `mekBoardBot` host service. It projects existing records into the workspace that contains their original Session and delegates managed card operations to the existing to-do coordinator. A linked dispatch keeps one operation identity and checks the current target and worker before starting. Conversation auto-dispatch settings remain available in the compact Tasks panel.

Official DSH Timeline owns the `timeline` projection and the native editor. In the Bot task panel, opening saved trees retains the conversation parts through the Session controller for the lifetime of the disclosure. Exact old tree references use the original Session and tree IDs. See [configuration](configuration.md#启用官方时间线).

### 群内首次派工与逐层回传

原生协调器启用时，群管理员从普通群回合调用 `message_bot` 即进入持久化执行任务，根任务保留用户目标及群 Session。成员只能在已有任务内继续派工；结果沿父任务逐层检查，最后回原群协调者。群内问题和返工也保持该入口。计划任务的管理员交接只调整协调者投递，不绕过嵌套检查者。用户 @ 继续选择回复成员，Bot 普通发言中的 @ 只显示提及。显式工具调用负责派工及回传，旧讨论不会在升级时自动重放；验收、未知结果、审批和凭据边界沿用既有契约。详见[任务所有权](plans/2026-10-30-mek-task-ownership.md#group-dispatch-return-chain-2026-11-03-hotfix)。

正式派工和群待办子任务准备上下文时，把目标成员 Session 和本次群消息位置一起保存到投递记录。送达后推进成员与普通群轮次共用的已读位置。恢复时可凭成员收件箱或 Session 事件确认送达；待投递记录保留原始上下文，单凭该记录不推进已读。

### 顶部收藏与临时会话（2026-11-03）

顶部只保留主 Bot、收藏项及当前临时会话，其他 Bot/群收在右侧图标列表。点击列表会话直接选择；星标独立切换收藏而不切换会话。收藏沿用持久化 `pinned` 标记，既有置顶保留；取消收藏后若仍选中则保留到切走。列表包含非主 Bot 和群聊（含此前隐藏的会话），收藏会恢复其可见性；不创建第二套 Bot 身份或会话。收起条目的消息/交互/任务未读汇总到入口，原任务标签和条目已读规则继续生效。弹层限制在 scene 内，支持 Escape、键盘聚焦和退场；原生 DSH 侧栏保持不变。任务卡片标题在侧面板内收缩换行，不依赖样式加载顺序。

## Optional WechatPad bridge (2026-11-05)

The native entry provides `mekBotBridge` v1 using public Cordis service registration. WechatPad owns connections, access control and versioned chat bindings; the Bot plugin owns identity validation, current parts, queue admission and visible-message filtering. Only Main Bots and existing groups are eligible. No upstream IM runner is installed. Native task coordination skips upstream goal runtime/skills and keeps one task ledger, while reusing the upstream state-free interaction ideas. See the [integration design](plans/2026-11-05-upstream-and-wechatpad.md).

### 继续已有 Codex 会话

在同一个 DSH Web profile 启用 MEK Codex 和 MEK Bot，主 Bot 的当前私聊就可以查找或创建 Codex 会话、读取历史、派工、排队、追加和停止。微信仍使用原有主 Bot 私聊关联。Bot 按工具准备时可用的 `mekCodexBridge` v1 操作显示工具，Codex Host 以原会话的 `threadId` 执行。两个插件均能独立加载。

派工工具返回包含 `requestId` 与 `turnId` 的回执。Bot 可以按轮次查状态和结果。发送结果不明时保留状态，审批由使用者在 Codex 中处理。

主 Bot 可以接管已登录的额外 Codex 账号中的会话。工具使用列表或网页提供的完整 `cx:<账号ID>:<会话ID>` 查状态、派工和跟进，进度通知也保留同一个 ID。额外账号功能需要同一 profile 内的 MEK Bot 和 MEK Codex 都包含此支持。

在主 Bot 私聊使用 `take_over_codex_chat` 可接入并主动跟进指定会话，使用 `release_codex_chat` 可停止跟进。阶段进展在一分钟内合并为最新一条，重复运行状态保持安静。待审批、阻塞、恢复和终态在变化时通知同一个主 Bot 私聊，微信关联沿用现有的私聊投递。释放跟进会丢弃等待汇报的进展，当前 Codex 工作继续运行。

## WeChat target settings (0.2.9)

The native details settings render an optional link editor supplied by `dsh-mek-im-base`. `wechatBotLinks` v1 provides credential-free target views and revisioned updates; Bot resolves stable Main Bot/group identity before forwarding. Optional service references are obtained and released in the injected scope. Transport availability, account login and policy states remain distinct from plugin absence/version mismatch. The IM base owns discovery and persistence; the native client never reads account credentials or reply context tokens. WechatPad enriches existing group candidates with cached group names; the Bot client keeps the chat ID as the binding key and displays it alongside the name to distinguish duplicates.


原生 Bot 私聊和群聊的消息队列复用 DSH 收件箱投影。连续有用户消息排队 500ms 后，输入框内显示计数，点击展开浮层；队列清空即隐藏。切换会话或会话段时释放旧订阅。浮层沿用宿主的介入和移除操作。

## 微信附件与顶部状态展示（2026-11-05）

原生顶部会话标签保持单行，只显示头像、名称及贴头像的未读点，不绘制置顶图标或详情箭头。收藏持久化、列表星标及点击当前项切换详情的行为保留。微信入站附件的固定说明和路径清单仅在展示层转为折叠卡片，语音转写和其他文案直接显示，图片使用已有的真实缩略图；原始持久消息、模型输入及安全提示不改写。旧历史与新消息采用相同规则，解析失败保留原文。

`mekBotBridge` v1 新增可选 `supportsMedia` 和 `send(..., { beforePrompt })`。回调由 WechatPad 提供，Bot 在取消/能力准备及逻辑身份重新解析之后、实际 prompt 之前传入最终 sessionId/requestId；prompt 失败撤销登记。WechatPad 在真实 inbox claimed 事件中只为该微信请求打开附件 consumer，沿用已有的 `wechatpad_return_file`、`present` 快照和连接 `sendFile`。文件在成功轮次结束后发回原连接/聊天，不跟随可见文字向所有绑定广播；网页输入、混合来源、隐藏 Bot 回合、取消及解绑不能借用投递权限。群不继承成员隐藏轮次的产物权限；只有已发布的正式群发言中的显式附件标记进入发送。两插件均需包含本次能力扩展，版本号/既有绑定无需迁移。


## 定时管理全面复查（2026-11-06，已正式安装）

管理索引的读/认领使用同一个异步写入队列，未落盘的 owner 不为并发目标修改提供授权。规则编辑在首次意图保存失败或宿主明确未写入时恢复原规则与本次补齐的快照；未知结果仍保留意图核对。回执只来自已保存 clock id，复制 marker 的其他任务不被纳入；零/多绑定停止规则处理，创建响应未知但唯一绑定可被核实时恢复。时间字段无效或投递早于计划的回执，包括旧 pending 实例，不启动业务工作。

内部定时 guard 忽略宿主上下文快照。schedule 注入清理与引用身份绑定，旧 catalog/history 检查在服务替换/卸载或只读后退出。未新增宿主依赖、页面、后台调度器或正式数据迁移；后续获部署授权，隔离 rc.1 验证及卡片浏览器验证通过后，已通过标准 CLI 安装包含定时修复的 Bot 0.2.10 内容修订包。WechatPad 0.1.10 保持原包，未修改正式定时记录；部署回执见 UI 测试文档。

### 任务创建与收尾

普通 `post_to_group` 只写群历史，`report_back: true` 才进入协调器。继续已有任务传稳定 `task_id`；任务标题与执行消息分开存储，相同任务、派发方、目标和指令的重发复用已有派工。任务面板以执行状态区分执行中、待处理和已结束。

`task-review` 在写入前核对任务更新时间；补报告及处理阻塞同时核对原派工和结果时间。补报告使用已有结果与已核对证据，不发消息、不创建派工。验收沿用原有问题、证据、送达与权限校验；处理阻塞复用原任务下的返工链。已开始的待办使用同一报告记录，验收和返工保留自己的版本及依赖校验。存量任务由用户核对后处理，升级不批量改写。

`task-review` 的归档操作只关闭团队任务根记录，保存原因并保留子派工状态、结果、问题及送达记录。进行中的回合、排队消息、待决问题、未确认送达、凭据请求和仍占用的资源均阻止归档。已关联的计划和工作流使用各自的收尾入口。

### MEK Agents 多引擎派工

同一 profile 安装新版 MEK Agents 后，主 Bot 当前私聊可用 list_mek_agents 查看引擎，按 agent_id 查找或新建会话，再使用 send_agent_work 派工。保留 agentId、threadId、requestId 和 turnId，使用 read_agent_work 核对结果；accepted 不是完成，unknown 不得自动重发。follow_agent_chat 和 release_agent_chat 复用原有进展合并和私聊投递，停止跟进不会停止工作。stop_agent_work 仅中断指定轮次。审批由用户在工作台处理。旧 Codex 工具仍可单独使用。
