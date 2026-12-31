# Antigravity 平台接入

## 目标与边界

2026-12-31 用户选定 A2，手机端能继续电脑上已有的 Antigravity 对话。主站和 companion 复用 ACP，保留原有设备身份和项目目录校验。仅直连主站允许显式单次授权。未授权向真实会话发送测试消息、改动桌面存储或绕过应用隔离。

## 证据和决策

Mac 已安装并验证 agy 1.6.7，登录状态正常。TailAgent 真实连接成功，CLI 会话 0 条，桌面 App 会话 2 条。直接加载桌面 ID 返回 -32002。[官方 ACP 文档](https://antigravity.google/docs/ide/extensions/acp/) 明确限制跨应用列表、加载、恢复和分叉。[官方导入流程](https://antigravity.google/docs/cli/commands/resume/) 通过 /resume 的 Other 页确认复制，后续消息仅在副本中。不得把副本标为桌面原会话。

## 进度与恢复

已接入平台发现、主站和配套端会话界面、ACP 回放和续聊、错误处理及单次审批。两端构建和 116 项定向测试通过。用 node test/platform-experience-smoke.mjs 验证两端桌面和手机布局。真实导入及消息发送未验。桌面原会话直连仍待用户决定是否扩展范围。

主站与 companion 的 16 个浏览器场景通过。Mac 安装实例已更新，平台发现返回 antigravity，平台概览 HTTP 200，JS、CSS 和 worker 与构建一致。部署前后首次连接检查均因共享模式返回 assistant read-only，独立 ACP 连接已核验。

## B1 原会话直连调研

用户同意调研。Mac App 2.40.0 的本地搜索索引含两条会话的双方文本、步骤偏移和摘要状态，不能据此保证完整回放或实时性。随附 agentapi 提供 get-conversation-metadata 和 send-message。普通进程查询元数据返回 ANTIGRAVITY_LS_ADDRESS is not set。[官方 Sidecars](https://antigravity.google/docs/sidecars/) 支持向已有会话发消息，但跨项目权限及消息身份仍需在 App 启动的 sidecar 内实测。未安装或启用 sidecar，未发送消息。下一步需确认是否允许在本机注册临时只读探针，先测已有会话元数据访问，发送另议。
## B2 临时探针结果

2026-12-31 用户授权本机临时只读 Sidecar。App 启动一次性探针，未申请权限授予。两条已有桌面会话调用 agentapi get-conversation-metadata 均退出 0，返回 response.conversationMetadata，响应包含对应原 ID。未发消息、未改原会话、未开端口，前后均空闲且步数为 8 和 10。配置已逐字节还原，临时注册、专属空项目及本次运行文件已清理。仅证实元数据可读，未证实全文回放、发送身份、原会话续聊或实时事件。后续写入验证需另获授权。

## B3 跨项目续聊验证

2026-12-31 获准创建独立测试会话并执行两轮真实调用。Mac App 2.40.0 上，Sidecar A 以 agentapi new-conversation 新建「TailAgent B3 测试 00F096C7」，首轮回复 READY。另一个项目的 Sidecar B 用 send-message --as-user 指向该 ID，追问未包含测试码。返回 recipientId 与原 ID 一致，先观察到 RUNNING 和旧的两步索引，随后 IDLE、四步，用户步骤 0/2，模型步骤 1/3，末条回复正确复述 B3-8198-4C1A。实时读取需纳入 SQLite WAL，不能假定接收即完成或自动重发。两个原会话步数未变。两个临时注册及运行文件已清理，配置逐字节恢复，保留测试会话及所属项目。未验证普通手工创建会话写入、桌面 UI 展示、审批和中断。TailAgent 生产实例仍只接入 CLI。

## B4 正式接入

用户同意安装常驻 Sidecar，在本机 Mac 的主站接入桌面历史、状态和已有会话文字续聊。保留独立的 CLI 入口。平台适配层校验当前设备、已列出的会话和版本，Sidecar 串行核对状态并通过 agentapi 发送。私有 Unix 套接字不监听 TCP，配置不授予工具权限。主站不提供桌面新建、代理发送、附件、停止或审批，未安装桌面能力的 companion 保留 CLI。验证包括隔离环境故障测试、前后端回归、真实 B3 记录读取和安装实例资源核对。

### B4 部署结果

2026-12-31 本机已使用 scripts/install-agy-sidecar.py 注册 tailagent-desktop，直接启用配置，不预授工具权限。App 自动创建项目，在 Automations 可停用。运行目录已核对脚本一致。经真实平台适配器列出 3 条原会话，打开 B3 得到 4 条角色正确的消息，空闲状态及增量查询符合预期。主站已部署，平台发现、两路概览、JS、CSS、worker 验证通过。原有共享模式 assistant 为 read-only。

141 项 Node 定向测试、13 项 Python 测试、16 个既有浏览器场景和 5 个新增场景通过。审查后修复轮询跨版本提交、损坏 pending 标记和安装中断恢复。隔离环境用模拟 agentapi 跑通发送并拒绝重复提交。本轮没有再次调用真实模型写入；真实发送证据限 B3。普通手工会话发送、跨设备代理和原生端同时写入未实测。agentapi 通过命令参数传递文本，本机有权查看进程参数的程序可能读到；App 未提供原子版本条件写入。发送结果不明时禁止自动重发，仅在新增用户步匹配且空闲时解除防重。人工核对前请保留 ~/.gemini/antigravity/sidecar_data/tailagent-desktop/data/ 下的 pending 标记。

## C1–C3 交互与能力（2026-12-31）

用户同意同步推进，授权桌面 B3 和独立 CLI 各一轮测试，已用完。主站与 companion 复用 Codex 运行状态、额度窗口、消息和选择器相关组件。直连入口按需执行 agy usage --json，提供 CLI 额度、重置时间，不认定 App 使用同账号。桌面模型列表来自 agy models，按连接限制本次发送可指定的 ID。仅 Mac 主站有桌面通路。

CLI 实测 8 个 agent_message_chunk，2.196 至 3.057 秒，usage_update 返回 16743 / 1048576。新会话和回放的 usage 可能异步到达。两端采用直连 ACP 更新唤醒的长轮询，最多等 400ms。实测 agy 1.6.7 可能在下一次设置中才回显上个配置，已忽略重复回显。真实测试会话成功往返切换 Helium/Hydrogen 和 low/high。模型及强度只认当前 ACP 返回。

B3 独立测试用 --model=gemini-helium-low 发送，原会话 ACK 成功并新增一轮；未确认最终实际选用的模型。运行期正文索引保持 19 字符，空闲约 160ms 后一次更新为 403 字符。现有桌面接口未证实可得生成中正文、精确上下文、实际模型或工具事件，不能宣称桌面流式完成。收到回执后仅暂存用户文字，索引追上即移除。临时探针已清理，常驻 Sidecar 已更新。

两端构建通过，159 项 Node、14 项 Python 测试及宽窄屏模拟回归通过。主站已部署，JS/CSS/worker 与构建一致，两平台概览 HTTP 200，共享模式首次连接仍为 assistant read-only。未进行手机真机或 Windows 实机验收。

## E1 桌面实时订阅 PoC（2026-12-31）

用户仅授权独立验证，限 B3 一轮，已用完。通过 App 2.40.0 临时 Sidecar 自身提供的本机连接和身份，StreamAgentStateUpdates 首个快照匹配原会话的 6 个步骤，订阅期间只发送一次。提交 623ms 确认，695ms 出现用户步 6，答复步 7 在 2850ms 首次出现正文。共观察到 19 帧带正文的 GENERATING 更新，18 个不同长度，间隔中位数 121ms。第 5053ms 已到 494 字符，5164ms DONE，5184ms 空闲。逐步增长的正文无需搜索索引；本次 response 和 modifiedResponse 在生成期均有值，不能沿用旧 CLI 仅 DONE 才有 response 的假设。完成、只读重连 8 步快照、桌面索引最终正文去除首尾空白后三者摘要一致。contextWindowUsage.estimatedTokensUsed 19486 → 20098，maxContextTokens 512000，完成后 17ms 收到更新。modelUsage 有逐轮统计，模型标识为内部占位符，不能映射成人类可读名称。

临时注册、项目和运行记录已清理，未改生产链路。实验只验证一个短轮次；中途断流、步骤重写、工具/审批和多会话隔离未验证。下一阶段建议只订阅打开的桌面会话，按会话、轨迹和步骤位置合并，覆盖同一步累计正文，过滤到用户可见内容。断连先取新快照，索引只用于降级。不得重发消息。正式接入另待授权。

## E2 正式订阅（2026-12-31）

用户同意五项一起实施。Mac 主站通过常驻 Sidecar 订阅已打开会话的 StreamAgentStateUpdates，最多 4 路，45 秒无人读取后回收。按会话和轨迹校验，按步骤覆盖累计正文，重连从完整快照开始。上下文圆环使用 App 估算。索引用于列表、状态与步数核对、发送持久化确认和断流历史回退。降级可编辑草稿，恢复实时并确认空闲才允许手动发送。冲突状态按忙碌处理，已确认的用户回显保留至索引追平，重连不重发。

已部署常驻 Sidecar 和 Mac Relay。构建、30 项 Python、160 项 Node、12 个浏览器模拟场景和 git diff --check 通过。安装模块只读打开 B3，实时快照 8 条、末条 494 字符、上下文 20098 / 512000，后续读取无变化。JS、CSS、worker 与构建一致，各平台概览 HTTP 200。共享模式首次连接检查仍为 assistant read-only。

本轮未发消息。真实生成中增量证据见 E1。B3 的 generatorModel 和 modelUsage.model 为内部占位符，界面不猜测实际模型。工具活动仅模拟验证，未做真机生成或工具调用。内部事件接口随 App 升级可能变化。

## E3 桌面模型目录与真实工具验证（2026-12-31）

用户授权 B3 真实工具一轮及临时只读 Sidecar，已用完。App 2.40.0 的 GetCascadeModelConfigData.clientModelConfigs 提供 modelOrAlias.model、modelId、label，GetAvailableModels.response.models 也覆盖历史变体。M530 为 gemini-4-hydrogen-tiered-high，与 M525 同名但 ID 不同。M558 为 gemini-helium-low。不能按名称反推 ID，也不能把完整目录当作可发送列表。

通过已安装的 createPlatforms 指定 gemini-4-hydrogen-low 发送一次，步骤 9 和 11 的 generatorModel、modelUsage.model 均为 M527，两个目录一致。步骤 10 同一位置由 GENERIC/PENDING 转 GENERIC/RUNNING（4 帧）再转 RUN_COMMAND/DONE。现有投影漏掉运行中，约 6.82 秒显示完成。未采集 generic 内部内容，不能假设所有 GENERIC 都是命令。命令只等待两秒并输出算术测试码，最终正文首行匹配。桌面事件与安装适配器均观察到相同 13 个正文长度，30 至 380 字符，适配器首段 15.832 秒，末段 17.275 秒，间隔中位数 118.5ms，17.747 秒空闲。回放 12 步、10 条可见消息、1 个已完成命令、21685 / 512000。无降级。临时注册和运行目录已清理，配置逐字节恢复。未改生产代码，未做手机真机验收。

## E4 模型与工具展示（2026-12-31）

用户同意五项。常驻 Sidecar 按需在后台读取 GetAvailableModels，按最新一轮 planner 的 generatorModel / modelUsage.model 查找唯一显示名。冲突、未映射或元数据缺失时不猜测。新用户步及待回显的发送不会沿用上一轮的模型。可发送版本仍取自 agy models。主站复用 PhonePicker，按候选 ID 与名称一致的强度后缀分组，保留同名不同 ID 的系列。选择只用于本次发送，实际生成模型独立展示。GENERIC/RUNNING 带 generic 对象时先显示「调用工具」，具体结果在原位置覆盖。其他 GENERIC 用途未穷尽验证。

Mac 常驻 Sidecar、安装目录与网页已更新。安装模块只读 B3 复核 Gemini Hydrogen (Low)、21685 / 512000、10 条消息与 1 个已完成命令。34 项 Python、160 项 Node、12 个浏览器模拟场景、主站构建和 git diff --check 通过。新增同名系列用例在旧构建超时，同版本重建后宽窄屏均通过。JS、CSS、worker 与构建相符。共享模式首次连接检查仍为 read-only。运行中到完成的切换按 E3 事件序列模拟，本轮没有再次调用真实模型，未做手机真机验收。

## E5 真实工具与换模复验（2026-12-31）

用户授权 B3 一轮，已用完。通过安装版 createPlatforms 与常驻 Sidecar 从 Hydrogen (Low) 换到 gemini-helium-high。命令仅等待 3 秒并输出算术测试码。发送后 3483ms 首次报告 Gemini Helium (High)，与选择及回放一致。3609ms 调用工具运行中，6786ms 执行命令已完成，始终只有一个工具。11529ms 首段含正确测试码，12513ms 达到 491 字符，18 个递增长度，间隔中位数 52ms，13581ms 空闲。全程实时，重新打开 12 条消息一致，22494 / 512000，无 pending。核验范围为安装版适配器和桌面应用，未做手机真机操作。

## F1 跟随桌面实际模型（2026-12-31）

用户选择 F1。GetAvailableModels 中仅在映射唯一时透传完整 ID，主站按 CLI 候选精确匹配，自动预选并显式提交该模型及强度。手选优先，拒绝保留，成功或切会话后重新跟随。候选不可用或无法识别时回退，移除重复的实际模型说明。Sidecar 仅在已确认提交的用户步骤位置、内容摘要及实际 ID 均可核对时报告差异，最多保留 64 个会话最近请求的内存记录，重启不恢复差异提示。

Mac 常驻 Sidecar、Relay 及网页已部署并核对资源。34 项 Python、160 项 Node、宽窄屏模拟及构建通过。安装模块只读访问 B3，gemini-helium-high 在候选中唯一匹配。用该元数据和候选在手机布局浏览器测试中直接提交，拦截到正确完整 ID。未向真实模型发送，未做手机真机验收。共享模式首次连接检查仍为 read-only。

## F1 自动预选真实复验（2026-12-31）

用户授权 B3 一轮工具调用，已用完。安装版网页在 Chrome 手机布局中通过测试路由连接安装版 createPlatforms，列表仅展示 B3。未点选择器，自动显示 Gemini Helium / 高思考。页面提交的原始 modelId 为 gemini-helium-high，未改参数。2977ms 桌面生成事件与回放均确认该 ID。页面观察到工具从运行中到已完成，命令仅等待并输出算术测试码，首行符合预期。共发送一次，11551ms 空闲，14 条可见消息回放一致。页面通路只观察到一次非空正文长度（328），本轮未证实逐段刷新，不能推断桌面事件是否分段。未用实体手机或真实远程网络。
