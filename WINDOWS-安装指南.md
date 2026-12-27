# QQ Bridge Plus 1.2.2 · Windows 11 x64

> 本指南随 Windows 发布包提供。通过 Git 克隆本仓库时，桥接及离线依赖已包含在内，QQ 网关需另行准备。下文的内附 SnowLuma 路径适用于 [Windows 发布包](https://github.com/adj18311/qq-bridge-plus/releases/tag/v1.2.2)。

桥接通过本机 OneBot 服务收发 QQ 消息，由 DeepSeek Harness（DSH）处理对话。两个入口各附一套相同的五张人格卡。包内另含原版 SnowLuma 2.3.4、九个可选模块和桥接客户端离线依赖。**DSH、QQ、系统用 Node.js 和 npm 需自行准备。** 实际对话需要可用的账号、网络、DSH 服务和模型。

> 通过 Git 克隆部署的用户请另见 [main 分支的后续修复](README.md#main-分支的后续修复)，其中包括会话恢复、排队来信处理以及控制台状态提示的改进。

**DSH 版本支持**　QQ Bridge Plus 1.2.2 支持 **DSH 0.3.0-rc3** 和 **DSH 0.3.0-rc5**。**DSH 0.3.0-rc4 未实测**，兼容性尚未确认。 [安装前核对版本](#dsh-versions)

**新安装默认只运行基础桥接。** 两个入口的 9 个可选模块全部关闭，包含新版 SuperMemory。复制样例也会保持全部关闭。升级时若沿用自己的清单，请检查已有的启用项。

## 1.2.2 新增了什么

[SuperMemory 1.0](更新说明.md#story) 可以把聊天按轮次保存在本机，单独记下重要事件，换 DSH 会话时接续上次的话题。开启交叉读取后，智能体能了解其他会话的近况。开启接管后，它还可以临时接手另一处聊天。管理员可在控制台按自己的喜好和使用目的调整参数。

**可以为单个群聊或私聊新建 DSH 会话。** 在控制台的会话状态表中选择一行，确认后即可让新会话接续原来的记忆。其他行继续工作。只想让暂停的原会话恢复收发时，请用表格上方的恢复按钮。

**重启后，原会话可以自动恢复。** 如果桥接启动时 DSH 还在处理上一轮消息，SuperMemory 会暂存该会话的来信，持续检查它是否已经空闲。核对通过后，原有接管关系保留，排队的来信按顺序处理，无需重发。

| 现在想做什么 | 从这里开始 |
| --- | --- |
| 首次安装 | [选择启动入口](#layout) → [离线安装](#install) → [准备外部服务](#services) → [填写配置](#config) → [启动](#start) |
| 从 1.2.1 升级 | [迁移与回退](更新说明.md#upgrade) · [日常维护](docs/guides/BASELINE-OPS.md) |
| 了解九个可选模块 | [模块清单及各模块说明](#modules) |
| 配置网页搜索 | [四种搜索模式、使用条件与切换方法](#web-search-modes) |
| 了解记忆与接管 | [跨会话读取和隐私](更新说明.md#sharing) · [接管与归还](更新说明.md#control) · [更换会话](更新说明.md#handover) · [控制台参数](更新说明.md#settings) |
| 要为已有群聊或私聊换一个 DSH 会话 | [新建会话的操作步骤](#new-session) · [哪些记忆会保留](更新说明.md#replace-session) |
| 重启后有个会话一直没回 | [对照控制台状态](#restart-recovery) · [了解自动恢复的条件](更新说明.md#recovery) |
| 排查问题或提交反馈 | [运行检查](docs/guides/BASELINE-OPS.md) · [隐私与安全](docs/guides/SECURITY_BASELINE.md) |

**QQ 空间兼容性修复。** 1.2.2 已修复 DSH 0.3.0-rc.3 和 rc.5 下空间工具缺失的问题。启用 QZone 并正确加载 DSH 端的 `qzone-safe` 插件后，工具清单会显示 7 项空间工具，支持查看说说、读取评论、发表说说、发表评论、回复、点赞和本地诊断。rc.4 未实测。

升级前请先停止桥接并完整退出 DSH。更新所用入口的插件及配套文件后，先启动 DSH，再启动桥接。无需重建 QQ 会话。新安装默认关闭 QQ 空间，启用前请按 [Basic 插件预检](Basic/plugins/qzone-safe/readme.md)或[根布局插件预检](plugins/qzone-safe/readme.md)核对依赖。实际读写仍受账号权限、空间设置和 OneBot 接口支持范围限制。

<a id="layout"></a>

## 两个 start.bat 该用哪一个？

**首次安装推荐 `Basic\start.bat`。两个入口只选一个。** 根目录保留了 1.2.0 使用的启动位置，方便已有脚本和 DSH 配置继续按原目录结构接入。两种入口都能使用九个可选模块，功能组合由当前入口读取的清单决定。

先按第 1 至 4 节完成安装和配置，再从解压根目录运行所选命令。下表路径均相对于解压根目录，按未自定义路径的情况列出。

| 使用场景 | 启动命令 | 实际运行的桥接程序 | 默认模块清单 |
| --- | --- | --- | --- |
| 新安装，使用 Basic 布局 | `.\Basic\start.bat` | `Basic\src\bridge.js` | `Basic\config\modules.jsonc` |
| 沿用根目录布局 | `.\start.bat` | `src\bridge.js` | `config\modules.jsonc` |

同一套配置、状态目录或端口只启动一个实例。切换入口前，先按第 5 节停止原实例，再按第 3、4 节核对清单和 DSH 路径。两个启动器遇到实例锁或端口占用都会重试。

## Basic 和 Selectable 如何配合？

`Basic\` 和 `Selectable\` 在解压根目录下并列放置。

- [Basic](Basic/README.md) 提供桥接主程序、控制台和人格卡等基础资源。只用 QQ 聊天时，可以保持九个模块全部关闭。
- `Selectable\` 存放九个模块的代码。桥接启动时读取自己的 `modules.jsonc`，从这个共享目录加载已启用的模块。无需启动 `Selectable`，也无需把模块复制进 `Basic`。
- 两个入口共用根目录的 `scripts\`、`shared\` 和安装后生成的 `node_modules\`。请完整解压并保留目录结构，依赖只需在根目录安装一次。

**以 Basic 启用动图预览为例。** 首次使用时，先按第 3 节生成清单。在 `Basic\config\modules.jsonc` 里找到 `"id": "gif"`，把该条的 `"enabled"` 改为 `true`，保留 `"entry": "GIF/index.mjs"`。重启 Basic 后，桥接会加载 `Selectable\GIF\index.mjs`。处理动图还需本机 FFmpeg。按默认路径启动 Basic 时，只改根目录的 `config\modules.jsonc` 不会生效。

<a id="install"></a>

## 1. 解压、校验和安装

请在 Windows 11 x64 将完整压缩包解压到自己可写的新目录，例如 `C:\Apps\qq-bridge-plus1.2.2`。不要在 ZIP 窗口内启动程序，也不要把新版本直接覆盖到旧目录。

在解压后能看到本文件的文件夹中打开 PowerShell。桥接客户端需要 Node.js 22.13.0 或更高版本和兼容的 npm。本次复验使用 Node.js 24.22.3 和 npm 11.19.1。只安装 SnowLuma 自带的 Node 无法提供本步骤需要的 npm。请在修改样例、人格卡等文件之前完成校验。

```powershell
node --version
npm.cmd --version
.\install-offline.cmd --verify
if ($LASTEXITCODE -ne 0) { throw '校验未通过，请检查解压是否完整' }
.\install-offline.cmd
if ($LASTEXITCODE -ne 0) { throw '安装未完成，请查看终端提示' }
```

校验会按 [SHA256SUMS.txt](SHA256SUMS.txt) 检查随包文件，并核对锁文件所需的 129 个离线依赖归档（127 个原始 npm 归档和两个由 RC2 本地运行文件重建的 MIT 依赖，见 [来源说明](THIRD-PARTY.md)）。安装会在本机临时目录中准备独立缓存，调用现有离线安装器。命令成功后会生成 `node_modules`，不会登录、改动 DSH 或启动服务。已有该目录时安装器会停止。详见[离线安装与排障](docs/guides/OFFLINE_CLIENT_INSTALL.md)。

**校验通过，安装却提示脚本未签名？** `--verify` 只校验文件和依赖。正式安装还要由 Windows PowerShell 运行 `scripts\install-client-offline.ps1`。如果提示脚本未签名或禁止执行，请先核对文件来源和本机脚本策略。受管设备请联系系统管理员。看到“桥接客户端依赖已安装”后再继续配置。

<a id="services"></a>

## 2. 准备外部服务

<a id="dsh-versions"></a>

### DSH 版本与准备事项

| DSH 版本 | 1.2.2 支持情况 |
| --- | --- |
| `0.3.0-rc3` | 官方 Desktop `0.3.0-rc.3` 已通过隔离安装、重复安装及插件加载验证 |
| `0.3.0-rc4` | 未实测，自动安装器不放行 |
| `0.3.0-rc5` | 官方 Desktop `0.3.0-rc.5` 已通过隔离安装、重复安装及插件加载验证 |

建议使用 rc3 或 rc5。安装器会核对宿主、CLI 及原生 Team 包的版本和入口。若本地已有自定义 Team 配置，请先核对冲突项。随包部分离线依赖和过滤器文件名沿用 `rc2`，无需降级或修改版本号。模型服务、QQ 收发与第三方平台需另行验证。详见[版本与兼容说明](更新说明.md#compatibility)。

- 自行安装 DSH，在其模型目录里确认所选提供商、模型和鉴权确实可用。业务样例使用 `opendesign / deepseek-v4.1-flash`，未附带凭据。网页搜索使用独立配置。
- 使用内附的 SnowLuma 时，在 `Basic\snowluma2.3.4` 目录中运行 `launcher.bat`，按原版说明完成自己的设置和登录。已有可用实例时可直接使用。相关文档见[使用协议](Basic/snowluma2.3.4/EULA.md)和[隐私说明](Basic/snowluma2.3.4/PRIVACY.md)。
- 在自己的 OneBot 服务端确认 HTTP / WS 两个端点及各自认证配置。样例端口 3000 和 3001 只作起点。DSH 端口填实际提供桥接 API 的地址。仅在本机回环配置控制台及这些端点。

<a id="config"></a>

## 3. 配置一个入口

下面的命令会在首次配置时复制[Basic 清单样例](Basic/config/modules.sample.jsonc)或[根目录清单样例](config/modules.sample.jsonc)，已有实际清单会保留。`config.json` 管理连接、账号和权限，`modules.jsonc` 选择要加载的模块。请编辑实际清单，保留 `modules.sample.jsonc` 作为参考。

在同一个 PowerShell 窗口运行以下命令。示例采用当前目录作为程序根、当前用户本地目录作为新数据根。升级时请使用原有外置目录，先备份，勿覆盖。若选择根入口，把 `$B = Join-Path $P 'Basic'` 改成 `$B = $P`。

```powershell
$P = (Get-Location).Path
$B = Join-Path $P 'Basic'
$R = Join-Path $env:LOCALAPPDATA 'QQ-Bridge-Plus\data'
$env:QQ_BRIDGE_PROJECT_ROOT = $P
$env:QQ_BRIDGE_BASIC_ROOT = $B
$env:QQ_BRIDGE_CONFIG_FILE = Join-Path $R 'config.json'
$env:QQ_BRIDGE_STATE_DIR = Join-Path $R 'state'
$env:QQ_BRIDGE_SELECTABLE_ROOT = Join-Path $P 'Selectable'
$env:QQ_BRIDGE_MODULES_CONFIG = Join-Path $B 'config\modules.jsonc'
New-Item -ItemType Directory -Path $R -Force | Out-Null
if (-not (Test-Path -LiteralPath $env:QQ_BRIDGE_CONFIG_FILE)) {
    Copy-Item -LiteralPath (Join-Path $P 'config.example.json') -Destination $env:QQ_BRIDGE_CONFIG_FILE
}
if (-not (Test-Path -LiteralPath $env:QQ_BRIDGE_MODULES_CONFIG)) {
    Copy-Item -LiteralPath (Join-Path $B 'config\modules.sample.jsonc') -Destination $env:QQ_BRIDGE_MODULES_CONFIG
}
```

如果自定义路径，`QQ_BRIDGE_MODULES_CONFIG` 指定实际清单文件，`QQ_BRIDGE_SELECTABLE_ROOT` 指定模块目录。两者都使用绝对路径，优先于文首列出的默认位置。启用模块后没有生效时，先在启动桥接的同一窗口核对这两个变量。

编辑 `$env:QQ_BRIDGE_CONFIG_FILE` 指向的文件。请限制数据目录的读写权限，勿共享令牌、日志、消息、日记或状态库。

| 配置 | 填写要点 |
|---|---|
| `snowluma` | 填本机实际 `httpUrl`、`wsUrl`、`accessToken`。如果两端凭据不同，请核准 `homeDir`。固定端点时可设置 `followDiscoveredEndpoint: false`。 |
| `dsh` | 核对 `baseUrl`、认证、模型与预设。样例只允许本机连接，默认不自动发现。动态端口按自己的桌面端设置。 |
| `ownerQQ` 和 `allow` | 管理员身份与消息白名单分别填写。保持 `allowAllWhenEmpty` 为 false，先只放行已获准的私聊，不开放群聊。 |
| `consoleToken` | 可以留空让桥接生成本机令牌。首次使用请从实际状态目录的 `console-token` 文件取得。 |
| `modules.jsonc` | 使用对应布局的清单。九项默认关闭，按需逐项开启。 |

首次配置样例关闭主动消息、黑话自动联网研究以及二代上下文中的用户 ID 展示。启用功能前确认范围。该设置无法保证消息正文、昵称或媒体中没有个人信息。QQ 消息可能由 DSH 转交模型服务，启用网络工具还会访问相应外部平台。请仅接入获准处理的会话。

**人格卡长度。** 1.2.2 中，`role.maxInjectChars` 默认设为 **9000 字符**。根目录和 Basic 共用这一默认值，足以完整注入随包的五张卡。已有配置中明确填写的上限继续生效。若控制台提示人格卡被截断，可以在角色设置中提高上限。较长的人格卡会增加模型输入量。

<a id="start"></a>

## 4. 接线和启动

在前述窗口中预览 DSH 的三个 MCP 条目。此命令不修改宿主，保留全部预览参数。

```powershell
node .\scripts\setup-dsh.mjs --project-root $P --basic-root $B --runtime-dir $R --print-mcp-entries
```

预览只显示候选路径，**不会安装插件**。正式安装使用第 3 节同一窗口里的环境变量。若模块清单、状态或配置文件放在自定义位置，先确认它们都指向所选入口。

**Windows Desktop 正式安装**　先运行一次目标版本的 DSH Desktop，让它建立 `desktop` 配置，再从托盘完全退出。升级前保留原配置和插件链接。把下面的示例目录换成实际安装目录。使用自定义数据目录时，把 `DSH_HOME` 设为实际使用的绝对路径。

```powershell
$DshRoot = 'C:\Apps\DeepSeek Harness'
if (-not $env:DSH_HOME) { $env:DSH_HOME = Join-Path $HOME '.dsh' }
$env:DSH_INSTALL_ASAR = Join-Path $DshRoot 'resources\app.asar'
if (-not (Test-Path -LiteralPath $env:DSH_INSTALL_ASAR -PathType Leaf)) {
    $env:DSH_INSTALL_ASAR = Join-Path $DshRoot 'resources\app'
}
$env:DSH_CLI = Join-Path $DshRoot 'resources\runtime\cli\bin\dsh.cmd'
& $env:DSH_CLI --version
if ($LASTEXITCODE -ne 0) { throw '请核对 DSH 安装位置' }
node .\scripts\setup-dsh.mjs desktop
if ($LASTEXITCODE -ne 0) { throw 'DSH 插件安装未完成，请查看上方提示' }
```

安装器读取当前宿主的 `app.asar` 或已解包的 `resources\app`。请勿指向旧版本备份或 `app.asar.unpacked`。正式安装命令只带 `desktop` 参数。安装器会生成两套 QQ 预设，配置 Team 过滤器与三个 MCP 服务，再调用官方 CLI 安装插件。此步骤可能需要联网。

看到“安装及文件复核通过”后，重启同一个 DSH Desktop，核对 `qq-chat`、`qq-chat-v2` 和三个 MCP 服务 `snowluma`、`snowluma-host`、`web-search-safe`。如果提示跳过 CLI 或安装失败，请检查环境变量和报错，确认原配置后再运行安装命令。安装过程中已写入的配置可能保留。选用日记时，另行设置 `QQ_BRIDGE_DIARY_ROOT` 和 `QQ_BRIDGE_DIARY_STATE_DIR`，保留已有日记。

**在同一窗口只运行所选的启动命令。** 第 3 节保留 `$B = Join-Path $P 'Basic'` 时运行 `.\Basic\start.bat`。改用 `$B = $P` 时运行 `.\start.bat`。请使用对应的批处理，Basic 启动器会自动定位共同项目根和 `Basic` 目录。

首次启动核对控制台的连接状态及白名单。默认入口为[本机控制台](http://127.0.0.1:3100/)，如改过 `consolePort` 请使用实际端口。先验证一条正常私聊，再启用需要的模块。

这些环境变量只在当前窗口及其子进程有效。重新打开 PowerShell 后，应先回到程序根目录，重新设置第 3 节的路径变量。直接双击批处理不会继承已关闭窗口的临时设置。

### 模型管理

[模型管理器](scripts/README-model-tui.md)从 DSH 读取可用模型与思考档位。使用上文的外置配置时，在同一 PowerShell 窗口执行 `.\模型管理.bat --config "$env:QQ_BRIDGE_CONFIG_FILE"`。直接双击默认读取项目根的 `config.json`。旧版快捷切换脚本按项目根布局工作，切换前请核对影响范围。

## 5. 停止、重启和迁移

在启动终端按 Ctrl+C，若提示结束批处理则确认，等守护和桥接正常退出。只关闭子进程可能触发自动重拉。在同一套环境中运行 `.\restart.bat` 可受控重启。

升级前先正常停机。保留原程序、外置配置、实际模块清单、完整状态目录（含 SQLite 附属文件）、人格卡、日记及插件账本。用过 SuperMemory 的用户还需保留项目根目录下完整的 `SuperMemory/`，其中包含记忆、接管关系和收件进度。新版本独立解压，确认端点和目录后再切换。不要用旧快照覆盖迁移后已经产生的新数据。

<a id="new-session"></a>

### 给已有群聊或私聊换一个 DSH 会话

| 需要做的事 | 从哪里操作 | 结果 |
| --- | --- | --- |
| 让新 DSH 会话接手同一处聊天 | **SuperMemory → 会话状态 → 对应行最右侧的“新建会话”** | DSH 会话 ID 改变，QQ 聊天和白名单保持不变 |
| 让已暂停的原会话重新收发 | 表格上方的 **强制恢复已暂停会话** | 复查暂停项，继续使用原 DSH 会话 |
| 只换模型、提供商或思考档位 | [模型管理器](scripts/README-model-tui.md) | 沿用原会话和记忆 |
| 让机器人接入新的群或私聊 | 在桥接的白名单中添加目标 | SuperMemory 沿用这份白名单，按目标建立或继承记忆 |

1. **选对聊天。** 在“会话状态”找到对应的群聊或私聊。若正在处理消息，等本轮结束。处在接管、申请或归还过程中的双方，需先归还、撤回申请或等交接完成。
2. **核对后确认。** 确认框会显示聊天类型、号码和已保存的补读设置。取消不会创建会话。若只是在等新消息，桥接会让原来的长等待正常结束，无需手动停止 DSH。
3. **查看结果。** 看到“新会话已就绪，记忆已继承。”后，可到 **最近日志 → 新会话建立** 核对新旧会话和实际读取轮数。页面超时或提示状态变化时先刷新核对，避免重复新建。

新会话继承保留的普通记忆、未满一批的记录和 `Special.md`。默认再读取上一任最近 **4 轮**已完成的对话并去重。把“新会话读取上一任对话”设为 **0**，仍保留文件中的记忆。交接确认后，旧记忆目录会加上 `+已废弃，勿读` 后缀。具体处理和异常示例见[新建会话与记忆继承](更新说明.md#replace-session)。

<a id="restart-recovery"></a>

### 重启后，怎样判断会话还在等什么？

启用 SuperMemory 后，打开控制台的 **SuperMemory → 会话状态**，找到对应的群或私聊。先看“初始化状态”下方的说明，再看同一行的“处理器”和“排队来信”。

| 控制台显示 | 现在怎么做 |
| --- | --- |
| 已暂停，下面写着“等待 DSH 空闲，确认后自动恢复”，处理器显示“初始化检查重试中” | 保持 DSH 和桥接运行，等它自动复查。已排队的消息不用再发。如果长时间没有变化，检查 DSH 是否连通、对应会话是否仍在处理上一轮。 |
| DSH 已空闲，原会话仍显示“已暂停” | 点会话状态表上方的 **强制恢复已暂停会话**。桥接只复查暂停项，通过后跳过失败回合，读取自身最近两轮可用的已完成对话。到“最近日志”筛选“会话恢复”，查看结果和实际读取轮数。 |
| 已就绪，处理器显示“等待消息” | 会话正在等新来信。要确认收发，可以发一条新消息。 |
| 已就绪，处理器显示“等待归还” | 看“接管者 → 目标会话”一栏。接管期间由接管方处理目标来信，原会话会等到归还。 |
| 等待人工核对未完成任务、发送结果待核对或部分消息未确认 | 先对照 QQ 聊天记录和 DSH 任务状态，确认上次哪些消息已经送达。保留原会话和数据目录，避免重复发送。 |

上次模型请求因网络错误结束时，桥接会核对工具回执，并连续两次确认原 DSH 会话空闲。确认后可以自动恢复。手动恢复也不会中断正在运行的任务、重放失败回合或重发旧回复。恢复检查通过后，正常暂存的新来信会继续处理。

如果同一个群或私聊有多个有效旧目录，请保留这些目录，交给管理员确认归属。这类冲突需要人工处理，详见[恢复条件和处理示例](更新说明.md#recovery)。

<a id="modules"></a>

## 6. 九个可选模块

两份样例中的九个模块均已显式关闭。请在当前入口使用的 `modules.jsonc` 中修改已有条目的 `enabled`，设为 `true` 启用，设为 `false` 停用。请为每项明确填写布尔值。SuperMemory 需要显式开启，其他模块省略该字段时可能自动启用。不要追加重复的 `id`。

更改清单后重启所选桥接。涉及 DSH 预设、MCP、插件或环境变量时，还需重载对应进程。停用模块不会自动撤回在途动作或卸载 DSH 插件。下表中的“专栏”指模块自己的控制台面板。`ready` 表示模块已就绪，平台权限仍需单独核对。

| 模块（点开说明） | 专栏 | 启用前核对、状态与排障 |
|---|---|---|
| [Diary](Selectable/Diary/readme.md) | 有 | 先核两处外置目录、正文和状态的读写权限。缺路径不能正常装配，不覆盖已有日记配置。 |
| [GIF](Selectable/GIF/readme.md) | 无 | 图片处理使用宿主临时目录与本地 FFmpeg。检查 PATH 或 socialV2.voice.ffmpegPath 和媒体预算，没有单独的业务库。 |
| [New_Patrol](Selectable/New_Patrol/readme.md) | 无 | 宿主保存计划。需另配 backgroundPatrol.enabled、正确模式、可用平台与授权。未运行先查暂停、忙闲、预设与平台就绪。 |
| [Old_Patrol](Selectable/Old_Patrol/readme.md) | 无 | 仅提供 qq-chat-v2 提示，无独立调度或状态库。检查预设和平台工具授权，启用不授予写权限。 |
| [QZone](Selectable/QZone/readme.md) | 有 | 同版桥接配套[空间插件](plugins/qzone-safe/readme.md)，检查运行库、认证连接、来源与审批。首次只读，保持发布、评论、回复、点赞的写入门关闭。 |
| [Tieba](Selectable/Tieba/readme.md) | 有 | 检查平台访问、专栏授权和巡逻配置。保留原额度和审计，遇平台验证不重复请求。 |
| [Web_Search](Selectable/Web_Search/readme.md) | 无 | 通过独立的 `web-search-safe` MCP 提供只读搜索和网页抓取。启用前确认联网范围和凭据，详见[四种搜索模式与切换方法](#web-search-modes)。 |
| [XiaoHeiHe](Selectable/XiaoHeiHe/readme.md) | 有 | 检查外部连接、登录、配额守卫及专栏会话。核对宿主状态、配置与审计落点。未授权先停，不通过删守卫或重置账本解决。 |
| [SuperMemory](Selectable/SuperMemory/README.md) | 有 | 在模块清单和运行配置同时开启，填写机器人账号并核对白名单、二代仿真和 DSH 工作目录。 |

<a id="web-search-modes"></a>

### 网页搜索的四种模式

**Web_Search 默认关闭。启用后，即使没安装 Free Search 插件也可以调用 `web_search`。** 通常保留 `auto` 即可。想避免调用 DeepSeek 搜索接口，可以直接选 `bing`。只有 `free-search` 需要另装插件。

| `webSearch.provider` | 搜索方式 | 使用条件 | 搜索失败时 |
|---|---|---|---|
| `auto`（默认） | 优先使用 DeepSeek，不会自动选用 Free Search。 | 可不配置密钥。使用备用搜索时需能访问 Bing。 | 缺少密钥或 DeepSeek 调用出错时改用内置 Bing。DeepSeek 正常返回零条结果时不会切换。 |
| `deepseek` | 仅使用 DeepSeek 联网搜索。 | 需要有效的搜索 API 密钥，且配置的服务和模型支持联网搜索。 | 直接报告错误，不转用 Bing。 |
| `bing` | 直接使用桥接内置的 Bing 搜索。 | 需能访问 Bing。无需搜索 API 密钥或桌面插件。 | 访问失败时报告错误，不转用 DeepSeek。 |
| `free-search` | 按桌面插件设置选用免密钥引擎，如 Bing、DuckDuckGo 或百度。 | 在 DSH Desktop 安装并启用兼容的 `dsh-free-search` 插件，选择自动或受支持的引擎并保存。 | 插件自动模式可依次尝试允许的引擎。插件缺失、停用或引擎均不可用时报告错误，不切回桥接的 `auto`。 |

#### 启用与切换

1. **首次启用。** 按[第 3 节](#config)找到当前入口的 `modules.jsonc`（`QQ_BRIDGE_MODULES_CONFIG`）。搜索 `"id": "web-search"`，将该项的 `enabled` 改为 `true`，保留 `"entry": "Web_Search/index.mjs"`。按[第 4 节](#start)接入 `web-search-safe`。若已在运行，重启所选桥接并重载该 MCP 服务，无法单独重载时重启 DSH。
2. **选择模式。** 打开 `web-search-safe` 实际使用的 `config.json`（`QQ_BRIDGE_CONFIG_FILE`）。只修改 `webSearch` 中的 `provider`，保留其他配置。下面仅展示切到内置 Bing 所需的字段。

   ```json
   {
     "webSearch": {
       "provider": "bing"
     }
   }
   ```

3. **保存并验证。** 只改 `provider` 时，下一次调用 `web_search` 就会读取新值，无需重启或切换聊天模型。可查询“YYDS 是什么意思”，在工具结果中查看 `provider`。从 DeepSeek 回退到 Bing 时还会显示 `"fallbackFrom": "deepseek"`，使用 Free Search 时可从 `engine` 查看实际引擎。要恢复默认模式，将 `provider` 改回 `"auto"` 即可。

**密钥与排障**

- DeepSeek 搜索依次读取 `webSearch.apiKey`、`webSearch.apiKeyEnv` 指定的环境变量（默认 `DEEPSEEK_API_KEY`）、DSH 凭据文件 `.credentials.yaml` 中 `refs` 下的同名项。建议将 `apiKey` 留空。修改环境变量后，重启相应进程以加载新值。
- 若找不到工具，先检查模块开关、MCP 注册和实际配置路径。若插件已安装却无法识别，确认 MCP 与 DSH Desktop 使用同一 `DSH_HOME`。模式名须按表中小写拼写，`free-search` 用连字符，未识别的值会按 `auto` 处理。
- 搜索词会发往实际使用的服务。即使搜索免密钥，聊天模型处理结果仍会消耗 Token。`web_fetch` 负责读取指定网页，独立于这四种搜索模式。更多引擎设置见 [Web_Search 模块说明](Selectable/Web_Search/readme.md)。

### 首次使用 SuperMemory

[完整更新说明](更新说明.md) · [模块配置与排障](Selectable/SuperMemory/docs/host-integration.md)

1. 在当前入口的 `modules.jsonc` 中把 `super-memory` 的 `enabled` 改为 `true`。旧清单缺少该项时，从同目录的样例复制这一项。
2. 编辑实际的 `config.json`。旧配置可在顶层添加 `superMemory` 字段，取值见[模块配置样例](Selectable/SuperMemory/config/supermemory.sample.json)。把 `superMemory.enabled` 设为 `true`，`superMemory.botQQ` 填机器人自身号码的字符串，管理员账号填写在 `ownerQQ`。沿用桥接白名单，管理员需在有效私聊范围内。
3. 请先确认参与会话允许保存和共享内容。**交叉读取会把变更的普通记忆及特殊事件原文提供给其他受管会话的模型，可能包含私聊内容。** 只需本地记忆时，请在首次启用前将 `crossReadEnabled` 和 `takeoverEnabled` 都设为 `false`。关闭交叉读取无法清除已经送达 DSH 的内容。
4. 使用二代仿真并按[模块说明](Selectable/SuperMemory/README.md)核对 DSH 预设和工具，重启选定入口。管理员可在控制台按使用目的调整记忆间隔、保留份数、交叉读取和接管策略。升级或迁移前要单独保留项目根的 `SuperMemory/` 运行数据，代码位于 `Selectable/SuperMemory/`。

### 连续聊天时，记忆什么时候更新？

- 智能体看完一批来信，成功回复后开始等下一批，桥接就会结算这一轮。连聊几轮，即使 DSH 的同一个任务还开着，普通归档和交叉读取也能按各自的间隔执行。回复前的短等不计轮。
- 有件事想单独记住，智能体可自行调用 `qq_supermemory_special`。返回 `SAVED` 就已写入 `Special.md`，不用等下一次归档，也不用你确认。追加记忆时宿主会自动采用当前版本和最近一条已展示来信，模型不必手动填写 `version` 或 `throughSeq`。修改、删除已有事件仍需使用 `read` 返回的最新版本号。
- 想知道其他会话刚记下了什么，智能体可用 `qq_supermemory_cross_read` 主动读一次。它只取新增或变更的记忆。成功后从当前会话重新数轮，默认再完成 6 轮才自动读取。没有增量也重置。关闭交叉读取、忙碌、读取不完整或交付失败时不重置。

升级后请按当前入口更新 `qq-agent-presets`，完全退出并重新打开 DSH，再启动桥接。在控制台“工具参考”展开 **SuperMemory**，可查到工具名称、适用条件和返回值。若模型看不到新工具，请核对 DSH 实际加载的预设和本轮工具列表。

## 7. 版本与边界

[更新说明](更新说明.md) · [Basic 说明](Basic/README.md) · [第三方材料](THIRD-PARTY.md) · [许可证](LICENSE) · [语音库与维护工具](docs/guides/VOICE-TOOLS.md)

本说明对应 QQ Bridge Plus 1.2.2 发布包。第三方组件、模块及 MCP 服务保留各自版本。离线安装只准备桥接客户端。完整 DSH 环境、外置插件、账号权限与模型鉴权需按实际部署核对。不要直接转发已安装并运行过的目录，其中可能产生自己的令牌、账号配置和会话数据。

**关于公开仓库。** 建议在 GitHub Releases 提供完整 ZIP，安装时使用同一版本的全部文件。提交问题时先清除截图中的账号、群号、聊天原文、令牌和本机路径。不要上传用过的工作目录。

## 支持项目

自愿支持项目开发，不影响功能和使用权限。

| 支付宝 | 微信 |
| --- | --- |
| <img src="assets/reward-alipay.png" width="180" alt="支付宝收款码"> | <img src="assets/reward-wechat.png" width="180" alt="微信收款码"> |
