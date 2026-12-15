# Basic 基础宿主

## 职责

`Basic/` 提供基础桥接宿主与可选模块装配基础。桥接入口 `src/bridge.js` 负责连接宿主运行时并调用 `src/app/assemble.mjs` 装配选中的模块；`src/core/module-registry.mjs` 维护模块状态及暂存发布。装配器按模块清单解析入口、manifest 与依赖，再检查所需基础能力并运行模块生命周期。模块只有成功启动后才发布暂存的工具、路由、控制台描述、任务和提示。

可选模块各自位于 `Selectable/<目录名>/`，不是 Basic 的静态必需依赖。每个模块的用途、接口、配置和边界见其 README：

- Diary：[Selectable/Diary/readme.md](../Selectable/Diary/readme.md)
- GIF：[Selectable/GIF/readme.md](../Selectable/GIF/readme.md)
- New_Patrol：[Selectable/New_Patrol/readme.md](../Selectable/New_Patrol/readme.md)
- Old_Patrol：[Selectable/Old_Patrol/readme.md](../Selectable/Old_Patrol/readme.md)
- QZone：[Selectable/QZone/readme.md](../Selectable/QZone/readme.md)
- Tieba：[Selectable/Tieba/readme.md](../Selectable/Tieba/readme.md)
- Web_Search：[Selectable/Web_Search/readme.md](../Selectable/Web_Search/readme.md)
- XiaoHeiHe：[Selectable/XiaoHeiHe/readme.md](../Selectable/XiaoHeiHe/readme.md)

## SnowLuma

源码仓库仅保留 SnowLuma 的 EULA 和隐私说明。使用仓库源码时请自行准备 OneBot v11 服务。

Windows 发布包中，SnowLuma 2.3.4 的原版文件位于 `Basic/snowluma2.3.4/`，目录内保留其启动器、依赖、EULA 和隐私说明。启动器使用相对路径，运行时应以该目录作为当前工作目录。该目录附带 `node.exe`；在 Windows 命令提示符下以该目录为工作目录时，启动器的 `node` 命令通常会先找到它。所使用的 Node 版本须满足同目录 `check-node-version.cjs` 的要求。运行配置和账号数据由实际使用环境管理，不包含在本包中。 独立许可文件的情况见[随包记录](../THIRD-PARTY.md)。

桥接的 `snowluma.homeDir` 和 `snowluma.launcherPath` 可分别指向实际 SnowLuma 目录及其 `launcher.bat`；`httpUrl` 和 `wsUrl` 应与该实例启用的 OneBot 端点一致。桥接也可能读取 `SNOWLUMA_HOME`、`SNOWLUMA_HTTP_URL` 和 `SNOWLUMA_TOKEN` 等环境变量，部署时请检查它们是否指向同一实例。不要将账号密码或令牌写入示例文件。

SnowLuma 文件身份已核对。已有独立 Basic 实机记录，不代表每个用户的新安装或登录均已验收；请按[根目录首装说明](../WINDOWS-安装指南.md)操作。

## 模块清单与路径

本包提供两份样例：根目录布局的 [`config/modules.sample.jsonc`](../config/modules.sample.jsonc)，以及 Basic 布局的 [`Basic/config/modules.sample.jsonc`](config/modules.sample.jsonc)。它们仅为样例，不会自动作为清单加载；所有条目当前均为 `enabled: false`。请按部署布局把样例另存为实际 `modules.jsonc`，不要覆盖已有实际配置；若已有清单，应合并所需条目、启用现有 ID 并核对 `entry`，不要添加重复 ID。样例中的 `entry` 相对 `selectableRoot` 解析，且目录大小写须与路径一致。

实际清单默认路径是 `<basicRoot>/config/modules.jsonc`。`basicRoot` 默认等于当次进程的 `projectRoot`。因此根目录桥接入口在未设覆盖时默认使用 `<projectRoot>/config/modules.jsonc`；直接运行 Basic 脚本且不设路径时，入口的 fallback `projectRoot` 是 Basic 目录自身，默认使用 `<Basic 根>/config/modules.jsonc`。 使用 Basic/start.bat 时，它会显式设置共同项目根与 Basic 根，不能把这两种情况混为一谈。

当实际布局是共同父目录下分别放置 `Basic/` 与 `Selectable/`，并要求根入口和 Basic 入口使用同一清单时，应给两个进程提供一致的绝对路径上下文，例如：

- `QQ_BRIDGE_PROJECT_ROOT=<共同父目录>`
- `QQ_BRIDGE_BASIC_ROOT=<共同父目录>/Basic`
- 可按需设置 `QQ_BRIDGE_SELECTABLE_ROOT=<共同父目录>/Selectable`
- 或直接用绝对路径 `QQ_BRIDGE_MODULES_CONFIG=<实际 modules.jsonc 路径>` 覆盖清单文件位置

路径解析规则见两个布局各自的 `src/app/paths.mjs`。新路径覆盖要求绝对路径；实际路径不以当前工作目录或“是否看见 Basic 目录”自动推断。`QQ_BRIDGE_MODULES_CONFIG` 优先于 `basicRoot/config/modules.jsonc` 默认值。两入口应确保指向同一清单，否则可能装配出不同模块组合。

## 启停与状态

共同项目根目录的 `start.bat` 启动的是根目录的 `src/bridge.js`；需要使用 Basic 入口时，应选择 `Basic/start.bat`，它启动 `Basic/src/bridge.js`。两种入口的默认模块清单位置可能不同，实际接入内容应分别核对。

首次安装请在共同项目根打开 PowerShell，先运行 `.\install-offline.cmd --verify`，再运行 `.\install-offline.cmd`。保留 `offline` 目录与完整程序树。详见[离线安装说明](../docs/guides/OFFLINE_CLIENT_INSTALL.md)。本包不带已安装的 `node_modules` 或真实配置。用户自行安装兼容 DSH，并按[首装说明](../WINDOWS-安装指南.md)配置桥接、MCP 与预设。

模块清单变更后需重启桥接进程；模块注册表不提供运行中热插拔。`Basic/start.bat` 会定位共同项目根与 Basic 根，调用现有 ACL 处理脚本，然后以守护模式启动 `Basic/src/bridge.js`；异常退出后按原启动器规则重试。该启动器需要从 PATH 找到满足项目要求的 Node（当前 `package.json` 要求 `>=22.13.0`），不会自动使用 SnowLuma 目录内的 `node.exe`；若 Node 不可用，启动器会持续重试。该入口已有后续双布局原生离线日记链与真实批处理四场夹具记录；这些不等于真实账号、完整宿主或 root 实机验收，也不覆盖独立 restart.bat。

现有 ACL 处理脚本针对项目根目录中的 `config.json` 和 `state`；如果通过环境变量将配置或状态放到其他位置，需另行管理这些位置的访问权限。

注册表区分 `not-integrated`、`disabled`、`unavailable` 与 `ready`：清单未选中为 not-integrated；有条目但 `enabled: false` 为 disabled；入口缺失、导入失败、硬依赖或基础能力未就绪、`create`/`start` 失败等情况会标为 unavailable；成功启动才是 ready。未 ready 的模块不会发布其暂存内容。不可用不等于未接入，诊断和路由行为由对应装配器及模块负责。

## 运行核对

首次接线时先检查本机控制台可用、白名单只含已获准会话、DSH 和 OneBot 连接正常，再按需启用模块。`ready` 只表明模块完成装配，外部服务登录、权限及业务可用性须分别核实。QQ 空间的读取和写入都要遵循[模块说明](../Selectable/QZone/readme.md)中的授权规则。升级前请保留完整的外置配置、运行状态、日记和额度数据。
