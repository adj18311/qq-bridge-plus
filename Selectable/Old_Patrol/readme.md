# 旧巡逻（Old_Patrol）模块

## 用途与边界

`old-patrol` 是聊天回合内自主浏览的提示模块：它向选定的 `qq-chat-v2` 预设发布一段提示，说明模型可在已经开始的 QQ 会话回合中自行决定是否使用当前可用的平台工具浏览。它不是定时巡逻器，也不创建巡逻机会、QQ 会话、平台工具或发送任务。

提示明确禁止把该能力当作用户请求的入口、写入或互动授权，也不绕过各平台的来源、权限、时段和额度门禁。用户明确请求与模型自行决定的浏览应区分。模块仅提供提示片段，实际能否浏览取决于宿主是否接入并提供相应平台工具。

## 入口和接口

模块 ID 为 `old-patrol`，目录为 `Selectable/Old_Patrol/`，入口为 `Selectable/Old_Patrol/index.mjs`。入口导出 `manifest` 与 `create({ staging })`。`create` 返回带 `start()` 的对象；`start()` 从 manifest 读取提示标题、预设列表和片段路径，并调用宿主的 `staging.prompts(...)` 注册。若暂存区未提供 `prompts` 或注册失败，异常交由模块注册表的启动处理，模块会标为 unavailable，已暂存内容不会发布。

清单声明 `requires` 和 `requiresBase` 都为空；`tieba`、`xiaoheihe` 仅列在 `optional` 中，不构成启动硬依赖。提示片段文件是 `prompt/qq-chat-v2.yml`，只面向 `qq-chat-v2` 预设。

## 接入、启停与配置

1. 将 `Old_Patrol/` 目录放入实际 `Selectable` 根目录。
2. 在装配器实际使用的 `modules.jsonc` 的 `modules` 数组中查找 `id: "old-patrol"`。两布局样例 `config/modules.sample.jsonc` 与 `Basic/config/modules.sample.jsonc` 均已有 `old-patrol` 条目（`enabled: false`，`entry: "Old_Patrol/index.mjs"`）：使用实际清单时优先将该条目设为 `enabled: true`，并核对 `entry` 指向 `Old_Patrol/index.mjs`；不要再追加同 ID 条目。只有清单里没有 `old-patrol` 条目时才新增，下面的对象仅是缺项时的格式示例。默认位置由当次进程的 `basicRoot` 决定：根目录入口未设置路径覆盖时通常是 `<projectRoot>/config/modules.jsonc`；Basic 目录入口默认以自身目录为 `projectRoot`，因此是 `<Basic 根>/config/modules.jsonc`。若两个入口应共用一份清单，需设置一致的路径上下文；目标布局通常显式设置绝对路径 `QQ_BRIDGE_PROJECT_ROOT=<共同父目录>` 与 `QQ_BRIDGE_BASIC_ROOT=<共同父目录>/Basic`。也可用绝对路径环境变量 `QQ_BRIDGE_MODULES_CONFIG` 指定清单文件。

   ```json
   { "id": "old-patrol", "enabled": true, "entry": "Old_Patrol/index.mjs" }
   ```

   `entry` 相对 `Selectable` 根解析。目录名 `Old_Patrol` 与模块 ID `old-patrol` 不同，建议显式写出 `entry`。
3. 停止并重启桥接进程应用更改；注册表不提供运行中热装卸。设 `enabled: false` 可保留条目但不激活，或移除该条目使模块成为 not-integrated。
4. 本模块没有独立业务配置文件，也不要求填写 `config` 字段。启用它不会打开平台能力或调整平台权限、巡逻开关、额度与时段；这些仍由基础层和各平台模块负责。

未在清单中声明时，模块为 not-integrated，不会发布其专属提示。清单声明但入口目录或文件缺失时，模块为 unavailable，不发布提示；导入失败、manifest 身份不匹配或启动失败也会导致 unavailable。其余模块可独立继续装配。若 `qq-chat-v2` 预设没有被选择，本模块的片段不会进入其他预设。

## 背后机制与耗时

模块启动时只把 manifest 中声明的提示片段登记到注册表暂存区；启动成功后由宿主统一发布。模块不创建 timer、socket、HTTP 路由、平台连接或子进程，也没有独立 stop 工作要做。当前实现不会自行触发巡逻；是否按提示行动属于模型在正常会话回合中的行为，平台工具仍由宿主提供并执行既有门禁。

本模块没有定时或批处理任务，因此没有可给出的固定处理耗时。实际装配时间随宿主启动及其他模块而变，请按目标环境自行评估；这里不作耗时承诺。

## 源码依据与未验证项

源码依据：`index.mjs`、`manifest.json`、`prompt/qq-chat-v2.yml`；入口定位和依赖/启动失败状态见 `src/app/assemble.mjs` 与 `src/core/module-registry.mjs`。设计要求参照 D15：README 说明作用、接入、耗时、机制、接口、配置与依赖。

本说明按 N2 候选源码静态整理。本次未启动桥接、未调用真实模型或平台工具，也未验证安装清单在目标部署中的路径、提示被模型遵循情况或生产装配；不要把它当作巡逻调度或真实平台能力已验收的证据。




