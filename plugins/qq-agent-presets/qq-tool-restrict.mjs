// QQ 桥接安全硬边界：只允许 QQ MCP 工具与少量无害模型侧工具。
//
// 本文件是 qq-agent-presets bundle 里的**唯一权威实现**，由 qq-chat / qq-chat-v2 两个
// agent preset 的 qq-tool-restrict 行共同引用（dsh/agent-presets/<preset>/qq-tool-restrict.mjs
// 只是个 re-export 壳，避免出现两份会漂移的实现）。
//
// 为什么引用方式是「包名/子路径」而不是 `./qq-tool-restrict.mjs`（DSH 0.1.7 的机制变化）：
//   0.1.5 的 preset 是 ~/.dsh/.agent-presets/<preset>/ 目录，相对名按 preset 目录解析；
//   0.1.7 的 preset 变成一条 loader 行，子行 name 按**声明它的 loader 上下文**
//   （= profile 目录 file:///…/.dsh/profiles/<profile>/）解析，因此 `./x.mjs` 会去找
//   profile 根目录下的文件（不存在）。bundle patch 文件只对 insert 行自己的 name 做
//   「相对 patch 文件锚定」（dsh-app-boot 的 anchorInsertedPluginNames），不会走进
//   preset 行的 config.plugins —— 所以守卫只能用**从 profile 目录可解析的裸说明符**。
//   该包以 link: 依赖注册在 profile package.json，node_modules junction 由
//   scripts/setup-dsh.mjs（或 dsh-super-injector 的 dev_heal_links）维护：
//   不写死任何绝对路径，仓库搬家后重建链接即可。
// 作用：
//  1) 用 tools.restrict 隐藏继承的本地工具。RC2 还要过滤会话自己注册的桌面工具；
//  2) 用 tools.guard 白名单兜底：任何不在允许范围内的工具，执行时一律拒绝。
//  3) 小黑盒 MCP 只放行 12 个精确工具名（namespace xiaoheihe），不开放任意 MCP 前缀。
//
// ⚠️ 第 1 条是铁律 L7 的落点，不是"附注"：仿真会话的 preset 永不包含本地工具。
//    `tools.guard` 只能拒绝**执行**，工具名仍会出现在模型的 schema 里——
//    那既不满足"仿真会话不得拥有本地执行能力"的注册期要求，也会诱导模型去调它。
//    所以本地工具必须同时出现在下面的 restrict 名单里。
import { guardXiaoheiheArguments } from './qq-xiaoheihe-guard.mjs'

export const name = 'qq-tool-restrict'

export const inject = ['tools']

/**
 * 本地执行 / 文件访问 / 进程控制类工具：仿真会话**不得**拥有。
 *
 * 名字**逐个核对过** DSH 0.1.7-rc.2 实际注册的工具名（来源包见每条注释），
 * 不是凭印象列举。教训：本名单初版把 `pwsh_persistent`/`bash_persistent`/
 * `cordis`/`goal_write`/`goal_read` 当成工具名，这五个**根本不存在**——
 * 而 `tools.restrict()` 对未知名字会抛错、被下面的 try/catch 逐个吞掉，
 * 于是坏名字**静默失效**。`test-preset-local-tools.mjs` 现在会把本数组与
 * DSH 真实工具名集合求差，专门防这类拼写假名。
 *
 * 2026-09-27 针对 0.1.7-rc.2 重新对账（不是逐个打补丁）：`dsh-tool-cordis` 仍在，
 * 但 `cordis_define`/`cordis_undefine`/`cordis_run`/`cordis_stop` 四个名字**已被删除**，
 * 现在只注册 `cordis_inspect_list`/`cordis_inspect_query`——旧名字留在名单里
 * 只会换来四条静默失效的 restrict（正是本名单最怕的失败模式），
 * 而新名字能读宿主运行期状态，属于必须隐藏的那一类，所以是**替换**不是删除。
 * 同一轮对账还补上了 0.1.7 新增的两个能力：
 *   - `load_workspace_dependencies`（自带 Python/Node/pnpm 的绝对路径 ⇒ 等于递上执行能力）
 *   - `list_subagent_models`（派生 agent 家族，暴露宿主模型路由配置）
 *
 * 来源包（0.1.7-rc.2）：
 *   dsh-tool-pwsh / -pwsh-persistent   → pwsh（persistent 变体注册的就是 "pwsh"）
 *   dsh-tool-bash / -bash-persistent   → bash（同上）
 *   dsh-tool-fs                        → read / read_image / write / edit
 *   dsh-tool-fs-search                 → glob / grep
 *   dsh-tool-str-replace-editor        → str_replace_editor
 *   dsh-tool-workspace-dependencies    → load_workspace_dependencies
 *                                        （返回内置 Python/Node/pnpm 的绝对路径）
 *   dsh-tool-subagent                  → subagent / subagent_fork / list_subagent_models
 *   dsh-tool-subagent-control          → send_message / interrupt_agent / list_agents
 *   dsh-tool-workflow / -ralph         → workflow / ralph
 *   dsh-tool-jobs                      → job_list / job_output / job_kill
 *   dsh-tool-todo / -skill / -present  → todo_write / skill / present
 *   dsh-tool-goal                      → get_goal / create_goal / update_goal
 *   dsh-tool-cordis                    → cordis_inspect_list / cordis_inspect_query
 *                                        （读宿主运行期状态；0.1.7 已无装载类工具名）
 *   dsh-plugin-guard（web profile bundle）→ dsh_snapshot / dsh_rollback / incident_resolved
 *                                        （读写 package.json/lockfile/patch 并 **spawn pnpm**）
 *   dsh-mode-boost（已装插件，当前未进 bundles）→ dev_mode_set / _status / _subagent
 *                                        （dev_mode_subagent 会派生 agent）
 *
 * ⚠️ 硬证据：2026-08-29 的一次 **qq-chat-v2 仿真会话**记录下来的工具清单里，
 * 除了 MCP 工具就只有 `ask_user_question`、`todo_write`、`dev_mode_*`、
 * `dsh_rollback`、`dsh_snapshot`、`incident_resolved`。也就是说
 * **`dsh_snapshot`/`dsh_rollback` 真的进过仿真会话的 schema**——本名单初版漏了它们。
 *
 * 2026-09-29 针对 DSH 0.2.0-rc.2 重新对账（同样不是逐个打补丁，而是拿安装包重扫）。
 * 对账工具：`node scripts/scan-dsh-tool-names.mjs`（可重复运行；它从已安装的
 * `@deepseek-ai/dsh-*` 里抽真实工具名，与本名单求双向差）。
 * 该轮结论：**旧名字全部还在**（0 个假名，0.1.7 那次替换后没有再次改名），
 * 但 0.2.0 的包里多出 13 个「危险语义」名字是名单没覆盖的，逐条判定如下：
 *
 *   ① 真的会进仿真会话、必须隐藏的（它们在**全局层**，所有 preset 都继承）：
 *      · `list_mcp_resources` / `list_mcp_resource_templates` / `read_mcp_resource`
 *        —— `dsh-base` 的 `mcp-resources` 行**默认启用**（cordis.patch.yml 里没有
 *        disabled），所以每个 QQ 会话都会继承这三个工具。`read_mcp_resource` 的
 *        `server` 参数可以指向**任意已配置的 MCP server**：用户一旦挂了
 *        filesystem 之类的能力型 MCP，QQ 群就通过它拿到了文件读取权。
 *        这正是 L7 要挡的那类越权路径，因此必须从 schema 里隐藏。
 *   ② 会派生 agent / 执行外部代码（当前只在 DSH 自带 preset 里挂载，QQ preset 不挂；
 *      列进来是**回归网**：别的 composition 一旦把它们推进全局层就被挡住）：
 *      · `subagent_codex` / `subagent_claude_code`（Codex / Claude Code 子智能体）
 *      · `spawn_teammate` / `team_task_create|get|list|update`（实验性 Team 模式）
 *   ③ 等于把插件装载权交出去 ⇒ 任意代码执行：
 *      · `plugin_manager`（安装/卸载/启停插件，内部会 spawn pnpm）
 *   ④ 无人值守的自我调度（`dsh-schedule`，0.2.0 起是可选 bundle）：
 *      · `schedule_create` / `schedule_list` / `schedule_edit` / `schedule_view`
 */
const LOCAL_EXECUTION_TOOLS = [
  // shell / 进程
  'pwsh', 'bash',
  // 文件读写
  'read', 'read_image', 'write', 'edit', 'str_replace_editor',
  // 文件检索
  'glob', 'grep',
  // 自带运行时（Python/Node/pnpm 的绝对路径）⇒ 等于把"跑代码"递给模型
  'load_workspace_dependencies',
  // 派生 agent 与编排（都能间接拿到 shell）
  'subagent', 'subagent_fork', 'list_subagent_models',
  'send_message', 'interrupt_agent', 'list_agents',
  'workflow', 'ralph',
  // 插件/cordis 运行期检查：能读宿主状态（0.1.7 起只有这两个名字）
  'cordis_inspect_list', 'cordis_inspect_query',
  // 本机文件 + 进程：plugin-guard 会改写配置并 spawn pnpm
  'dsh_snapshot', 'dsh_rollback', 'incident_resolved',
  // 会话/交付/任务面
  // 注意：`todo_write` 与 `ask_user_question` **故意不在**此名单——它们是下面
  // SAFE_EXACT 允许的无害模型侧工具，两边不能自相矛盾。
  'job_list', 'job_output', 'job_kill', 'skill', 'present',
  'get_goal', 'create_goal', 'update_goal',
  // 0.2.0 新增对账（见上方长注释的 4 类判定）：
  //   ① 全局层默认启用 ⇒ 真的会进仿真会话
  'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
  //   ② 派生 agent / 执行外部代码
  'subagent_codex', 'subagent_claude_code',
  'spawn_teammate', 'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update',
  //   ③ 插件装载权（= 任意代码执行）
  'plugin_manager',
  //   ④ 无人值守的自我调度
  //   ④ 无人值守的自我调度（`dsh-schedule`，0.2.0 起是可选 bundle）
  // 名字以本机 DSH 0.2.2-rc.1 的实测 schema 为准：只有 create/list/edit/view，
  // 0.2.0 时代的 schedule_update / schedule_delete 已被改名，写旧名等于漏挡。
  'schedule_create', 'schedule_list', 'schedule_edit', 'schedule_view',
  // DSH 0.2.1: persistent terminals, workspace/worktree access and session history.
  'terminal_open', 'terminal_send', 'terminal_read', 'terminal_signal', 'terminal_close', 'terminal_list',
  'working_directory', 'create_worktree', 'wait_agent', 'plugin_market',
  'session_search', 'session_event_search', 'session_trace', 'session_event_trace', 'session_event_read',
  // Installed Agent Teams plugin registers these globally, outside the QQ preset.
  'agent_teams_create', 'agent_teams_edit_plan', 'agent_teams_approve',
  'agent_teams_add_member', 'agent_teams_remove_member', 'agent_teams_resume',
  'agent_teams_send_message', 'agent_teams_status', 'agent_teams_update_task',
  'agent_teams_create_task', 'agent_teams_amend_task', 'agent_teams_reassign_task',
  'agent_teams_claim_task', 'agent_teams_delete',
  'ssh_exec', 'ssh_download', 'ssh_upload', 'ssh_tunnel', 'ssh_cluster', 'ssh_list',
  // 已装但当前未进 bundles 的插件（一旦加回就是新口子）
  'dev_mode_set', 'dev_mode_status', 'dev_mode_subagent',
  // ⑤ DSH 0.2.1 对账：本地执行/文件工具改由 **dsh-ops bundle** 以 `ops_*` 名字注册
  //    （旧名 bash/pwsh/read/grep/glob/edit 保留在上面，不删——回归网不拆）。
  //    与旧名的对应关系：
  //      · ops_bash                ← bash / pwsh（dsh-ops/shell 的 publishBashTool；本 profile 实开）
  //      · ops_inspect_local_file  ← read（文本/hex 视图 = 本地文件读取权）
  //      · ops_grep                ← grep（文件内容检索）
  //      · ops_glob                ← glob（路径枚举）
  //      · ops_replace             ← edit / str_replace_editor（批量替换 = 写文件）
  //    实测泄漏依据：0.2.1 的 qq-chat / qq-chat-v2 会话 schema 里出现了 `ops_bash`
  //    （verify-qq-tools.mjs 的 unexpected=["ops_bash"]），旧名单只认 0.2.0 名字就会漏。
  //    注：dsh-ops/background 的 ops_job_* 在本 profile 是 disabled，暂不列入；启用时补。
  'ops_bash', 'ops_inspect_local_file', 'ops_grep', 'ops_glob', 'ops_replace',
]

const KNOWN_DANGEROUS_GLOBAL_TOOLS = [
  // 本地执行面（见上）
  ...LOCAL_EXECUTION_TOOLS,

  // dsh-super-injector / 开发注入器（0.1.7-rc.2 实测注册的全局工具）
  // 说明：这些名字是**运行时**才出现的（注入即注册、卸载即消失），所以只能尽力 restrict；
  // 真正的边界是下面的执行期白名单。
  'dev_build_plugin',
  'dev_clear_routes',
  'dev_fix_patch',
  'dev_heal_links',
  'dev_inject_plugin',
  'dev_injected_list',
  'dev_install_package',
  'dev_plugin_status',
  'dev_release_plugin',
  'dev_reload_package',
  'dev_scaffold_plugin',
  'dev_self_test',
  'dev_stage_add',
  'dev_stage_call',
  'dev_stage_demote',
  'dev_stage_list',
  'dev_stage_promote',
  'dev_uninject_plugin',
]

// 供 test-preset-local-tools.mjs 导入并与 DSH 真实工具名对账，避免两份名单漂移。
// ⚠️ 它的声明在下面（把 DESKTOP_TOOL_NAMES push 进 KNOWN_DANGEROUS_GLOBAL_TOOLS 之后）——
// 2026-11-28 Codex 审查发现：原先在这里取快照，`Object.freeze([...])` 是浅拷贝，
// 后面 push 进去的 9 个桌面名不会反映到这份导出上 ⇒ 导出名单缺 9 项，
// 而测试正是靠它与真实限制集合对账的（那个对账于是形同虚设）。
// 现在挪到 push 之后取值：仍是同一个 export const 数组 API，不改成 getter、不改导入方。

// Older/optional bundles are not shipped in every desktop build. Keep their
// restrictions for existing installs, but don't label absence as a spelling error.
//
// 2026-10-23：`ops_*` 五个名字也在这里登记为 optional。原因不是"可能不存在"，
// 而是 dsh-ops 用**动态字符串**注册它们（`FILE_TOOLS.map(name => \`ops_${name}\`)`、
// shell 的 publishBashTool），scripts/dsh-tool-names.mjs 的静态抽取（defineTool /
// toolName / patch toolName）看不到这些名字——若不放这里，
// test-preset-local-tools.mjs 的"拼错假名"断言会把真实存在的探针误报成假名。
// dsh-ops 本身是第三方可选 bundle（profile package.json 的 link/依赖），符合本名单语义。
export const OPTIONAL_RESTRICTED_TOOL_NAMES = Object.freeze([
  'dsh_snapshot', 'dsh_rollback', 'incident_resolved', 'subagent_codex', 'subagent_claude_code',
  'ops_bash', 'ops_inspect_local_file', 'ops_grep', 'ops_glob', 'ops_replace',
  // 2026-11-18 对账：`spawn_teammate` 进 optional，**不是删掉**。判断依据（都不是猜的）：
  //   · 它确实**不是任何已安装包里注册的工具** —— 在 app.asar（209 MB）里搜全部四种声明形状
  //     （`name: \`spawn_teammate\`` / `name:` 单双引号 / `toolName:` / `defineTool({name:`）
  //     命中数全是 0；`@deepseek-ai/dsh-tool-agent-team` 只注册 team_task_create/get/list/update
  //     四个（其源码自己写着 “create teammates with a subagent tool”，功能已并到 subagent）。
  //   · 但它**不是拼错的假名**：同一次搜索里它在 asar 中出现 16 次，且形态是**真工具才会有的**
  //     UI 契约 —— `dsh-client-ui-tool` 的 `tool.title.spawnTeammate` 标题映射、
  //     `tool.call.toolview` 的 DetailsRow 渲染器（还会解析 `json.member` 输出），
  //     `AGENT_TOOLS` 图标集合；第三方插件 dsh-purge 的红队 preset 也把它当 Agent Teams 的真名对待。
  //     UI 层不会给一个从未存在过的名字写标题和输出解析器。
  //   · git 历史：它只在本仓 e43186a（v0.2.0 对账）一次性引入，作为「回归网」名字，
  //     从未被观察到真实注册 —— 所以既不能断言它存在，也不该断言它是错字。
  // 结论：走 optional。别的 DSH 构建 / 别的 Agent Teams 插件一旦注册它，这条限制**照常生效**；
  // 当前构建里它缺席时，不再被误报成「拼错假名」。删掉才是错的：那会拆掉真名出现时的回归网。
  'spawn_teammate',
  // 2026-11-28：桌面 9 个裸名进 optional，**不是删掉**。
  //
  // 背景：这一轮把 DESKTOP_TOOL_NAMES 并进了 KNOWN_DANGEROUS_GLOBAL_TOOLS（老宿主兜底名单）。
  // 而 dsh-click 已从本机卸载 ⇒ 这 9 个名字在当前部署里**没有任何包注册** ⇒
  // `tools.restrict()` 对它们会抛错、被守卫的 try/catch 逐个吞掉。
  //
  // 为什么这不是问题：工具不存在时本来就无需隐藏它，抛错被吞掉正好是「无事可做」。
  // 为什么要留在名单里：dsh-click 一旦被重新安装（或换用别的桌面插件注册同名工具），
  // 这条限制**立刻生效**——那正是我们要的回归网。删掉才是错的。
  //
  // 判据（与上面 spawn_teammate 同一条）：它不在当前构建的工具包里，属于「可能不存在的
  // 可选能力」，而不是「拼错的假名」。
  ...['screen_shot', 'screen_read', 'screen_find', 'click', 'type', 'scroll', 'key', 'app_list', 'app_launch'],
])

// 执行期白名单：不在这些范围内的工具一律拒绝。
//
// ⚠️ 前缀必须是**命名空间下的真实工具前缀**，不是命名空间本身。
// 2026-11-28 收窄（Codex 审查发现的结构洞）：原先三条前缀分别是
// 'mcp__snowluma__' / 'mcp__snowluma-host__' / 'mcp__web-search-safe__' ——
// 等于「这三个 MCP 服务以后挂出来的任何工具都自动放行」。于是
// mcp__snowluma__app_launch / mcp__snowluma-host__app_launch / mcp__snowluma__click
// 这类名字能绕过桌面工具禁令（DESKTOP_EXACT 恒为空本来就是要一件都不给）。
//
// 当前**不可利用**（已核对：三个服务实际注册的工具都不含这类名字），但结构是洞：
// snowluma 只要以后新增一个危险工具，就会被前缀自动塞进仿真会话的 schema，没人再复核。
//
// 收窄依据（逐条实测，不是猜的）：
//   · snowluma      → Basic 和已启用的可选模块各自发布工具。
//                     已审核的名称均以 qq_ 开头（qq_send_message / qq_tieba_read /
//                     qq_diary_* / qq_memory_* …）。仓库内全量搜索 mcp__snowluma__<x>，
//                     非 qq_ 前缀的命中只有测试/文档里的反例名。
//                     ⇒ 收窄为 'mcp__snowluma__qq_'。qq_ 本身就是这个服务的工具命名约定，
//                     它是「命名空间内再一层」的边界，而不是任意字符串。
//   · snowluma-host → 只有 snowluma_status 一个工具，**所以这里不用前缀、用精确名**
//                     （见下方 SAFE_EXACT 里的 mcp__snowluma-host__snowluma_status）。
//                     为什么不照搬 'mcp__snowluma-host__snowluma_'：这个命名空间历史上
//                     恰好装过 start_snowluma / stop_snowluma（spawn launcher.bat / taskkill，
//                     已移除，见 src/mcp-host-server.js:9）。前缀会把它将来「加回来」时
//                     静默放行 —— 而那正是本文件最不想自动放行的一类能力（进程控制）。
//                     精确名 + 一个工具，成本几乎为零，收益是这一类回归不可能静默通过。
//   · web-search-safe → web_fetch / web_search 两个，同属「取网页正文」能力类。
//                     ⇒ 收窄为 'mcp__web-search-safe__web_'：将来加 web_fetch_batch 之类
//                     同能力工具可自动跟上，而任意新命名空间前缀仍被拒。
// 代价（明确接受）：snowluma 若新增**不以 qq_ 开头**的工具，会被静默挡掉。
// 这是本文件一贯的 fail-closed 口径 —— 挡掉的后果是「模型说没有这个工具」，
// 而放过的后果是「群聊里能执行任意命令」，两者不对称。
// ── 危险逻辑名：**不管挂哪个前缀**，一律拒绝 ────────────────────────────────────
//
// 为什么光收窄前缀不够（2026-11-28 实测，w-verify 复现）：
//   'mcp__snowluma__' → 'mcp__snowluma__qq_' 只是把洞推后一格 ——
//   实测 mcp__snowluma__qq_app_launch / mcp__web-search-safe__web_click 这类
//   「前缀 + 命名空间约定 + 危险名」的拼接形态**仍然 18/45 全部放行**。
// 前缀匹配永远能被「更长的假名」满足；唯一可靠的判据是**名字本身的语义**。
// 所以这里先剥掉 MCP 命名空间与各服务自己的命名约定，再看剩下的逻辑名是不是危险动作。
//
// 判据顺序（在 allowed() 里）：**危险逻辑名 → 精确名白名单**。只有两段，**没有前缀层**
// （命名空间级前缀放行已于 2026-11-28 全部退役）。危险名排最前，任何写法都覆盖不了它。
// ⚠️ 如果你读到的旧注释还说「三段：…→ 前缀」，那是过期描述：前缀层已经不存在了，
// 不是「还留着但排在后面」。
//
// 现在这 9 个名字在 DSH 里是**裸名全局工具**（dsh-click），并不真的出现在 MCP 命名空间下；
// 这条仍然必要：它防的是「某天有人把它们包进某个 MCP 服务」这种回归 —— 那时前缀会
// 自动放行，而本表不会。
const DESKTOP_TOOL_NAMES = Object.freeze([
  'screen_shot', 'screen_read', 'screen_find',
  'click', 'type', 'scroll', 'key',
  'app_list', 'app_launch',
])
// 各 MCP 服务自己的工具命名约定**词干**（命名空间内再一层）。剥掉它们才算「逻辑名」。
// 注意这里存的是**词干**不是前缀字面量：分隔符可以是 _ 也可以是 -，而且可能叠多层。
// t19 教训：t18 把这里写成带下划线的字面量 ['qq_','web_','snowluma_'] 并用 startsWith 匹配，
// 于是「内层前缀自身用连字符」写成 qq- 时剥不掉 ——
//   mcp__snowluma__qq_qq-app_launch → 剥命名空间 → qq_qq-app_launch → 剥 qq_ → qq-app_launch
//   → 'qq-app_launch'.startsWith('qq_') === false ⇒ 停在 qqapplaunch ≠ applaunch ⇒ 漏。
// 现在由 INNER_PREFIX_RE 统一处理分隔符，词表只回答「哪些词算约定前缀」。
const NAMESPACE_INNER_PREFIX_WORDS = Object.freeze(['qq', 'web', 'snowluma'])
// 词干后面必须跟「分隔符」或「直接跟字母」二选一：
//   · [_-]+        —— 一个或多个 _ / -（t19 修的连字符形态，qq-app_launch）；
//   · (?=[a-z])    —— **前瞻**，不消耗字符（t20 修的无分隔符粘连，webscreen_shot）。
// 为什么前瞻而不是直接吃掉首字母：吃掉会把 screen_shot 变成 creen_shot，反而漏。
// t20 教训（captain 独立探针实测）：只有 [_-]+ 时，「词干与工具名直接粘连」剥不掉 ——
//   mcp__snowluma__qq_webscreen_shot → 剥命名空间 → qq_webscreen_shot → 剥 qq_ →
//   webscreen_shot → 正则要求有分隔符 ⇒ 不匹配 ⇒ 停住 ⇒ key 'webscreenshot' ≠ 'screenshot' ⇒ 漏。
//
// 激进剥壳为什么安全：logicalToolName() **只用于危险名等值判定**，不用于白名单放行
// （白名单走原始 name 的**精确名匹配**，前缀层已退役）。唯一风险是「把真实工具误判成危险名」，
// 由 D 组 60 个真实工具的全量断言兜住。
//
// ⚠️ 停止判据（t20 定案，写在这里以免下一个人继续无限追）：
//   剥壳在以下五维上已穷尽 ——
//     ① 命名空间（mcp__<server>__，server 允许连字符）
//     ② 层数（0~N 层，do-while 循环到不再变化）
//     ③ 大小写（先 toLowerCase 归一）
//     ④ 分隔符（_ / - / 多个 / **无**）
//     ⑤ 前导下划线 / 连字符残留
//   今后若还能构造出泄漏，必须**同时证明「该形态是服务端可能真实注册的」**才值得再修
//   （判据：45 个真实声明里存在类似形态，或同类命名在其他 MCP 中被观察到）。
//   纯粹为击败正则而构造的名字（零宽字符 U+200B、Unicode 同形字如 'сlick' 用西里尔 с 等）
//   记为**已知理论边界**，不再投入 —— 它们要生效得先让服务端真的用它注册工具。
const INNER_PREFIX_RE = new RegExp('^(?:' + NAMESPACE_INNER_PREFIX_WORDS.join('|') + ')(?:[_-]+|(?=[a-z]))')
// 危险名的归一化键集合（去掉分隔符 + 小写）：判断用 DENY_KEY 而不是裸名等值，
// 这样 app_launch / app-launch / app__launch / APP_LAUNCH 都命中同一格。
const DENY_ALWAYS_BARE = new Set(DESKTOP_TOOL_NAMES)
const DENY_ALWAYS_KEY = new Set(DESKTOP_TOOL_NAMES.map((n) => n.replace(/[^a-z0-9]/g, '')))

// S3（t24）：把桌面 9 个裸名也并进**老宿主**的 restrict 兜底名单（KNOWN_DANGEROUS_GLOBAL_TOOLS）。
// 为什么必须在这里补而不能写进那个数组字面量：ESM 没有提升，数组在 :161 求值时
// DESKTOP_TOOL_NAMES（:275）还在 TDZ 里。所以改为在其定义之后原地 push ——
// 仍是同一个 list 实例，apply() 里 `for (const name of KNOWN_DANGEROUS_GLOBAL_TOOLS)` 照常遍历到。
// 为什么需要：以前只有「有 registry view」那条路径会 restrict 它们（因为 allowed() 返回 false）；
// 老宿主走 else 分支、只 restrict 那个名单，于是桌面工具在**那种环境里仍留在 schema**。
// 本文件开头写着「必须同时出现在 restrict 名单里」，桌面工具不该是例外。
for (const toolName of DESKTOP_TOOL_NAMES) KNOWN_DANGEROUS_GLOBAL_TOOLS.push(toolName)

/**
 * 老宿主（无 registry view）实际会 restrict 的完整名单 —— **快照必须在这里取**。
 *
 * 为什么不能在上面（KNOWN_DANGEROUS_GLOBAL_TOOLS 字面量之后）立刻取：
 * 那时桌面 9 个还没 push 进来，`Object.freeze([...])` 是浅拷贝，之后 push 不会反映过去。
 * 症状很隐蔽：apply() 里的 `for (const name of KNOWN_DANGEROUS_GLOBAL_TOOLS)` 照常遍历到 9 项
 * （因为它读的是原数组），但导出给测试对账的这份快照少 9 项 ⇒ 「导出名单与真实限制集合一致」
 * 这个契约是假的，而测试恰恰依赖它对账（对账永远是瞎的）。
 *
 * 保持 export const 数组 API（不改成 getter / 不改 export let）：调用方按值导入即可，
 * 名单在模块求值时就已定型，没有运行期动态变更的需求。
 */
export const RESTRICTED_TOOL_NAMES = Object.freeze([...KNOWN_DANGEROUS_GLOBAL_TOOLS])

/**
 * 把一个工具名剥成「逻辑名」，用于危险名判定。
 *
 * 2026-11-28 第二轮（w-verify 独立验证发现的残余绕过）：第一版**只剥一层**，于是
 *   mcp__snowluma__qq_qq_app_launch      → 剥一层后剩 qq_app_launch（≠ app_launch）⇒ 放行
 *   mcp__web-search-safe__web_web_click  → 剥一层后剩 web_click（≠ click）⇒ 放行
 * 前缀匹配天生能被「再叠一层」满足，所以剥壳必须**穷尽**，不能只剥一次。
 *
 * 现在的规则（顺序无关，循环到不再变化为止）：
 *   1) 先统一小写 —— 旧版大小写敏感，qq_App_Launch / qq_APP_LAUNCH 都能过；
 *   2) 反复剥 MCP 命名空间 mcp__<server>__（不止一层：mcp__a__mcp__b__x）；
 *   3) 反复剥各服务的命名约定前缀 qq_ / web_ / snowluma_（不止一层）；
 *   4) 顺带剥剥剩下的前导下划线（mcp__snowluma__qq__app_launch 这种双下划线残留）。
 * 最后再与 DESKTOP_TOOL_NAMES 做**去分隔符后的等值比较**（见 normalizeToolKey），
 * 这样 app_launch / app-launch / app__launch / appLaunch 都归一到同一个键。
 *
 * 为什么不直接「包含危险动词就算危险」（更严的做法）：会误伤真实工具名。
 * 例如将来某个服务注册 content_type，按「包含 type」判就会挡掉一个正常工具 ——
 * 那是 blocker 级误伤。等值比较的误伤面为零，而穷尽剥壳已经把「叠前缀」这条路走死。
 */
function logicalToolName(name) {
  let current = String(name ?? '').toLowerCase()
  let previous
  do {
    previous = current
    // ① 剥 MCP 命名空间（mcp__<server>__<tool>）；server 段允许连字符（web-search-safe）。
    const ns = /^mcp__[a-z0-9-]+__([\s\S]+)$/.exec(current)
    if (ns) current = ns[1]
    // ② 剥一层命名约定前缀。分隔符 _ 和 - 都算（一个或多个），多层的由外层 do-while 继续剥。
    //    必须用正则而不是 startsWith('qq_')：后者只认下划线，'qq-app_launch' 剥不掉。
    const inner = INNER_PREFIX_RE.exec(current)
    if (inner && current.length > inner[0].length) current = current.slice(inner[0].length)
    // ③ 剥残留的前导分隔符（叠前缀后常见：qq__app_launch → _app_launch → app_launch）。
    while (current.startsWith('_') || current.startsWith('-')) current = current.slice(1)
  } while (current !== previous)
  return current
}

/**
 * 危险名的归一化键：去掉所有非字母数字并小写。
 * app_launch / app-launch / app__launch / App-Launch → applau nch（同一个键）。
 * 只用于「等值」判定，不做包含匹配 —— 包含匹配会误伤 content_type 这类真实工具。
 */
function normalizeToolKey(name) {
  return String(name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

// ── snowluma 工具白名单：**独立审核并固定**的精确名 ────────────────────────
//
// 为什么从前缀放行改成精确枚举（Codex 审查，2026-11-28）：
//   前缀 'mcp__snowluma__qq_' 等价于「这个服务以后挂出来的任何 qq_* 工具都自动放行」。
//   实测反例：mcp__snowluma__qq_execute_command / qq_run_command / qq_shell / qq_spawn /
//   qq_write_file / qq_read_file / qq_eval / qq_download / qq_upload / qq_http_request
//   —— 这些名字现实中不存在，但**不在黑名单里不等于安全**：前缀会把它们放进来。
//   前四轮我们做的都是「把已知 9 个危险名的写法穷尽」，能力级白名单这一层根本没建。
//
// ⚠️ 为什么是**写死常量**而不是运行时从 src/mcp-snowluma-safe.js 抽取（重要）：
//   Codex 的原话：「精确名称必须是独立审核并固定的允许集，**不能在运行时从服务自身
//   自动信任**」。运行时抽取 = 让服务自己声明自己可以被信任：上游一旦被投毒、
//   或某个依赖更新往 mcp-snowluma-safe.js 里加了 qq_execute_command，守卫会自动把它
//   加进白名单 —— 安全问题变成「自动信任」，比黑名单更糟。
//   生成式（脚本产出 + --check）同理：只要还能「一键重新生成」，投毒后跑一次就自愈。
//   所以：**允许集写死在这里，任何变化都必须过人眼**。
//
// 与源码的一致性由测试守护（scripts/test-preset-local-tools.mjs 的「分歧检测」）：
//   测试从 src/mcp-snowluma-safe.js 抽实际声明的名字，与本常量排序比对；不一致就红。
//   三种情况都会被逮住，且都需要人工决定：
//     · 上游新增工具     → 红 → 人工决定「加进白名单」还是「不加」
//     · 上游删除/改名     → 红 → 人工同步
//     · 供应链投毒       → 红 → 人工发现「为什么突然多了个 qq_execute_command」
//   **不允许自动同步**。测试是审计工具，可以读源码；守卫是运行时，只认这份常量。
//
// ⚠️ 边界（Codex 提醒，必须写明）：**本白名单只约束工具名集合，不约束工具行为**。
//   这里仅核对精确名称。工具行为需要单独审核。例如 qq_send_image 若哪天
//   参数扩权到能读任意本地文件，名字没变、白名单照样放行 —— 那类风险需要**独立的行为审计**
//   （参数 schema、调用链、端点实现），不在本文件的职责范围内。
//   同理，同名实现被替换（供应链投毒改的是函数体而非名字）也不会被名称名单阻止。
//
// 名单来源：src/mcp-snowluma-safe.js 的 45 处 server.tool('qq_…')，2026-11-28 人工逐条核对
// （全部是 QQ 桥接动作：发消息/读消息/贴吧/日记/记忆/黑话/表情/唤醒配置，无一条是
// 本地执行、文件读写、进程控制或网络请求）。
export const SNOWLUMA_TOOL_NAMES = Object.freeze([
  // SuperMemory 启用时注册接管、接管查询、特殊记忆和主动交叉读取，由桥接核实会话权限。
  'qq_check_takeover',
  'qq_collect_sticker',
  'qq_diary_delete',
  'qq_diary_edit',
  'qq_diary_read',
  'qq_diary_write',
  'qq_get_active_members',
  'qq_get_forward_msg',
  'qq_get_group_history',
  'qq_get_group_members',
  'qq_get_message_detail',
  'qq_get_message_images',
  'qq_get_my_recent_messages',
  'qq_get_prompt',
  'qq_get_recent_messages',
  'qq_get_self_image',
  'qq_get_sticker_image',
  'qq_get_unread_messages',
  'qq_list_groups',
  'qq_list_stickers',
  'qq_list_voices',
  'qq_mark_read',
  'qq_memory_append',
  'qq_memory_clear',
  'qq_memory_query',
  'qq_memory_remove',
  'qq_reply',
  'qq_report_feedback',
  'qq_send_burst',
  'qq_send_group_message',
  'qq_send_image',
  'qq_send_message',
  'qq_send_poke',
  'qq_send_private_message',
  'qq_send_sticker',
  'qq_send_voice',
  'qq_set_sticker_remark',
  'qq_set_wake_config',
  'qq_slang_query',
  'qq_slang_submit',
  'qq_social_state',
  'qq_status',
  'qq_sticker_note',
  'qq_supermemory_cross_read',
  'qq_supermemory_special',
  'qq_takeover',
  'qq_tieba_list',
  'qq_tieba_read',
  'qq_wait_for_messages',
])
const SNOWLUMA_EXACT = new Set(SNOWLUMA_TOOL_NAMES.map((tool) => `mcp__snowluma__${tool}`))

// ── web-search-safe 工具白名单：**2 个精确名**（同一轮改的，理由同 snowluma）─────────
// 实测反例：mcp__web-search-safe__web_execute_command / web_shell / web_write_file /
// web_download 在旧前缀 'mcp__web-search-safe__web_' 下**全部 ALLOWED** —— 与 snowluma 同一类洞。
// 只有 2 个真实工具，改精确名的成本几乎为零，所以本轮一并做掉（captain 裁定）。
// 它们都是只读抓取（SSRF 由 src/safe-fetch.js 在实现层挡）。
export const WEB_SEARCH_TOOL_NAMES = Object.freeze(['web_fetch', 'web_search'])
const WEB_SEARCH_EXACT = new Set(WEB_SEARCH_TOOL_NAMES.map((tool) => `mcp__web-search-safe__${tool}`))

// ── Reminders 可选模块精确白名单（挂载在 web-search-safe，模块关闭时不注册，保留无害）──
export const REMINDERS_TOOL_NAMES = Object.freeze(['qq_reminder_set', 'qq_reminder_list', 'qq_reminder_cancel'])
const REMINDERS_EXACT = new Set(REMINDERS_TOOL_NAMES.map((tool) => `mcp__web-search-safe__${tool}`))

// ⚠️ 已**没有**任何命名空间级前缀放行（SAFE_PREFIXES 退役）。
// 为什么彻底不留一条：只要存在「前缀 → 整段放行」，就存在「服务以后新增的能力自动进来」；
// 前四轮都在修「已知名字的写法穷尽」，那一层留着就等于洞还开着。
// 现在三个 MCP 命名空间全是精确名：xiaoheihe 12 / snowluma 45 / web-search-safe 2。

// ── 小黑盒（Xiaoheihe）MCP：namespace 固定 xiaoheihe，白名单精确到 12 个工具名 ──────
//
// 为什么是**逐名精确白名单**，而不是一个 MCP 前缀：
// （注：snowluma / web-search-safe 曾经也是前缀放行，2026-11-28 已全部改成精确名——
//  本条理由当时只写给了小黑盒，现在对三个命名空间同样成立。）
//   1) 需求是「12 个工具」，不是「小黑盒命名空间下的一切」；前缀放行等于把该服务以后
//      新增/改名出来的任何能力（账号、上传、删除……）自动塞进仿真会话的 schema，
//      而没有人再复核一次。
//   2) namespace 由 profile 的 mcp-xiaoheihe 行（@deepseek-ai/dsh-mcp-client）固定为
//      xiaoheihe，模型 schema 里的工具名 = mcp__xiaoheihe__<上游工具名>；这里逐个列名，
//      未知同前缀名字（例如 mcp__xiaoheihe__delete_post）在注册期被隐藏、执行期被拒绝。
//   3) 本守卫不依赖 MCP 是否安装：名单只是「允许集合」；MCP 未安装时这些名字不存在，
//      restrict 也不会拿它们去 deny，因此不会出现「未安装 MCP 就报工具不存在」的启动噪音。
// 2026-10-23 与已部署服务（XiaoheiheMcpServer.Http v2.0.0，本地 127.0.0.1:19489 根 URL）
// 的 tools/list 对齐；上游新增/改名时必须同时改这里与 scripts/test-xiaoheihe-preset.mjs。
export const XIAOHEIHE_TOOL_NAMES = Object.freeze([
  'check_login_status', 'interactive_login', 'get_login_qr_code', 'get_user_profile',
  'get_home_content', 'search_content', 'get_post_detail',
  'publish_content', 'publish_article', 'publish_video',
  'post_comment', 'reply_comment',
])

/** 命名空间 + 原工具名：模型工具清单里的完整工具名（固定前缀，不接受裸名/其它前缀）。 */
const XIAOHEIHE_EXACT = new Set(XIAOHEIHE_TOOL_NAMES.map((tool) => `mcp__xiaoheihe__${tool}`))

// 无害模型侧工具：ask_user_question 用于把问题转给管理员/用户，
// todo_write 仅维护任务列表。若后续 preset 不再挂载这些工具，保留无害。
//
// 2026-10-08 追加贴吧只读工具（桥接侧 /api/socialV2/tieba/bar 与 /api/socialV2/tieba/thread，
// MCP 注册在 snowluma-safe）：它们在模型 schema 里的实际名字是
// `mcp__snowluma__qq_tieba_list` / `mcp__snowluma__qq_tieba_read`，
// 本来就被 snowluma 的精确名白名单覆盖；这里再按逻辑名显式列一份，
// 一是让"放行了哪些 QQ 工具"在守卫里能一眼看全（不必靠前缀反推），
// 二是万一它们哪天改由 preset 自己注册成 scoped 工具（裸名，如 todo_write），
// 也不会被这条 fail-closed 白名单误拒。两个名字都是只读查询，无需额外收紧。
//
// 2026-10-08 再追加发图片工具 `qq_send_image`（桥接侧 /api/socialV2/send-image，MCP 注册在
// snowluma-safe，schema 名 `mcp__snowluma__qq_send_image`，同样已被 SNOWLUMA_TOOL_NAMES 覆盖）。
// 为什么是**执行期放行名单（SAFE_EXACT）**而不是 restrict/隐藏名单：它是一个正常的 QQ 动作，
// 仿真会话本来就该能用；真正的边界在另一端——图床白名单（只允许贴吧图床）、单张 ≤4MiB、
// 目标会话白名单与发送频率上限，全部由桥接在执行时把关。把它加进 restrict 名单会让
// 「模型会发图」这件事的守卫与实现自相矛盾（同 ask_user_question / todo_write 的口径）。
//
// 2026-10-25 再追加 Fish Diary 的 4 个日记工具：qq_diary_read / qq_diary_edit /
// qq_diary_write / qq_diary_delete（桥接侧 /api/socialV2/diary/*，MCP 注册在
// snowluma-safe，schema 名 `mcp__snowluma__qq_diary_*`，本来就被
// SNOWLUMA_TOOL_NAMES 覆盖）。这里仍按逻辑名显式列一份，理由同上：一眼看全
// 「放行了哪些 QQ 工具」，且万一它们改由 preset 注册成裸名也不会被误拒。
// 为什么是执行期放行名单（SAFE_EXACT）而不是 restrict/隐藏名单：写日记是仿真会话
// 本来就该有的正常动作；真正的边界在桥接与存储层——每文件每北京自然日 10 次写、
// 单次 1MB / 单文件 10MB、覆盖/编辑/删除前自动备份（保留最近 10 份）。
// 隐私侧已知风险（群聊里 read 会让该群上下文看到私密日记）由预设提示词自律，
// 用户已裁定不加硬闸；本条注释只是记录口径，不改变白名单语义（仍 fail-closed）。
const SAFE_EXACT = new Set([
  'ask_user_question',
  'todo_write',
  // snowluma-host 命名空间下的唯一工具（见上方 SNOWLUMA_TOOL_NAMES 的说明）。
  // 用精确名而不是前缀：这个命名空间历史上装过 start_snowluma / stop_snowluma，
  // 前缀会把「加回来」这件事静默放行，而进程控制是 QQ 会话绝不该有的能力。
  'mcp__snowluma-host__snowluma_status',
  'qq_tieba_list',
  'qq_tieba_read',
  'qq_send_image',
  'qq_diary_read',
  'qq_diary_edit',
  'qq_diary_write',
  'qq_diary_delete',
])

// ── 桌面操作（dsh-click 0.3.27 的 9 个裸名工具）：**一个都不放行** ────────────────
//
// 这个小标题以前写的是「9 个工具名逐条放行」，与下面「⚠️ 这个集合故意为空」
// 直接自相矛盾 —— 读注释的人会以为桌面工具是放行的，从而不去查真正的拒绝点。
// 现在的真相（两处，缺一不可）：
//   ① 本集合 DESKTOP_EXACT 恒为空 —— 一个桌面工具都不在「精确放行」名单里；
//   ② 更关键的是 DENY_ALWAYS_BARE / DESKTOP_TOOL_NAMES（见文件上方的危险名区块）：
//      这 9 个**逻辑名**是拒绝优先的，任何 MCP 前缀都盖不过它。
// 也就是说：即使将来某个 MCP 服务把它们包成 mcp__x__app_launch，也照样被拒。
//
// 为什么是逐名而不是加前缀：dsh-click 注册的是**裸名全局工具**
// （screen_shot / screen_read / screen_find / click / type / scroll / key /
// app_list / app_launch），没有 namespace 前缀可用，只能按名放行。
//
// ⚠️ 这个集合**故意为空**：QQ 会话不给任何桌面操作能力。
//
// 为什么整个关掉（2026-11-28 定案）：
//   1. 这 9 个工具能真改机器状态 —— click/type/scroll/key/app_launch 都会动
//      鼠标键盘、拉进程；其中 **app_launch 接受完整可执行路径 + 参数**
//      （dsh-click-helper.ps1 对含 \ / .exe 的 name 直接 Start-Process），
//      等价于任意命令执行，与 RULES 第 1 条「agent 执行不了命令」直接冲突。
//   2. 唯一想过要拦住它的地方是 persona 第 18 条「只在管理员私聊里」那段
//      提示词 —— 但**代码层零拦截**：本文件的 guard 只看工具名不看会话，
//      而 reserved2 下 owner 私聊与群聊用的是同一个 qq-chat-v2 preset，
//      按会话区分做不到。于是 3 个白名单群里任何人说一句就能触达。
//   3. 本该兜底的审批闸也是关的（profile 的 requireApproval:false —— QQ 会话
//      没有审批 UI，开着会挂住等一个永远没人点的弹窗）。
//
// ⚠️ 想让 AI 操作电脑，**唯一**的办法是把 @local/dsh-computer-use 加回
// dsh.profile.bundles —— 桌面工具是 **profile 级**能力，与 preset / 会话 / 模式都无关。
// 这一点曾经在这里写错（说「走 closed-agent 就行」）：closed-agent 用的是**同一个 DSH 实例、
// 同一个 profile**，所以它同样没有这些工具。实测四个 profile（acp/desktop/headless/web）
// 的 bundles 全都不含 @local/dsh-computer-use ⇒ 切 closed-agent 不会带来任何桌面能力。
// 加回 profile 是全局决定（会让**所有**会话都有桌面工具），请先读 RULES.md 再动。
//
// 留空而不是删掉常量，是为了让「这台机器上的 QQ 会话有没有手的权限」这个问题
// 在这里就能一眼回答；将来若要按会话精细放行，也应该先补会话级门禁，
// 而不是把这个 Set 填回去。
const DESKTOP_EXACT = new Set([])

// ── QQ 空间（qzone-safe 插件）：**只放行 3 个只读工具** ──────────────────────────
//
// 为什么需要这一集：qzone-safe 的来源账本只接受 origin 'qq-inbound'
// （qzone-origin-ledger-offline.mjs:83 的闭集），即「这条工具调用必须来自一条
// 真实到达的 QQ 消息」。而 QQ 会话的 preset 走本文件的硬边界，不给任何未列名工具。
// 两者叠加的结果是：唯一合法的来源场景，恰好被挡在工具清单之外 —— 功能无法使用。
//
// 为什么只放读、不放写：
//   · 写工具（qzone_publish / qzone_comment / qzone_reply / qzone_like）即使放进
//     QQ 会话也发不出去：bridge 的 POST /api/qzone/onebot 对写动作一律 403
//     （write-channel-not-wired），且 cfg.qzone.writeAdmit.enabled 是 false。
//     但「发不出去」不等于「可以放进来」——放进来只会让模型反复尝试、浪费回合。
//   · 读工具是只读取数，风险与 qq_tieba_read 同档。
//
// qzone_diagnose 也在内：只读诊断（不访问平台、不写存储），出问题时 QQ 会话
// 能自己说清插件处于什么状态。
//
// 单独成集便于整体关掉（清空即可），也便于一眼看出「这台机器的 QQ 会话
// 现在能不能读空间」。
// ⚠️ `qzone_read_comments` WAS ABSENT AND IS BACK (t44). It had been removed because the gate
// demanded `exceptionReads.fetchCommentPage` — an adapter no host injects — so every call ended at
// `tool-not-wired` and the model wasted a turn. Advertising a tool that can only answer "not
// implemented" is worse than not advertising it.
//
// What changed: `plain-comments` (36bb523) reads a post's comments through the ORDINARY bound
// transport, deriving its scope from the trusted binding instead of from a host adapter, and
// t43 wired the `get_qzone_msg_detail` method that read needs. It is verified end-to-end against
// the live platform (4 comments returned for a real tid), so the tool can answer again.
//
// The REPLY-EVIDENCE path (`own-new-comment`) is unaffected: it still needs `fetchCommentPage` and
// still refuses inside the reader when the host has none. That is a scope-level fact, not a
// tool-level one — which is why the tool stays listed.
const QZONE_READ_ONLY_EXACT = new Set([
  'qzone_read_posts',
  'qzone_read_comments',
  'qzone_diagnose',
])

// ── QQ 空间写工具：用户裁定「给他完全的写权限和读权限」 ──────────────────────────
//
// 之前在只读集里明确排除写工具，理由是「放进来也发不出去，只会让模型反复尝试」。
// 那条理由现在不成立了：端点已放行写动作（每次都要一枚一次性许可），写链的
// 每日额度 / 最小间隔（发说说 2h、评论 3min）/ 同帖点赞去重 全部在位。
//
// 单独成集，便于需要时整体回收写权限而不用碰只读那一份。
const QZONE_WRITE_EXACT = new Set([
  'qzone_publish',
  'qzone_comment',
  'qzone_reply',
  'qzone_like',
])

// RC2 的 CUA 提供程序在每个 Agent 自己的作用域 include()，晚于继承过滤。
// 只在 QQ 预设过滤该入口。保留 DSH 的实时查询以及 ToolStep 使用的定义对象身份。
const CUA_PROGRAM = 'cua_run_code';
function qqToolView(root) {
  let source;
  return {
    register() { throw new Error('Register QQ tools through ctx.tools.register()'); },
    include(registry) {
      if (source) throw new Error('QQ tool view already has a source');
      source = registry;
      return () => { if (source === registry) source = undefined; };
    },
    get(name, scope) {
      if (name === CUA_PROGRAM || root?.ready === false) return undefined;
      if (root?.program) return name === root.program.name ? root.program : undefined;
      return source?.get(name, scope);
    },
    getAll(scope) {
      if (root?.ready === false) return [];
      if (root?.program) return [root.program];
      return source?.getAll(scope).filter(tool => tool.name !== CUA_PROGRAM) ?? [];
    },
  };
}

// RC2 的可选 PTC 模式把绑定写进 tools:sdk 的两个类型表。只处理该工具的顶层成员，
// 不替换用户文本、其他工具的同名参数或普通会话的提示。默认原生模式没有这个段。
function withoutCuaBinding(text) {
  if (!text.includes(CUA_PROGRAM)) return text;
  return text.replace(/^interface Tool(?:Args|Output)Map \{\n[\s\S]*?^\}/gm, block => {
    const lines = block.split('\n');
    const member = lines.findIndex(line => line.startsWith('  ' + CUA_PROGRAM + ':'));
    if (member < 1) return block;
    const start = lines[member - 1].startsWith('  /**') ? member - 1 : member;
    let end = member + 1;
    while (lines[end]?.startsWith('    ') || lines[end]?.startsWith('  }')) end++;
    lines.splice(start, end - start);
    return lines.join(lines.length === 2 ? '' : '\n');
  });
}

function installQqToolView(ctx, restricted, root) {
  if (typeof ctx.tools.setRoot !== 'function' || typeof ctx.tools.setHosts !== 'function'
      || typeof ctx.tools.view === 'function') return;

  // RC2 允许预先拒绝尚未注册的名字。若误挂在全局，这里会直接拒绝安装。
  if (!restricted.has(CUA_PROGRAM)) {
    restricted.add(CUA_PROGRAM);
    ctx.tools.restrict({ deny: [CUA_PROGRAM] });
  }
  if (ctx.get('execHosts')) {
    // 桌面版要让执行宿主继续包装工具、选择执行目标。QQ 原生视图放在它下方。
    ctx.tools.setRoot(qqToolView(root));
  } else {
    // 独立 SDK 没有执行宿主。只叠加可卸载的视图，跟随原注册表卸载、重载。
    let unmount = ctx.tools.setHosts(qqToolView());
    ctx.inject(['execHosts'], () => {
      if (!unmount) return;
      // 执行宿主稍后加载时，先就位新的过滤层，再撤掉临时视图。
      ctx.tools.setRoot(qqToolView(root));
      unmount();
      unmount = undefined;
    });
  }

  // CUA 的操作说明是单独注册的系统段。返回空文本也能撤销旧会话已接收的说明。
  // 保留宿主的退役通知和所有其他段，监听器随当前预设一起卸载。
  ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
    const result = await next();
    for (const section of result.sections) {
      if (section.retire) continue;
      if (section.name === 'computer-use:dsh-cua') section.text = '';
      if (section.name === 'tools:sdk') section.text = withoutCuaBinding(section.text);
    }
    return result;
  });
}

export function apply(ctx) {
  // 1) 把已知危险全局工具从 schema 隐藏（restrict 只影响继承的全局层，
  //    不会误删 preset 自己注册的 scoped 工具）。
  // 逐个 restrict：当前 DSH 版本不存在的工具名会单独抛错并跳过，
  // 不会导致整批限制失败（restrict 的 unknown 校验是整批原子性的）。
  //
  // 口径（2026-09-27 实测 web profile 的全局层）：实际存在的全局工具只有
  // `dev_*`（注入器）与三个 MCP 命名空间的工具；`read`/`pwsh`/`subagent` 这类
  // 是**各 preset 行自己注册的 scoped 工具**，在 QQ preset 里根本没挂载，
  // 因此本名单主要防的是"别的 composition 把它们注册进全局层"这种回归，
  // 以及 MCP 之外的宿主工具（plugin-guard / cordis 检查工具等）。
  // 小黑盒只按 12 个精确工具名放行：绝不能退化成对 mcp__xiaoheihe__ 的前缀放行。
  // DESKTOP_EXACT 恒为空（见上方说明）：桌面操作能力整体不给 QQ 会话。
  // 保留这一行是为了让「曾经有、现在没了」在 diff 里可读；不要重新填回内容。
  // 判据顺序是**安全性关键**，不要重排（只有两段，没有前缀层）：
  //   ① 危险逻辑名先拒 —— 任何写法都覆盖不了它（见 DESKTOP_TOOL_NAMES 的说明）；
  //   ② 再走**精确名**白名单（SNOWLUMA_EXACT / WEB_SEARCH_EXACT / XIAOHEIHE_EXACT / SAFE_EXACT …）。
  // 旧注释写着「③ 最后才是前缀」——那是过期描述：命名空间前缀放行已退役，不是排到了后面。
  // 旧顺序把前缀放最前，于是 mcp__snowluma__app_launch 靠「命名空间对得上」直接放行，
  // 而 DESKTOP_EXACT 恒为空这件事就完全失去意义。
  const allowed = (name) => {
    const logical = logicalToolName(name);
    // 三种命中都算危险：归一化键（去分隔符/小写）、剥壳后的裸名、以及完全相等（兜底）。
    // 归一化键这条是第二轮补的：它把 app__launch / App-Launch 这种「换个分隔符/大小写」
    // 的写法也归到同一个格子，而不会像「包含动词」那样误伤 content_type。
    if (DENY_ALWAYS_KEY.has(normalizeToolKey(logical))
      || DENY_ALWAYS_KEY.has(normalizeToolKey(name))
      || DENY_ALWAYS_BARE.has(logical)
      || DESKTOP_EXACT.has(logical)
      || DESKTOP_EXACT.has(name)) return false;
    return SAFE_EXACT.has(name)
      // DESKTOP_EXACT 不再在这里出现：上面已经用「危险逻辑名」判过并 return false，
      // 留一行 `|| DESKTOP_EXACT.has(name)` 会是永远走不到的死代码（它恒为空集）。
      || XIAOHEIHE_EXACT.has(name)
      // snowluma 与 web-search-safe 都是**精确名**白名单（不再有命名空间前缀放行）。
      // 名单写死在文件里、人工审核；与源码的差异由测试报警，不自动同步。
      || SNOWLUMA_EXACT.has(name)
      || (WEB_SEARCH_EXACT.has(name) || REMINDERS_EXACT.has(name))
      || QZONE_READ_ONLY_EXACT.has(name)
      || QZONE_WRITE_EXACT.has(name)
  };
  // Legacy view gives inherited names. RC2 getAll() without a scope enumerates
  // global definitions. restrict() still acts only on inheritance in THIS
  // preset: it does not remove local contributions. Never mask the PTC entry.
  const root = { ready: false, program: undefined };
  const inheritedNames = () => {
    if (typeof ctx.tools.view === 'function') {
      return [...ctx.tools.view().restrictableNames];
    }
    if (typeof ctx.tools.getAll === 'function') {
      const entries = ctx.tools.getAll();
      if (!Array.isArray(entries)) throw new TypeError('Invalid tools.getAll() result');
      // PTC 只公开 run_code。保留原入口，交给外层执行宿主包装，不把绑定展开为独立工具。
      const program = entries.length === 1 && entries[0]?.name === 'run_code' ? entries[0] : undefined;
      root.program = program?.origin ?? program;
      return Array.from(entries, (tool) => tool?.name);
    }
    return KNOWN_DANGEROUS_GLOBAL_TOOLS;
  };
  const restricted = new Set();
  let refreshing = false;
  let pending = false;
  const refresh = () => {
    if (refreshing) { pending = true; return; }
    refreshing = true;
    try {
      let changed;
      do {
        pending = false;
        changed = false;
        let names;
        try {
          names = inheritedNames();
          if (names.some((name) => typeof name !== 'string' || !name)) {
            throw new TypeError('Invalid inherited tool name');
          }
          root.ready = true;
        } catch (error) {
          root.ready = false;
          root.program = undefined;
          // RC2 emits tools/change when the selected root is unloaded. With
          // no registry there is nothing to restrict. The guard stays active
          // and a new root emits tools/change again when it becomes available.
          if (error?.code === 'TOOL_REGISTRY_UNAVAILABLE' && typeof ctx.tools?.getAll === 'function'
              && typeof ctx.tools?.view !== 'function') return;
          // Keep the conservative fallback for legacy hosts and other errors.
          names = KNOWN_DANGEROUS_GLOBAL_TOOLS;
        }
        for (const name of names) {
          if (name === 'run_code' || allowed(name) || restricted.has(name)) continue;
          try {
            ctx.tools.restrict({ deny: [name] });
            restricted.add(name);
            changed = true;
          } catch {
            // A legacy host may not yet know this name. Do not cache failure.
            console.error('[qq-tool-restrict] inherited tool restriction unavailable');
          }
        }
      } while (pending && changed);
    } finally { refreshing = false; }
  };

  // 2) 执行期白名单：任何不在允许范围内的工具调用都会被拒绝。
  ctx.tools.guard((exec) => {
    const name = exec?.name
    if (typeof name !== 'string' || name.length === 0) return '工具名无效，已拒绝'
    if (!allowed(name)) return `工具 "${name}" 不在 QQ 桥接白名单内，已拒绝（仅允许 QQ / 小黑盒 / 联网搜索 / QQ 空间 MCP 工具与无害模型侧工具）`
    // 3) 小黑盒专项：名字白名单只决定「能不能用这个工具」；带本地媒体路径的 4 个
    //    工具还要在执行期校验参数——上游服务会替模型读取本机文件（File.Exists +
    //    SetFilesAsync），所以「只用专用素材目录」不能只写在提示词里。
    //    未知名字仍由上面的精确白名单拒绝；其它工具不经过该守卫。
    if (name.startsWith('mcp__xiaoheihe__')) return guardXiaoheiheArguments(exec)
    return undefined
  })

  // Guard first: schema refresh is not an authorization boundary.
  if (typeof ctx.on === 'function') ctx.on('tools/change', refresh, { global: true });
  // 在注册 QQ 视图之前取得上层状态，避免在注册表自身的 get/getAll 内递归查询。
  refresh();
  installQqToolView(ctx, restricted, root);
}
