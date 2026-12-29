# QQ Bridge Plus

[![version](https://img.shields.io/badge/version-1.2.3-blue)](https://github.com/adj18311/qq-bridge-plus/releases/tag/v1.2.3)
![license](https://img.shields.io/badge/license-MIT-green)
![platform](https://img.shields.io/badge/platform-Windows%2011%20x64%20%7C%20Linux-lightgrey)
[![upstream](https://img.shields.io/badge/upstream-Derpyu520%2Fqq--bridge-informational)](https://github.com/Derpyu520/qq-bridge)

把一个已登录的 QQ 号接到 DeepSeek Harness（下称 DSH）上，让智能体用这个号在群聊和私聊里说话。

这是 [Derpyu520/qq-bridge](https://github.com/Derpyu520/qq-bridge) 的衍生项目。只想让它陪你聊天，配好 QQ、DSH 和白名单就能用。想让它看动图、逛贴吧、写日记，再打开对应的模块。

## QQ交流群:1134618762
## 小黑盒账号:菜王0

## 下载 v1.2.3

| 运行环境 | 下载发布包 | 解压后先看 |
|---|---|---|
| Windows 11 x64 · DSH Desktop + SnowLuma | [qq-bridge-plus1.2.3-Win11-DSH.zip](https://github.com/adj18311/qq-bridge-plus/releases/download/v1.2.3/qq-bridge-plus1.2.3-Win11-DSH.zip) | `Readme.md` |
| Linux · DSH Web + NapCat | [qq-bridge-plus1.2.3-Linux-dshweb.zip](https://github.com/adj18311/qq-bridge-plus/releases/download/v1.2.3/qq-bridge-plus1.2.3-Linux-dshweb.zip) | `LINUX-快速开始.md` |

本页安装步骤按 [v1.2.3 的两个发布包](https://github.com/adj18311/qq-bridge-plus/releases/tag/v1.2.3) 编写。请在 **Assets** 中选上表的 ZIP。GitHub 自动生成的 `Source code` 对应打标签时的仓库快照。

**直接克隆 `main`** 可以按 [Windows 安装指南](WINDOWS-安装指南.md) 部署。仓库包含桥接、九个可选模块和离线依赖，需另行准备 QQ 网关。Linux 部署脚本和 NapCat 模板在上方的 Linux ZIP 中。请使用当前目录自带的 `SHA256SUMS.txt` 校验文件。

**v1.2.3 主要更新**　集中修复了 SuperMemory 和桥接层的大量 Bug，并完成了对 **DSH 0.4.0-rc1** 的适配。Windows 和 Linux 两个发布包均已更新。

> [!IMPORTANT]
> **九个可选模块默认全部关闭，包括 SuperMemory。** 只用基础聊天，配置好网关、DSH 和白名单即可。需要扩展功能时，在当前入口的 `modules.jsonc` 中逐项启用。平台写权限另行设置。

**从旧版升级** 请先停止桥接，备份 `config.json`、`modules.jsonc`、完整的 `state/`（含 SQLite 附属文件）、日记、插件账本和自定义人格卡。用过 SuperMemory 的用户还要保留项目根目录的 `SuperMemory/`。把新包解压到独立目录，按样例补齐缺少的配置，保留旧目录以便回退。

[本版更新](#123-更新了什么) · [SuperMemory](#supermemory) · [九个可选模块](#九个可选模块) · [Windows 安装](#windows安装步骤) · [Linux 安装](#linux装法) · [贴吧设置](#贴吧专栏与只读访问)

视频教程有 [上游的基础接入演示](https://www.bilibili.com/video/BV1ss8R6zERG/) 和 [Plus 1.2.0 更新讲解](https://www.bilibili.com/video/BV1PKkszeEDX)。1.2.3 的目录和开关以本页及包内文档为准。

用得着的话，点个 Star。也欢迎加入 QQ 交流群 1134618762。

## 这是什么

SnowLuma 或 NapCat 做网关，用 OneBot v11 把 QQ 消息推给桥接。桥接按白名单挑出要处理的会话，整理成提示词送进 DSH。智能体处理完，通过桥接注册的一组 MCP 工具把回复、表情、图片、拍一拍发回 QQ。

桥接用 Node.js 写成，跑在你自己的机器上。对话交给你在 DSH 里选择的模型服务处理。请只接入获得授权的私聊和群聊。

智能体可以选择什么时候说话。群里有人连发几条，它会先等等，看看对方还有没有下半句。被 @、叫到名字、命中关键词时可以唤醒它，聊完也可以继续潜水。具体表现取决于唤醒设置、人格预设和模型。

会话状态、消息映射、共享记忆、黑话词库、收藏表情落在状态目录（`state/`）。本地控制台默认在 `http://127.0.0.1:3100`，可以看连接和日志、切模式、换人格卡、按会话选模型、逐个开关工具。

适合手边有台常开的 Windows 机器或 Linux 服务器，已经在用 DSH，想让自己的智能体在 QQ 群里有个身份的人。

## 1.2.3 更新了什么

本版重点修复了断线重连后会话长时间暂停、切换白名单时来信丢失或重复处理、接管状态误判，以及跨会话记忆尚未注入就被标为已读等问题。

### SuperMemory

**SuperMemory** 是可选的记忆框架。每个群聊和私聊分别保存记忆。换一个 DSH 会话时，智能体可以接着上次的话题聊。需要它跨群参与讨论时，可以让它临时接管其他会话，也可以只让它定期读取其他会话的记忆。

**怎样启用**

1. 先用二代仿真（`reserved2`）跑通基础聊天。确认 `ownerQQ` 填的是管理员，把管理员加入 `allow.private`，按需配置参与的群聊和私聊白名单。
2. 按启动入口选择 [Basic 清单样例](Basic/config/modules.sample.jsonc) 或[根目录清单样例](config/modules.sample.jsonc)，在实际使用的 `modules.jsonc` 中启用 `super-memory`。从 1.2.1 升级时，旧清单可能没有这一项，复制样例中的完整条目，保留 `SuperMemory/index.mjs` 入口。
3. 在实际使用的 `config.json` 中设置 `superMemory.enabled` 为 `true`，`superMemory.botQQ` 填**机器人自己登录的 QQ 号**，用字符串表示。对照[配置样例](Selectable/SuperMemory/config/supermemory.sample.json)核对共享范围，再按[模块指南](Selectable/SuperMemory/README.md)检查 DSH 预设和工具，重启桥接。

> [!WARNING]
> 模块启用后，样例默认允许接管和交叉读取。其他受管会话的模型可能读到私聊里的普通记忆和特殊事件原文。只想让各个聊天分别保存记忆，请在首次启用前把 `superMemory.crossReadEnabled` 和 `superMemory.takeoverEnabled` 都设为 `false`。以后关闭开关也无法清除已经进入 DSH 历史的内容。

**会话、记忆和消息怎样流转**

- **会话接管。** 例如在管理员私聊里让智能体去群里参与一场讨论。它可调用 `qq_takeover`，先读目标最近的对话和记忆，再用 `qq_wait_for_messages` 同时等私聊和所接管群的来信。原群会话暂停接话，归还后再接续。除非管理员明确要求持续接管，智能体可以在话题结束时主动归还。默认同时接管 1 个目标，最多 3 个。
- **交叉读取。** 每个会话独立计数，默认每完成 6 轮读取其他会话有变化的普通记忆和特殊事件。比如群里刚改了活动时间，私聊可等下一次同步，也可以调用 `qq_supermemory_cross_read` 立即读取。主动读取成功后重新计时，即使没有增量也一样。周期读取的内容随之后的模型输入送达，不会单独唤醒会话。
- **记忆存档。** 普通记忆默认每完成 5 轮归档一次，保留最近 5 份。需要长期保留的约定或事件，智能体可以调用 `qq_supermemory_special` 写入 `Special.md`。返回 `SAVED` 就已保存，无需管理员确认。普通记忆轮转时会保留这些事件。
- **隐私保护。** 读到的内容只作为背景，不授予代发权限。智能体先判断哪些内容适合转述，桥接再对外发内容做敏感信息检查。仅向已核实的管理员私聊直接回复时免去这项额外检查。即使由管理员发起接管，发到群里的消息仍按群聊处理。
- **新建会话。** 在“会话状态”中选中一个群聊或私聊，点右侧“新建会话”。新 DSH 会话继承本聊天保留的普通记忆、待归档记录和特殊记忆，默认补读上一任最近 4 轮已完成对话。补读范围可设为 0 至 1024 轮，实际取决于可用历史。设为 0 仍继承记忆文件。有接管或预约时请先归还或撤回。
- **控制台与恢复。** 可以按需调整归档间隔、保留份数、交叉读取间隔和接管上限。最近日志分别显示读了多少文件、其中多少特殊事件、实际向模型注入了多少条。遇到已结束的网络错误，桥接会复查 DSH 是否空闲。仍处于暂停状态时，可点“强制恢复已暂停会话”，通过检查后跳过失败回合，补读自身最近两轮已完成对话。

### 控制台、搜索与兼容性

- “工具参考”按 Basic 和九个可选模块分组，展开即可查看工具名和用途。“关于”页提供项目交流群和赞助入口。人格卡默认注入上限调整为 9000 字符，已有配置中的明确设置继续生效。
- 启用网页搜索后，可以用 `webSearch.provider` 选择[四种模式](WINDOWS-安装指南.md#网页搜索的四种模式)。默认 `auto` 优先使用 DeepSeek，缺少凭据或调用报错时改用 Bing，正常返回零条结果时停止。也可固定为 `deepseek` 或 `bing`。只有选择 `free-search` 才需要另装并启用兼容的 DSH Desktop 插件。
- Team 安装器和 QQ 空间插件现已适配 DSH `0.4.0-rc.1`，继续支持 `0.3.0-rc.3`、`0.3.0-rc.5`。修复了安装器拒绝兼容版本，以及 QQ 空间已启用但智能体看不到 7 个空间工具的问题。`0.3.0-rc.4` 未实测，Team 自动安装器仍保留版本限制。

### main 分支的后续修复

以下会话恢复改进已同步至 `main` 分支和 v1.2.3 的 Windows、Linux 发布包。

- 新建会话或故障恢复时，即使已有排队来信，仍沿用 Basic 的提示词、人格卡和 QQ 工具调用流程。处理完继续用 `qq_wait_for_messages` 等待，保留去重记录，已忽略的积压不会补发。
- 改进历史读取和中断任务的恢复。符合恢复条件时，控制台会在对应行提供“恢复会话”或“恢复并重排来信”。后者会在确认后将未回复的来信重新排队。发送结果不明时仍需人工核对，避免重复发送。
- 控制台会按最新状态更新新建会话的报错。会话恢复就绪后，旧的暂停提示自动消失，历史日志保留。

<details>
<summary>1.2.1 更新回顾</summary>

**基础聊天和八个可选模块拆开了。** 控制台多了[贴吧专栏](#贴吧专栏与只读访问)，可以只让它按你的要求看帖。QQ 空间补齐了对指定评论的回复。Windows 版适配了 DSH Desktop `0.3.0-rc.2`，切模式时还会核对宿主实际生效的值。

这一版从上游 [qq-bridge](https://github.com/Derpyu520/qq-bridge) 合并了六项改进。下面按使用场景说说 Plus 在此基础上做了哪些调整。

- **图片和动图。** 合并上游的媒体归一化处理，大图在交给模型前按需缩放、转码。Plus 把每条消息处理后的图片总预算从 4 MiB 提到 8 MiB。启用 `gif` 后，默认从 GIF 或动态 WebP 最多抽 12 帧，抽满时排成 4 列 3 行。收藏和转发仍用原附件。
- **人格卡。** 合并上游的定期注入机制。Plus 的二代仿真只统计 DSH 已接收的唤醒，默认首次带完整人格卡，之后每 4 次补一次（第 5、9、13 次等），其余只作简短提醒。排队和投递失败不占次数，换卡后下一次唤醒就读新卡。
- **联网搜索。** 合并上游的 DeepSeek 原生搜索。Plus 允许通过 `webSearch.provider` 单独选择搜索服务。默认 `auto` 优先用 DeepSeek，缺少凭据或调用报错时会把同一查询交给 Bing，正常返回零条结果时就此结束。只想用一家可指定 `deepseek` 或 `bing`。
- **敏感信息、外部内容和抓取端口。** 合并上游的三项防护，增强对全角、零宽、拆分和部分 Base64 文本的识别。Plus 给搜索摘要和网页正文都加上外部资料标记，抓取网页时每次重定向都会重新检查端口，只允许 80、443、8080、8443。

### 日常使用中的修复

- 消息摘要恰好截在表情或生僻字中间时，部分模型会返回 HTTP 400，整轮没有回复。感谢 [Sa1ted-Fi5h 的 PR #2](https://github.com/adj18311/qq-bridge-plus/pull/2) 定位问题。Plus 参考了这个思路，改为按 Unicode 码点截取摘要，发给 DSH 前再检查一遍文本。
- 重置会话时清理旧会话引用和订阅。更新连接设置后立即重连，WebSocket 握手失败时也能正常处理异常。
- 修复 QQ 空间专栏重复进入后保存旧开关或旧额度的问题，补齐部分评论读取的结算记录，并处理已有空间数据库升级时的启动错误。
- 适配 DSH 0.3.0-rc.2 的团队插件注册方式，修复小黑盒监测插件加载失败的问题。QQ 预设会重新核对工具白名单，隐藏未获准的桌面操作工具及其说明。

</details>

## 九个可选模块

普通私聊、群聊、会话管理、人格卡、静态图片和 QQ 表情都由基础桥接处理。可选模块放在 `Selectable/`，由桥接按清单加载。保留整个目录，不用单独运行它，也不用把里面的文件搬到 `Basic/`。

| 模块 | 清单里的 `id` | 什么时候开 |
|---|---|---|
| 鱼缸日记 | `diary` | 想让它读写日常、私密两本日记。先配好正文和状态目录 |
| GIF 动图预览 | `gif` | 想让它看懂动图里的连续动作。需要本机 FFmpeg |
| 旧巡逻 | `old-patrol` | 希望它在二代仿真的聊天回合里顺便逛逛 |
| 新巡逻 | `new-patrol` | 希望没人发消息时也有定时浏览机会。另开 `backgroundPatrol.enabled` 并授权目标平台 |
| QQ 空间 | `qzone` | 想让它读说说、看评论或互动。另接 DSH 空间插件，写权限默认关闭 |
| 贴吧 | `tieba` | 查看吧内帖子列表、正文、楼层和图片，全程只读 |
| 网页搜索 | `web-search` | 搜索网页、抓取正文。核对 `web-search-safe` MCP 和搜索服务配置 |
| 小黑盒 | `xiaoheihe` | 浏览或参与社区互动。另接小黑盒 MCP，按需登录和授权 |
| [SuperMemory](Selectable/SuperMemory/README.md) | `super-memory` | 保存普通和特殊记忆、跨会话读取、接管与归还。还需设置 `superMemory.enabled` 和 `superMemory.botQQ` |

比如，只想在说“请查看编程吧”时让它去看，启用 `tieba` 并保留列表读取权限就够了。想让它在聊天时自己找机会去看，再加 `old-patrol`。想定时逛，就配 `new-patrol` 和后台巡逻。

编辑当前入口使用的 `modules.jsonc`，找到已有的 `id`，把该项的 `enabled` 从 `false` 改成 `true`，保留原来的 `entry`。不要重复添加同一个 ID。修改后重启桥接，涉及预设、MCP 或插件时也要重载对应的 DSH 服务。启用模块和授予平台写权限是两项独立设置。

控制台只显示已就绪且带专栏的模块。**贴吧、小黑盒、QQ 空间、鱼缸日记、SuperMemory**各有专栏，另外四项没有独立页面。停用模块后，原专栏链接会返回总览。

## 一条消息的旅程

1. 网关把消息通过 WebSocket 推给桥接。两个发布包的样例都使用 `ws://127.0.0.1:3001`，以你在 OneBot 服务端设置的地址为准。
2. 桥接检查 `allow.private` / `allow.groups`。默认两个都是空数组，`allowAllWhenEmpty` 是 `false`，装完不配白名单，它对谁都不响应。这是有意的。
3. 消息进本地队列。同一会话短时间内发来的多条消息会合并。@、点名、提问这类明确触发最多等 2 秒，其他最多 4 秒。
4. 被 @、被叫名字、命中关键词、被提问、被拍一拍，都可以触发唤醒。也可以按指定发言人或随机概率决定要不要接话。没叫醒就继续潜水。
5. 叫醒了，桥接把上下文和未读消息交给跑 `qq-chat-v2` 预设的会话，等它调工具。
6. 智能体调 `qq_send_message`、`qq_reply`、`qq_send_sticker` 之类，桥接翻译成 OneBot 请求发回去。发送有条数、字数、每分钟和每小时上限。
7. 群聊里想再等等，用 `qq_wait_for_messages`。群聊静默固定 3 秒，首条新消息之后最多再等 6 秒。

启用贴吧后，智能体可调用 `qq_tieba_list` 或 `qq_tieba_read`。桥接负责抓取百度页面，再把解析出的文字和图片交给模型。遇到百度安全验证时，先检查网络和登录状态。

## 两个平台，两套部署

按运行环境选一套就行。下表是 1.2.3 发布包的配置样例，升级时以你实际使用的端口和目录为准。

| 对比项 | Windows | Linux |
|---|---|---|
| 宿主 | DSH Desktop `0.4.0-rc.1` / `0.3.0-rc.3` / `0.3.0-rc.5` | DSH Web 同三版，使用 `web` profile |
| QQ 网关 | 随包提供 SnowLuma 2.3.4 | 自备 NapCat 或兼容的 OneBot v11 服务 |
| OneBot HTTP / 正向 WS | `3000` / `3001` | `3000` / `3001` |
| 桥接控制台 | `127.0.0.1:3100` | `127.0.0.1:3100` |
| Node.js | `>= 22.13.0` 和 npm | 同左，需能加载 `node:sqlite` |
| 桥接依赖 | 在根目录执行 `install-offline.cmd` | 在根目录执行 `./install-offline.sh` |
| 启动入口 | 新装推荐 `Basic\start.bat`，也可沿用根目录 `start.bat` | `./Basic/start.sh` 或 `./start.sh` |
| 模块清单 | `Basic\config\modules.jsonc` 或根目录 `config\modules.jsonc` | 示例使用外置 `$R/modules.jsonc`，两个入口选一套 |

**首次启动前请检查隐私和主动行为。** 两个发布包的新样例都将下面三项设为 `false`。沿用旧配置时逐项核对，按自己的使用范围决定是否开启。

- `socialV2.privacy.exposeUserId` 控制二代会话的活跃成员列表是否向模型提供 QQ 号和管理员标记。关闭后，控制台、聊天正文和昵称里的信息仍会保留。
- `socialV2.proactive.enabled` 控制二代仿真主动发起话题，和后台巡逻分开设置。
- `slang.autoResearch` 控制是否自动联网研究黑话。

## Windows：环境与依赖

| 组件 | 要求 | 说明 |
|---|---|---|
| 操作系统 | Windows 11 x64 | 自行准备可登录的 QQ 客户端 |
| Node.js | `>= 22.13.0` 与 npm | 在 PowerShell 中能运行 `node` 和 `npm.cmd` |
| DSH | Desktop `0.4.0-rc.1`、`0.3.0-rc.3` 或 `0.3.0-rc.5` | 自行安装，先确认模型能正常对话 |
| QQ 网关 | SnowLuma 2.3.4 | 包内入口为 `Basic\snowluma2.3.4\launcher.bat`，已有可用实例可沿用 |
| 可选 | FFmpeg | GIF、动态 WebP 抽帧及需要转码的图片会用到 |

**两个 `start.bat` 只选一个。** `Basic/` 提供基础桥接、控制台和人格卡。根目录的启动器保留了 1.2.0 的启动位置，方便沿用原有脚本。两个入口都能加载全部九个模块，共用 `Selectable/`、`shared/`、`scripts/` 和根目录的 `node_modules/`。

## Windows：安装步骤

先把 Windows ZIP 完整解压到可写的新目录，在能看到 `install-offline.cmd` 的文件夹打开 PowerShell。

**1. 校验并安装桥接依赖。** 按顺序执行，哪一步报错就先停下检查。

```powershell
node --version
npm.cmd --version
.\install-offline.cmd --verify
if ($LASTEXITCODE -ne 0) { throw '文件校验未通过' }
.\install-offline.cmd
if ($LASTEXITCODE -ne 0) { throw '桥接依赖安装未完成' }
```

`--verify` 校验随包文件和依赖归档。直接运行 `install-offline.cmd` 才会安装桥接依赖，生成 `node_modules`。它不会安装 QQ 或 DSH，也不会启动服务。已有 `node_modules` 时安装器会停止。

如果校验通过后 Windows PowerShell 仍提示脚本未签名，请核对文件来源、目录的安全区域和本机脚本策略。确认来源可信后，可在本机的独立目录重新检出或解压，按上述步骤重试。受管设备请遵循管理员设置。

**2. 准备 QQ 和 DSH。** 在 DSH Desktop 配好模型和凭据。通过 SnowLuma 登录机器人 QQ，启用 OneBot HTTP 和正向 WebSocket 服务端，记下实际地址、端口和访问令牌。

**3. 选入口，创建配置。** 以下以首次使用 Basic 为例。沿用根目录入口就把第二行改成 `$B = $P`。已有外置数据的用户把 `$R` 指向自己的数据目录，保留原配置。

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

在 `$env:QQ_BRIDGE_CONFIG_FILE` 指向的文件中填写下面几项。

- `dsh.baseUrl`、`dsh.provider`、`dsh.model`、`dsh.reasoningEffort` 与实际端点、模型和可用档位保持一致。Windows 样例默认关闭桌面端口自动发现。
- `snowluma.httpUrl`、`snowluma.wsUrl`、`snowluma.accessToken` 与当前 QQ 账号的 OneBot 设置保持一致。
- `ownerQQ` 填管理员的 QQ 号。要接收自己的私聊，还要把这个号填进 `allow.private`。先让 `allow.groups` 留空，保留 `allowAllWhenEmpty: false`。
- `consolePort` 默认 3100。`consoleToken` 留空时，首次启动后到实际状态目录的 `console-token` 文件里取令牌。

**4. 接入 DSH。** 在同一个 PowerShell 窗口预览三个 MCP 条目。

```powershell
node .\scripts\setup-dsh.mjs --project-root $P --basic-root $B --runtime-dir $R --print-mcp-entries
```

这条命令只打印预览。按包内 `Readme.md` 第 4 节或[仓库安装指南](WINDOWS-安装指南.md#4-接线和启动)核对路径，在 DSH 中配置 QQ 预设、工具守卫和 MCP。自定义了模块目录或清单路径时，相关进程也要使用相同的路径。完成配置后重载对应的 DSH 服务。

**5. 启动并试发一条私聊。** 保持在同一个窗口，Basic 运行 `.\Basic\start.bat`，根目录入口运行 `.\start.bat`。打开 `http://127.0.0.1:3100`，核对 QQ、DSH 和白名单，再用管理员账号私聊机器人。收发正常后再逐项启用模块。

上面的环境变量只对当前窗口及其子进程有效。另开窗口时先重新设置路径。需要停机时，在启动窗口按 Ctrl+C，等守护和桥接进程退出后再切换入口。

## Linux：装法

> [!IMPORTANT]
> **Linux 低配部署参考**
>
> 有用户在一台 **2 核 4 GB** 的旧电脑上实测，Linux 版运行稳定。该机 CPU 动态加速频率为 1.9 GHz，内存为 DDR3-1600。另有用户提到的 **3 核 3 GB** 服务器配置尚待实测。
>
> 如果 DSH Web、NapCat 和桥接在同一台机器上运行，选配时请计入三者的内存占用。启用小黑盒还需为浏览器预留内存。

Linux 发布包提供 Basic 和根目录两套入口。已有部署先看包内 `docs/UPGRADE.md`。自行准备 DSH Web、NapCat 或兼容网关、Node.js 和 npm。以下命令与包内 `LINUX-快速开始.md` 一致，在同一个终端中以普通用户执行。

**1. 校验并初始化。** 进入解压后包含 `package.json` 的目录。校验或安装失败时先停止，按包内离线安装说明排查。

```bash
umask 077
P="$(pwd -P)"
sha256sum --strict --quiet -c SHA256SUMS.txt &&
  "$P/install-offline.sh" --verify &&
  "$P/install-offline.sh"
```

选定一个入口，把配置和状态放在独立目录。切换终端或使用 systemd 时，保持以下路径一致。

```bash
P="$(pwd -P)"
R="$HOME/qq-bridge-1.2.3-data"
export QQ_BRIDGE_PROJECT_ROOT="$P"
export QQ_BRIDGE_BASIC_ROOT="$P/Basic"    # 选择 Root 时，这一行改为 "$P"
export QQ_BRIDGE_SELECTABLE_ROOT="$P/Selectable"
export QQ_BRIDGE_CONFIG_FILE="$R/config.json"
export QQ_BRIDGE_STATE_DIR="$R/state"
export QQ_BRIDGE_MODULES_CONFIG="$R/modules.jsonc"
export DSH_HOME="${DSH_HOME:-$HOME/.dsh}"              # 换成实际 DSH Web 实例的数据目录
export DSH_PROFILE=web
node "$P/scripts/linux-init-config.mjs"
```

初始化会补建缺少的配置、模块清单、状态目录和项目内的 `workspace/`。如果启用 SuperMemory，`sessionCwd` 必须位于本次安装目录内。

**2. 接入 OneBot。** 已有 OneBot v11 服务可跳过容器部署。使用随包的 NapCat 模板时，先读 `napcat/README.md`，准备 Docker 和 Compose v2，在项目根目录执行下列命令。

```bash
umask 077
export NAPCAT_DATA="$HOME/napcat-data"
./napcat/scripts/install.sh &&
  ./napcat/scripts/verify.sh --offline
```

模板默认使用本地镜像 `napcat:local`。需要拉取镜像时先把 `NAPCAT_IMAGE` 设为已核对的镜像和版本，再执行 `./napcat/scripts/pull-image.sh`。核对挂载、端口和权限后，依次检查配置、启动容器并验证。

```bash
docker compose -f napcat/docker-compose.yml config --quiet
```

```bash
docker compose -f napcat/docker-compose.yml up -d
./napcat/scripts/verify.sh
```

在本机打开 `http://127.0.0.1:6099/napcat` 登录 QQ。核对实际账号的 HTTP、正向 WS 和 OneBot 令牌，填入 `$QQ_BRIDGE_CONFIG_FILE` 对应的 `snowluma.httpUrl`、`snowluma.wsUrl` 和 `snowluma.accessToken`。WebUI 登录令牌另用。

**3. 配置 DSH Web。** 填好 `ownerQQ`、`allow.private`、`allow.groups`，明确设置 `dsh.baseUrl`（样例为 `http://127.0.0.1:3080`）、认证和模型，确认 `sessionCwd` 存在且可写。

按 `LINUX-QUICKSTART.md` 核对官方 CLI、pnpm、`DSH_HOME` 和 `web` 配置。已有正确配置可跳过安装。需要写入 Web profile 时，先备份并停止目标 DSH 和桥接，核对安装预览后再执行。

```bash
export DSH_CLI="${DSH_CLI:-$(command -v dsh)}"
node "$P/scripts/setup-dsh.mjs" web
```

**4. 启动。** 确认 DSH Web 已加载 QQ 预设和 MCP、NapCat 已登录，再运行已选入口。使用 `deploy/linux/` 中的 systemd 单元时，只通过该单元管理进程。

```bash
"$QQ_BRIDGE_BASIC_ROOT/start.sh"
```

### Linux：安全边界

控制台、DSH 和 OneBot 端点只绑定本机回环地址。远程访问可走 SSH 隧道。

```bash
ssh -L 3080:127.0.0.1:3080 -L 3100:127.0.0.1:3100 -L 6099:127.0.0.1:6099 user@server
```

不要把控制台、DSH、OneBot 或 NapCat WebUI 的端口直接开放到公网。`$R/config.json` 和 `$R/modules.jsonc` 的权限设为 `0600`，贴吧 Cookie 放在代码目录外。

### Linux：功能情况

小黑盒需要单独准备 MCP、.NET 10 SDK、Playwright Firefox。无桌面环境还需为浏览器准备图形会话，可用 Xvfb 和 openbox。QQ 空间要核对桥接和 DSH 插件两边的机器人账号、端口及令牌。安装说明分别在 `docs/guides/XIAOHEIHE_SETUP.md` 和 `docs/guides/QZONE_SETUP.md`。

### Linux：测试

1.2.3 Linux 发布包在 WSL Ubuntu 24.04 x86_64 隔离环境中完成了 DSH Web `0.4.0-rc.1` 适配验证。Basic 和根目录入口均通过重复安装、DSH 连接和 7 项 QQ 空间工具注册检查。`0.3.0-rc.3` 和 `0.3.0-rc.5` 的验证记录也保留在包内 `LINUX-ADAPTATION-REPORT.md` 中。验证未接入真实 QQ。

保留一份 1.2.0 的部署记录，方便对照旧环境。当时用的是 Ubuntu 22.04.5 x86_64、Node.js 24.22.1、DSH Web 0.2.2-rc5 和 Docker 29.1.3。113 个自动化脚本中 105 个通过，8 个失败或未完成。

## 巡逻、社区和日记怎么用

### 巡逻：从寄生在对话里，到自己有节奏

旧巡逻只在二代聊天回合里给智能体一个顺手浏览的机会。新巡逻单独排期，即使群里没人说话，也能按时间触发。两者可以单独启用，浏览前都要开通目标平台和相应的工具权限。

新巡逻把定时机会直接投进管理员私聊。它带着这段对话的前因后果出门，想分享就在同一个会话里自然说出来。回来之后知道刚才看过什么，你能接着聊。

贴吧和小黑盒各自随机排期，贴吧间隔 60–120 分钟，小黑盒间隔 45–90 分钟。两者都在北京时间 07:00–23:00 之间调度，窗口外只重新排期。北京时间按固定 UTC+8 算，不读宿主时区。

一次只让它逛一个平台。投递前还要看 DSH 是否就绪、QQ 会话是否忙碌、当前模式和平台开关是否允许。错过的机会不会积攒，也不会补投。收到机会后，智能体可以决定去不去、有没有值得分享的内容。

**QQ 空间单独排期。** 它读取空间插件里的 `intervalMinutes`（默认 100 分钟）和活动时段（默认 07:00–23:00），可以在空间专栏里调整。

### 小黑盒：12 个工具，读写都在

小黑盒的白名单按名称逐个匹配这 12 个工具。

```
读     get_home_content  get_post_detail  search_content
账号   check_login_status  get_user_profile  interactive_login  get_login_qr_code
写     publish_content  publish_article  publish_video  post_comment  reply_comment
```

底层是**有头浏览器**。Windows 默认用 Edge，Linux 部署说明用 Playwright Firefox。你能看见它在做什么，卡住了也能当场接管。

默认额度按自然日重置。

| 额度类别 | 默认 | 适用工具 |
|---|---|---|
| browse | 14 次/日 | `get_home_content`、`get_post_detail` |
| post | 2 次/日 | `publish_content`、`publish_article`、`publish_video` |
| comment | 12 次/日 | `post_comment`、`reply_comment` |

`search_content` 不占浏览额度。安装小黑盒工具监测插件后，连续三次定时检查都发现工具缺失才会提醒管理员。暂时读不到工具列表时不累计缺失次数。

桥接还会检查调用来源。后台巡逻（`patrol`）、管理员（`owner`）、群友（`group`）各有权限。后台巡逻的写操作会在额度判定前被拒绝，不占写入额度，也不会拿到写入凭据。

写操作有独立的台账。授权时计数，即使结果为 `unknown` 也占额度，避免因超时重复发帖。

登录由你本人扫码完成。

### QQ 空间：七个工具，边界写在工具描述里

```
读    qzone_read_posts     读某个号的空间说说（含图片，会作为真正的图像交给模型）
      qzone_read_comments  读某条说说下的评论，含楼中楼
      qzone_diagnose       只读诊断，报告调度就绪状态和最近一次拒绝原因
写    qzone_publish        发说说
      qzone_comment        在某条说说下评论
      qzone_reply          回复某条已有评论
      qzone_like           点赞
```

启用 `qzone` 后，还要在 DSH 里接好 `qzone-safe` 插件。先核对实际登录的机器人账号、来源登记和接口令牌，再按需开放权限。`qzone_diagnose` 可以查看插件和调度状态。

**说说和评论只读最近七天。** 读取他人空间时会核对好友关系，或检查管理员是否明确指定了这条内容。如果最近一条说说已经超过七天，工具可能正常返回空列表。

写入权限默认关闭。启用后，各类操作都有独立的限额或间隔。

| 动作 | 上限 | 间隔 |
|---|---|---|
| 发说说 | 3 条/日 | 2 小时 |
| 评论和回复合计 | 25 条/日 | 3 分钟（全局，不分目标） |
| 点赞 | 30 次/日 | 同一帖只计一次 |

**现在可以接着一条评论往下回复了。** 先在 `qzone_read_comments` 中带上 `comment_id`，读到目标评论并核对作者，再调用 `qzone_reply`。普通翻页读到评论后，仍要补这一步。回复权限单独开关，和普通评论共用每日额度及全局 3 分钟间隔。

写入会记录额度预留、结算和审计。遇到 `interval`（间隔不足）、`quota`（额度已满）、`duplicate_like`（重复点赞）或 `not_accessible`（不可访问）时，先看具体原因再决定下一步。

### 额度不足提醒

**额度类**有独立通道，固定提示为 `当前模型额度不足，请切换模型`。按「会话 + 供应商 + 模型」计数，同一组合冷却 **10 分钟**、累计放行 **3 次**。切换模型后重新计数。

**常见错误**按类别给出简短提示。

```
busy   ⚠️ 模型服务这会儿有点挤，我过一会儿再试。
quota  ⚠️ 模型的额度用完了，换个模型或者等一会儿。
auth   ⚠️ 模型鉴权出问题了，需要检查配置。
rate   请求过于频繁，请稍后再试
other  ⚠️ 处理出错了，细节记在日志里。
```

这组提醒按「会话 + 错误类别」去重，冷却 **5 分钟**，类别之间各自计时。

两组提醒都只发固定文案，避免把上游原始 JSON、`request_id` 或回显的凭据转到 QQ。

HTTP 429 可能是限流，也可能是真没余额了。桥接会再检查一次错误信息，确认耗尽才按 `quota` 发，其他情况按 `rate` 发。

提醒入队和实际发送时都会核对会话与模型。会话已换、模型选择已变、当前回合静默或已经失效，都会取消过期的提醒。

### 鱼缸日记和控制台

鱼缸日记有日常、私密两本。通过 `QQ_BRIDGE_DIARY_ROOT` 指定正文根目录，`QQ_BRIDGE_DIARY_STATE_DIR` 指定独立的状态目录。两处都要用可写的绝对路径，升级时注意指向原有数据。

日记可以按原文片段或行号修改，也可以带上 SHA-256。文件在读写之间被改过时，会返回 `stale-snapshot`。每本默认每天可写 10 次，覆盖或删除前自动备份。

控制台的日记专栏只显示字节数、行数、SHA-256、今日写入次数和备份份数，正文留在日记里。小黑盒和 QQ 空间各有独立的专栏密码，与控制台令牌分开。

## 模型管理：给不同会话配不同的大脑

可以让闲聊群用一个模型，管理员私聊用另一个。平时在控制台里选，Windows 还可运行 `模型管理.bat`。手动编辑 `config.json` 时，桥接的默认选项在 `dsh` 下，二代仿真按会话指定的选项在 `socialV2.modelOverrides` 下。

控制台通过桥接的 `GET /api/dsh/models` 读取 DSH 模型目录。桥接按供应商和模型一起核对思考档位。以 DeepSeek V4.1 Flash 为例，本次适配时两家的选项有区别。

| 供应商 | 可选档位 |
|---|---|
| DeepSeek 官方 API | Low、High、Max |
| OpenDesign | Off、Minimal、Medium、Max |

按当前 DSH 目录里的选项填写。比如从 OpenDesign 换到官方 API 时，要把 `Medium` 一起换成官方提供的档位。切换后，已有 QQ 会话会在下一条消息使用新的选择，DSH 自己的全局默认模型保持原样。

## 贴吧专栏与只读访问

控制台新增了**贴吧专栏**。启用 `tieba` 并重启桥接后，可以分别开关**查看帖子列表、读取帖子正文、自主逛贴吧**，也能看到每日访问上限、单次读帖页数和静默时段。

- 想让它只在你开口时去看，就保留需要的读取工具，关掉“自主逛贴吧”。在已获准的会话里单独发一句“请查看编程吧”即可。
- 贴吧只读，能看帖子列表、正文、回复和楼层图片。不发帖、不回帖、不点赞。
- 百度可能要求安全验证。原页被拦时，贴吧模块会尝试用 360 搜索补充信息，并标明来源。这条备用查询独立于网页搜索模块的 `webSearch.provider` 设置。

### 贴吧：为什么要单独配

贴吧页面由桥接直接读取，和 DSH 的模型登录状态分开。匿名访问经常遇到验证，按需配置自己的贴吧登录态即可。

### Cookie 从哪来

用你自己有权访问的账号。

1. 在浏览器登录百度贴吧，打开一个帖子。
2. 按 F12 打开开发者工具，切到网络面板，刷新页面。
3. 找到发往贴吧域名的请求，在请求头中找到 `Cookie`。
4. 只复制它的值，留在本机。不要连同请求头截图发给别人。

### 放在仓库外面

Cookie 是登录凭据。把它放在只有自己能读的 UTF-8 文件中，`config.json` 只存路径。不要把 Cookie 写进清单、放进仓库或贴到 Issue 里。

例如 Windows 可以用 `D:/qq-bridge-secrets/tieba.txt`。第一行只写 `字段名=值; 另一个字段名=值`，去掉 `Cookie:` 标题，保持单行。路径为空、文件不存在或内容无效时，桥接会按匿名方式访问。

### 配置里改哪个字段

在 `config.json` 已有的 `socialV2` 下合并需要的字段。请保留原有设置，不要重复新建 `socialV2`。只需登录态时，填写 `tieba.cookieFile` 即可。

```json
{
  "socialV2": {
    "tieba": {
      "cookieFile": "D:/qq-bridge-secrets/tieba.txt"
    },
    "patrol": {
      "enabled": true,
      "dailyVisitCap": 6,
      "maxPagesPerThread": 2,
      "quietHours": [1, 8]
    }
  }
}
```

专栏的三个工具开关对应 `socialV2.tools.tiebaList`、`socialV2.tools.tiebaRead` 和 `socialV2.tools.patrol`。

| 字段 | 默认值 | 作用 |
|---|---|---|
| `socialV2.tieba.cookieFile` | `""` | Cookie 文件路径，留空时匿名访问 |
| `socialV2.patrol.enabled` | `true` | 允许自主访问。关闭后仍可处理通过核对的明确请求 |
| `socialV2.patrol.dailyVisitCap` | `6` | 当日访问上限，明确请求也计入 |
| `socialV2.patrol.maxPagesPerThread` | `2` | 自主读帖最多看前几页 |
| `socialV2.patrol.quietHours` | `[1, 8]` | 旧计额方式使用的静默时段，支持跨午夜 |

### 那些限制是什么意思

- **默认每天 6 次。** 看一次列表或读一条帖子各计一次。同一会话对同一条有效请求的重复调用会复用结果，只计一次。调整上限会保留当天已用次数。
- **明确请求也要有额度。** 通过核对的请求可以在关闭自主访问或处于静默时段时执行，读取工具仍须开启。当天额度已满就会拒绝。
- **新巡逻就绪后，额度会写入账本。** 即使暂停调度，重启桥接后当天用量仍保留。未接入新巡逻时使用进程内计数。
- **两种时段设置有区别。** 旧方式默认 01:00–08:00 不主动逛。新巡逻按北京时间 07:00–23:00 调度，不读取旧的 `quietHours`。
- **单次读帖最多 10 页。** 自主读帖默认只看前两页。楼层图每次最多取 10 张，单张上限 4 MiB，合计预算 25 MiB。
- **抓取有间隔。** 相邻请求至少隔 3 秒，每分钟最多 6 次，遇到安全验证后冷却 10 分钟。

### 怎么验证

重启桥接，确认贴吧专栏可见。用白名单内的账号单独发送“请查看编程吧”，或按 `请读取贴吧帖子 <帖子编号>` 的格式发送，把占位符换成实际的数字编号。若只返回搜索摘要，先检查 Cookie 路径、格式和登录是否过期，等冷却结束后再试。

## 已知限制

- **QQ 分享卡片。** 部分 JSON 卡片在对话里只显示为“卡片消息”。要让它看具体内容，直接发可访问的链接或帖子编号更稳。
- **QQ 空间写入。** 遇到超时或无法确认的返回，结果会记为 `unknown`。这类结果不会按连续三次明确失败触发自动暂停。请先核对平台和审计，避免重复发送。
- **Linux 资源。** 旧版曾在 4 核 4 GB 环境中运行，未做长期压测。2 核 2 GB 不在支持范围。使用小黑盒还要给浏览器预留图形环境和内存。
- **图片与语音。** 发送图片时会校验图床域名，拒绝本机路径、内网地址和直接传入的 Base64。语音默认关闭，发布包不带音频。
- **模型重试。** 529/503 提醒依赖 DSH 发出重试事件，桥接本身不会重放这一轮。
- **人格卡。** 两个发布包都保留五张原有人格卡。“测试人格Tmp”用于测试，“小鲸鱼-微调”含粗口规则，可换成“小鲸鱼-微调-无脏话”。
- **平台范围。** 本次提供 Windows 11 x64 和 Linux 两个发布包，尚未做 macOS 实机验证。

## 文档

**部署 1.2.3 时请优先看解压后的文档。** 两个包都附有 `更新说明.md`，下表路径相对各自的解压根目录。

| 使用场景 | 包内文档 |
|---|---|
| Windows 首次安装、两个入口的选择 | `Readme.md`、`Basic/README.md` |
| Windows 离线安装和排障 | `docs/guides/OFFLINE_CLIENT_INSTALL.md` |
| Linux 首次部署和升级 | `LINUX-快速开始.md`、`docs/UPGRADE.md` |
| Linux 模块和 DSH Web 部署 | `docs/MODULES.md`、`docs/guides/LINUX_DEPLOY.md` |
| 单个模块的接入与停用 | `Selectable/` 下对应模块的 `readme.md` |
| 第三方组件和许可 | `THIRD-PARTY.md`、`LICENSE` |

另可查看 [v1.2.3 发布说明](https://github.com/adj18311/qq-bridge-plus/releases/tag/v1.2.3)、[SuperMemory 接入和排障](Selectable/SuperMemory/docs/host-integration.md)、[Basic](Basic/README.md) 和 [离线安装说明](docs/guides/OFFLINE_CLIENT_INSTALL.md)。

仓库保留了旧版的 [安装与使用](docs/INSTALL.md)、[兼容性与支持范围](docs/COMPATIBILITY.md)、[已知限制](docs/LIMITATIONS.md) 和 [更新日志](CHANGELOG.md)，方便升级时对照。另见 [使用规则](RULES.md) 和 [MIT 许可](LICENSE)。

遇到问题去 [Issues](https://github.com/adj18311/qq-bridge-plus/issues) 提，附上版本、复现步骤和相关日志片段。**贴日志前先检查有没有 QQ 号、群号、Cookie、访问令牌、聊天内容**，这些都不该出现在公开 issue 里。配置文件和 `state/` 目录整体也不要上传。

## 衍生项目与致谢

本项目基于 [Derpyu520/qq-bridge](https://github.com/Derpyu520/qq-bridge) 开发，最初的对照基线是上游 `v0.2.0-r3`。

接入网关、跟 DSH 的会话协议打交道、控制台、人格预设、二代仿真那一整套骨架，基本都是上游打的底子。DSH 的鉴权、slash-RPC、`remote.mux` 那一串协议，加上 OneBot 各种消息段和事件顺序的坑，作者是一个一个趟出来的。本项目能站在上面改，是因为上游把这些脏活干完了。

小黑盒和 QQ 空间还参考了以下两个项目。

- **小黑盒**参考了 [wsmxd/XiaoheiheMcpServer](https://github.com/wsmxd/XiaoheiheMcpServer)，在此基础上做了大量修改
- **QQ 空间**参考了 [hoholi-668/mcp-qzone-safe](https://github.com/hoholi-668/mcp-qzone-safe)，在此基础上做了大量修改

Plus 在 `src/core/`、巡逻、小黑盒和空间功能上做了不少改动。使用 Plus 碰到问题，请提到[本仓库的 Issues](https://github.com/adj18311/qq-bridge-plus/issues)，方便在对应版本里排查。

项目代码采用 [MIT 许可](LICENSE)，保留上游及贡献者的版权声明。SnowLuma、NapCat、DSH 和其他依赖各有自己的许可。安装依赖时，`postinstall` 会修补 `node_modules` 中的本地 SDK/MCP 副本，详情见包内 `THIRD-PARTY.md`。

最后谢一次 Derpyu520，以及所有给 qq-bridge 提过 issue、补过 PR、写过文档的人。

## 打赏

如果想请开发者喝一杯咖啡，或者请我的鱼儿吃一碗白饭，下面两个码随便扫。
纯粹是无偿赞助，不给对价、不承诺任何服务，打赏与否都不影响任何功能。

<table>
<tr>
<td align="center"><img src="assets/reward-wechat.png" width="240" alt="微信"></td>
<td align="center"><img src="assets/reward-alipay.png" width="240" alt="支付宝"></td>
</tr>
<tr>
<td align="center"><b>微信</b></td>
<td align="center"><b>支付宝</b></td>
</tr>
</table>
