# Basic 布局 qzone-safe 插件接入

本目录是 DSH 插件，入口为 `index.mjs`；`Selectable/QZone` 是桥接控制台模块，两者各自装配。只接入控制台模块不代表 DSH 插件已安装或写入链已就绪。

## 文件布局

本插件依赖 `Basic/src` 和共同父目录的 `shared`，不能单独复制插件目录或只复制 Basic 子树：

```text
Portbridge/
  Basic/
    plugins/qzone-safe/   # 本插件、package.json、cordis.patch.yml
    src/                 # 清单列出的共享运行时与策略文件
  shared/                # 与 Basic 同级，不能移到 Basic/shared
```

例如 `source-register-listener.mjs` 使用 `../../../shared/qzone-source-register-protocol.mjs`。需要保留的既有运行源码和包元数据见 [Basic 布局清单](../../../docs/install/qzone-safe/Basic-closure.csv)，共 66 项；路径均相对 `Portbridge/`，包含 SHA-256。其中包含本 README。不要把文件摊平或从开发仓库借缺失文件。根入口使用[另一份接入说明](../../../plugins/qzone-safe/readme.md)，不要混用两套相对路径。

## 宿主与接口

- `qzone-safe` 已修复 DSH 0.3.0-rc.3 和 0.3.0-rc.5 的工具注册兼容性问题，保留原有的 0.2.x 支持范围和 0.3.0-rc.2。0.3.0-rc.4 未实测。插件的 `engines.dsh` 与 `@deepseek-ai/dsh-tools` 依赖范围一致。DSH 加载外部链接插件时可优先使用宿主提供的依赖，因此还需在宿主中核对实际注册结果。
- 插件包的 `main` 为 `./index.mjs`。现有 DSH loader 应引用 `Basic/plugins/qzone-safe` 的实际包目录；本候选尚无已验证的独立宿主安装命令。
- `cordis.patch.yml` 只是默认 `enabled: false` 的模板，不会自动应用到 DSH profile。启用前需分别准备现有 runtime、来源登记与所用审批通道的接口和配置；不要把令牌或账号数据写入模板。
- 插件未启用时不注册业务工具或事件。模块 `ready`、工具注册、来源证据和最终写入授权分别检查；不能因控制台可打开而认定写入已通过。

保留既有状态数据。控制台模块与本插件分别装卸，以停止对应进程并重启为边界，不承诺热插拔。移除模块或插件不表示删除数据。

### Windows 安装预检（只查本机依赖，不启动宿主）

先保持插件和桥接模块关闭。此布局按上文保留完整文件树。通过宿主的插件依赖管理提供匹配的 peer 及其依赖；使用 DSH 0.3.0-rc.3 或 0.3.0-rc.5 时，确认宿主实际解析到同版的 `@deepseek-ai/dsh-tools`。宿主安装目录里有该包，不代表外部插件目录可以解析它。不要把历史测试目录、临时目录联接或绝对路径当作安装步骤，也不要直接在插件目录安装开发依赖。

在 **本说明所在的插件目录** 打开 PowerShell，用与宿主相同的 Node 环境运行：

```powershell
@'
import { preflightQzoneTools } from './native-tool.mjs';
const check = await preflightQzoneTools();
console.log(check.ok ? { version: check.version, entry: check.entry, defineTool: typeof check.defineTool } : check.error);
if (!check.ok) process.exitCode = 1;
'@ | node --input-type=module -
```

路径只在本机核对，不要原样转发。若宿主有独立解析环境，以实际装配结果为准。缺包或传递依赖加载失败报 `dsh-tools-unavailable`，版本不符报 `dsh-tools-incompatible`，导出无效报 `invalid-tool-factory`。注册失败报 `tool-registration-failed`，撤回已注册项，不启动来源监听。修正依赖后正常重启，再确认解析和监听均正常。

保持真实读写关闭，在隔离环境分别确认两个 QQ 预设都看到且仅各出现一次：`qzone_diagnose`、`qzone_read_posts`、`qzone_read_comments`、`qzone_publish`、`qzone_comment`、`qzone_reply`、`qzone_like`。只调用本机诊断，核对 `ready`、`dispatchAvailable`、`generationBound`、适配器数量和 `sourceRegister.listenerStarted`。诊断里的 `tools` 只计六个业务工具。进程 active、端口监听或预检成功都不等于授权或真实业务读写通过。

## 保留文件与验收范围

清单包含兼容文件 `write-permit-via-bridge.mjs` 及其目标 `Basic/src/qzone-write-permit-ipc.mjs`。`host-assembly.mjs` 已退出这套旧 permit 装配，不应因此重新启用旧 permit listener。

[静态扫描记录](../../../docs/install/qzone-safe/static-findings.txt)按本布局的全部插件文件为起点，递归核对了字面量相对导入和本地 URL 路径。正则扫描只能确认识别出的引用，无法覆盖任意运行时拼接。除 Node 内建模块外，还需由宿主提供匹配的 `@deepseek-ai/dsh-tools`。

安装清单按本版文件逐项核对 SHA-256，包含本说明。文件齐全不能证明匹配宿主已加载插件，也不会开启空间写入。

## 首次装配和旧库升级

插件自装配使用 `assembly.stateDir` 下的 `qzone-plugin-state.sqlite`，除非显式指定了 `stateFile`。桥接读取通知和管理状态时应指向同一份插件库。升级前正常停止对应服务，保留原配置和整个状态目录。

新库从 `assembly.initialState` 获取权限。必须明确给出 `enabled`、`readAllowed`、`writeAllowed`、`accessPaused`、`writePaused` 五个布尔值和 `tools` 对象。按需读取说说或评论时，对应的 `read_posts` 或 `read_comments` 也要获得授权。插件会准备读取记录、结算结果、审计、通知队列、连续失败计数及浏览计数。浏览日期按北京时间计算。

完整控制台还要配置六个工具的开关、限额 `limits`、额度账本 `ledger`、巡逻间隔 `intervalMinutes` 和活动时间 `activeStart`、`activeEnd`。管理操作还需有效的恢复探测状态 `probe`。插件不会推断这些配置，也不会自行打开写入或巡逻。仅为解决初始化问题时，请保留原权限。

已有库沿用原设置，不会用新配置覆盖。缺失的通知队列可补为空队列，已有待发通知和未结算操作保持原状。旧版若在读取前失败，升级会保留已登记的防重标记，不会重发请求或补记成功。账号冲突、字段类型损坏，或已有使用记录却丢失关键计数时，插件会停止加载。请根据报错核对库路径和备份，保留现场。不要清空账本、删除数据库或把待处理记录改成成功。

## 连接要求与读取结果

默认自装配启用读取时需要配套的桥接及其受认证的 `/api/qzone/connection`。明确使用 `read-only`、省略模式和使用 `enabled` 均适用。请成套部署对应布局的桥接、插件和清单内依赖。旧桥接缺少该接口或身份不匹配时，本次来源登记或读取会被拒绝。不要因此开启写权限。

插件在来源登记、派发及两次好友身份核验后检查连接。若账号、桥接实例或连接代次已变化，旧请求不能带出正文。未能复核已发出读取的结果时可能结算为 `unknown`，保留审计，不自动重发。普通读取仍要求好友证明，目标与当前账号相同也不免检。近七天按读取时间向前滚动 168 小时，包含下限。成功且列表为空只表示本次没有返回符合条件的内容。

以上在本版根布局和 Basic 上使用真实插件代码、临时 SQLite、合成连接与平台响应验证。旧版实机记录不能证明本版的跨宿主撤销、真实切号或平台请求在途行为。


## 同账号重连恢复（2026-12-09 修复）

默认自装配插件通过现有受认证的 bridge 连接查询接口读取当前连接。发现连接代次或 bridge 实例更换后，旧来源与旧工具保持失效；下一次来源登记确认仍为原配置账号时，插件会退役旧装配、等待在途结算，再在同一状态文件上创建新的来源代次和工具句柄。已有 agent 只接收后续真实事件，不补造历史来源事件。

- 不需要为同账号正常重连手动重载插件；连接查询暂不可用时仍拒绝本次登记，后续登记可重试。切换账号不会自动改写配置身份或接管原账号数据。
- 额度、发帖间隔、暂停状态和已有审计继续保留。尚未外发的旧请求不能因审批迟到而放行；已外发操作按既有成功或未知结果结算，不重发、不承诺撤回或退还额度。
- 停止先撤销接收和旧来源，再等待已启动的派发完成审计后关闭状态库。停止期间的登记不会重新发布工具。
- 外部注入 runtime 的所有权不变，本恢复逻辑只重建插件自己的默认装配；不提供运行中切换配置或热插拔保证。

旧版两种布局各留有 10 项插件入口合成证据，覆盖恢复、拒绝、结算及停止。后续复验另行记录。

现有来源登记帧仅携带 sessionId、requestId、origin，不携带帧产生时的连接代次。因此不能把本修复表述为“任何历史延迟登记帧都已识别并拒绝”；真实跨宿主链路仍须按实际接口验收。
