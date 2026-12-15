# QQ Bridge Plus 1.2.1 · Windows 11 x64

> 本指南随 Windows 发布包提供。通过 Git 克隆本仓库时，桥接及离线依赖已包含在内，QQ 网关需另行准备。下文的内附 SnowLuma 路径适用于 [Windows 发布包](https://github.com/adj18311/qq-bridge-plus/releases/tag/v1.2.1)。

桥接通过本机 OneBot 服务收发 QQ 消息，由 DeepSeek Harness（DSH）处理对话。两个入口各附一套相同的五张人格卡。包内另含原版 SnowLuma 2.3.4、八个可选模块和桥接客户端离线依赖。**DSH、QQ、系统用 Node.js 和 npm 需自行准备。** 实际对话需要可用的账号、网络、DSH 服务和模型。

**使用 DSH 0.3.0-rc.2 时**，请先核对[本次兼容调整](更新说明.md#dsh-030-rc2-兼容调整)。模型档位由供应商和模型共同决定。需要 QQ 空间时，请按 [Basic 插件预检](Basic/plugins/qzone-safe/readme.md)或[根布局插件预检](plugins/qzone-safe/readme.md)检查宿主依赖。桥接离线安装不会安装 DSH 或替它配置插件。

## 两个 start.bat 该用哪一个？

**首次安装推荐 `Basic\start.bat`。两个入口只选一个。** 根目录保留了 1.2.0 使用的启动位置，方便已有脚本和 DSH 配置继续按原目录结构接入。两种入口都能使用八个可选模块，功能组合由当前入口读取的清单决定。

先按第 1 至 4 节完成安装和配置，再从解压根目录运行所选命令。下表路径均相对于解压根目录，按未自定义路径的情况列出。

| 使用场景 | 启动命令 | 实际运行的桥接程序 | 默认模块清单 |
| --- | --- | --- | --- |
| 新安装，使用 Basic 布局 | `.\Basic\start.bat` | `Basic\src\bridge.js` | `Basic\config\modules.jsonc` |
| 沿用根目录布局 | `.\start.bat` | `src\bridge.js` | `config\modules.jsonc` |

同一套配置、状态目录或端口只启动一个实例。切换入口前，先按第 5 节停止原实例，再按第 3、4 节核对清单和 DSH 路径。两个启动器遇到实例锁或端口占用都会重试。

## Basic 和 Selectable 如何配合？

`Basic\` 和 `Selectable\` 在解压根目录下并列放置。

- [Basic](Basic/README.md) 提供桥接主程序、控制台和人格卡等基础资源。只用 QQ 聊天时，可以保持八个模块全部关闭。
- `Selectable\` 存放八个模块的代码。桥接启动时读取自己的 `modules.jsonc`，从这个共享目录加载已启用的模块。无需启动 `Selectable`，也无需把模块复制进 `Basic`。
- 两个入口共用根目录的 `scripts\`、`shared\` 和安装后生成的 `node_modules\`。请完整解压并保留目录结构，依赖只需在根目录安装一次。

**以 Basic 启用动图预览为例。** 首次使用时，先按第 3 节生成清单。在 `Basic\config\modules.jsonc` 里找到 `"id": "gif"`，把该条的 `"enabled"` 改为 `true`，保留 `"entry": "GIF/index.mjs"`。重启 Basic 后，桥接会加载 `Selectable\GIF\index.mjs`。处理动图还需本机 FFmpeg。按默认路径启动 Basic 时，只改根目录的 `config\modules.jsonc` 不会生效。

## 1. 解压、校验和安装

请在 Windows 11 x64 将完整压缩包解压到自己可写的新目录，例如 `C:\Apps\qq-bridge-plus1.2.1-Win11-DSH`。不要在 ZIP 窗口内启动程序，也不要把新版本直接覆盖到旧目录。

在解压后能看到本文件的文件夹中打开 PowerShell。先确认 PATH 内有 Node.js 22.13.0 或更高版本和兼容的 npm。验证使用 Node.js 24.13.0 与 npm 11.6.2。只安装 SnowLuma 自带的 Node 无法提供本步骤需要的 npm。

```powershell
node --version
npm.cmd --version
.\install-offline.cmd --verify
if ($LASTEXITCODE -ne 0) { throw '校验未通过，请检查解压是否完整' }
.\install-offline.cmd
if ($LASTEXITCODE -ne 0) { throw '安装未完成，请查看终端提示' }
```

校验会按 [SHA256SUMS.txt](SHA256SUMS.txt) 检查随包文件，并核对锁文件所需的 129 个离线依赖归档（127 个原始 npm 归档和两个由 RC2 本地运行文件重建的 MIT 依赖，见 [来源说明](THIRD-PARTY.md)）。安装会在本机临时目录中准备独立缓存，调用现有离线安装器。命令成功后会生成 `node_modules`，不会登录、改动 DSH 或启动服务。已有该目录时安装器会停止。详见[离线安装与排障](docs/guides/OFFLINE_CLIENT_INSTALL.md)。

## 2. 准备外部服务

- 自行安装兼容的 DSH，在其模型目录里确认所选提供商、模型和鉴权确实可用。业务样例使用 `opendesign / deepseek-v4.1-flash`，未附带凭据。网页搜索使用独立配置。
- 如使用内附的 SnowLuma，先阅读[使用协议](Basic/snowluma2.3.4/EULA.md)、[隐私说明](Basic/snowluma2.3.4/PRIVACY.md)和[第三方材料记录](THIRD-PARTY.md)。在 `Basic\snowluma2.3.4` 目录中运行 `launcher.bat`，按原版说明完成自己的设置和登录。已有可用实例时可直接使用。
- 在自己的 OneBot 服务端确认 HTTP / WS 两个端点及各自认证配置。样例端口 3000 和 3001 只作起点。DSH 端口填实际提供桥接 API 的地址。仅在本机回环配置控制台及这些端点。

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
| `modules.jsonc` | 使用对应布局的清单。八项默认关闭，按需逐项开启。 |

首次配置样例关闭主动消息、黑话自动联网研究以及二代上下文中的用户 ID 展示。启用功能前确认范围。该设置无法保证消息正文、昵称或媒体中没有个人信息。QQ 消息可能由 DSH 转交模型服务，启用网络工具还会访问相应外部平台。请仅接入获准处理的会话。

## 4. 接线和启动

在前述窗口中预览 DSH 的三个 MCP 条目。此命令不修改宿主，保留全部预览参数。

```powershell
node .\scripts\setup-dsh.mjs --project-root $P --basic-root $B --runtime-dir $R --print-mcp-entries
```

核对路径后，按所用 DSH 的管理方式配置预设、工具守卫和 MCP。预览只列出项目根、布局根、配置文件与状态目录四个变量。模块清单和模块根若另行设置，需要在相关进程中同步。选用日记时为桥接设置独立的 `QQ_BRIDGE_DIARY_ROOT` 和 `QQ_BRIDGE_DIARY_STATE_DIR`，不要覆盖已有日记。变更涉及宿主时需按其说明重载。

**在同一窗口只运行所选的启动命令。** 第 3 节保留 `$B = Join-Path $P 'Basic'` 时运行 `.\Basic\start.bat`。改用 `$B = $P` 时运行 `.\start.bat`。请使用对应的批处理，Basic 启动器会自动定位共同项目根和 `Basic` 目录。

首次启动核对控制台的连接状态及白名单。默认入口为[本机控制台](http://127.0.0.1:3100/)，如改过 `consolePort` 请使用实际端口。先验证一条正常私聊，再启用需要的模块。

这些环境变量只在当前窗口及其子进程有效。重新打开 PowerShell 后，应先回到程序根目录，重新设置第 3 节的路径变量。直接双击批处理不会继承已关闭窗口的临时设置。

## 5. 停止、重启和迁移

在启动终端按 Ctrl+C，若提示结束批处理则确认，等守护和桥接正常退出。只关闭子进程可能触发自动重拉。在同一套环境中运行 `.\restart.bat` 可受控重启。

升级前先正常停机。保留原程序、外置配置、实际模块清单、完整状态目录（含 SQLite 附属文件）、人格卡、日记及插件账本。新版本独立解压，确认端点和目录后再切换。不要用旧快照覆盖迁移后已经产生的新数据。

## 6. 八个可选模块

两份样例中的八个模块均已显式关闭。请在当前入口使用的 `modules.jsonc` 中修改已有条目的 `enabled`，设为 `true` 启用，设为 `false` 停用。请保留这个字段，省略会按启用处理。不要追加重复的 `id`。

更改清单后重启所选桥接。涉及 DSH 预设、MCP、插件或环境变量时，还需重载对应进程。停用模块不会自动撤回在途动作或卸载 DSH 插件。下表中的“专栏”指模块自己的控制台面板。`ready` 表示模块已就绪，平台权限仍需单独核对。

| 模块（点开说明） | 专栏 | 启用前核对、状态与排障 |
|---|---|---|
| [Diary](Selectable/Diary/readme.md) | 有 | 先核两处外置目录、正文和状态的读写权限；缺路径不能正常装配，不覆盖已有日记配置。 |
| [GIF](Selectable/GIF/readme.md) | 无 | 图片处理使用宿主临时目录与本地 FFmpeg；检查 PATH 或 socialV2.voice.ffmpegPath 和媒体预算，没有单独的业务库。 |
| [New_Patrol](Selectable/New_Patrol/readme.md) | 无 | 宿主保存计划。需另配 backgroundPatrol.enabled、正确模式、可用平台与授权；未运行先查暂停、忙闲、预设与平台就绪。 |
| [Old_Patrol](Selectable/Old_Patrol/readme.md) | 无 | 仅提供 qq-chat-v2 提示，无独立调度或状态库。检查预设和平台工具授权，启用不授予写权限。 |
| [QZone](Selectable/QZone/readme.md) | 有 | 同版桥接配套[空间插件](plugins/qzone-safe/readme.md)，检查运行库、认证连接、来源与审批。首次只读，保持发布、评论、回复、点赞的写入门关闭。 |
| [Tieba](Selectable/Tieba/readme.md) | 有 | 检查平台访问、专栏授权和巡逻配置；保留原额度和审计，遇平台验证不重复请求。 |
| [Web_Search](Selectable/Web_Search/readme.md) | 无 | 只读工具，使用 webSearch/webFetch 配置与独立 web-search-safe MCP；预先确认联网范围、服务与凭据。工具不可见核对 MCP 清单及重载，无独立专栏库。 |
| [XiaoHeiHe](Selectable/XiaoHeiHe/readme.md) | 有 | 检查外部连接、登录、配额守卫及专栏会话；核对宿主状态、配置与审计落点。未授权先停，不通过删守卫或重置账本解决。 |

## 7. 版本与边界

[更新说明](更新说明.md) · [Basic 说明](Basic/README.md) · [第三方材料](THIRD-PARTY.md) · [许可证](LICENSE)

桥接客户端版本为 1.2.1。第三方组件、模块及 MCP 服务保留各自版本。离线安装只准备桥接客户端。完整 DSH 环境、外置插件、账号权限与模型鉴权需按实际部署核对。不要直接转发已安装并运行过的目录，其中可能产生自己的令牌、账号配置和会话数据。
