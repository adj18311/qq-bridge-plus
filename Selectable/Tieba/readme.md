# 贴吧（Tieba）模块

> 本文件说明【人工如何接入】。本目录不含任何一键接入/启用脚本。

---

## 一、这个模块负责什么

- 贴吧只读工具：`qq_tieba_list`、`qq_tieba_read`
- 两条 HTTP 只读端点：`/api/socialV2/tieba/bar`、`/api/socialV2/tieba/thread`
- 后台巡逻（贴吧侧）：日限额、静默时段、钳制页数、账本记账
- 平台提示片段：`prompt/qq-chat-v2.yml`（仅 `qq-chat-v2` 预设）

## 二、这个模块**不**负责什么

- 会话、令牌、模式准入、工具开关 —— 全部由基础服务提供
- 控制台鉴权 —— 由 `isConsoleAdminRequestV2` 提供
- 数据目录 —— 由宿主通过 `ctx.stateDir` 注入
- 别的平台 —— 与 QQ 空间、小黑盒、日记无关

---

## 三、接入方式（人工操作，无自动化）

### 前置条件：宿主需先提供 `tieba` 聚合能力

✅ **该能力已在基础层实现。** 现状：

```
manifest.json 声明 requiresBase: ["http", "session-auth", "tieba"]
根与 Basic 的 src/app/assemble.mjs 均有 SERVICE_AVAILABILITY 的 tieba 探针；
BASE_SERVICE_NAMES 包含 tieba，serviceNamesOf('tieba') → ['tieba']。
其他能力及注入字段以对应布局的这两处源码为准。

src/bridge.js:
  createTiebaServiceFacade()  组装服务的嵌套 facade（包括 runTiebaDirect）
  assembleModules 注入处条件展开：facade 为 null 时整键缺席
  ⇒ assemble 的 tiebaFacadeAvailable 探针取到 undefined ⇒ 判 false
  ⇒ missing-base-capability（fail-closed，不造假 ready）
```

**历史验证记录**（隔离合成清单 + 临时状态，未碰真实配置；不代表当前候选整体验收）：
```
完整 facade      → ready
缺 tieba 能力    → unavailable / missing-base-capability
facade 形状残缺  → unavailable / missing-base-capability
空清单           → 无 tieba 结果（未接入不受影响）
```

旧版 Basic 实机已验证一次明确请求的计额、平台拦截后的搜索降级及后续满额拒绝。当前修订使用本地替身验证，未重新访问平台。
   静态时序已核实：装配点晚于服务登记点，方向正确。

如果宿主侧尚未提供 `tieba` 能力（例如移植到不同布局），需完成以下三项：

```
1. src/app/assemble.mjs 的 SERVICE_AVAILABILITY 增加 'tieba' 探针
2. 同文件的 serviceNamesOf 增加 case 'tieba': return ['tieba']
3. src/bridge.js 的 services 注入块（约 :1266-1279）增加：
     tieba: <createTiebaServiceFacade() 的产物>
```

### 接入步骤

```
1. 先检查 <basicRoot>/config/modules.jsonc 的 modules 数组是否已有 id 为 `tieba` 的条目。已有时将该条目设为 `enabled: true`，并将 `entry` 核对/设为 `Tieba/index.mjs`；仅在没有该 id 时才新增：
      { "id": "tieba", "enabled": true, "entry": "Tieba/index.mjs" }

2. 重启桥接进程。本模块**不支持热插拔**。

3. 装配入口 src/app/assemble.mjs 会：
     · import 本目录的 index.mjs
     · 调 create(ctx) → start()
     · 把 staging 里的 routes / tools / prompts 一次性发布

4. 验证接入是否成功：
     · registry 里 tieba 应为 ready
     · 控制台应出现贴吧工具开关
     · 若为 unavailable，查 reason：
         missing-base-capability ⇒ 上面的三项基础层改动未做
         其它 reason ⇒ 看 bridge 日志的模块诊断行
```

### 撤回接入

```
把 modules.jsonc 里那一行的 enabled 改成 false，或整行删掉，然后重启。
注意：撤回 ≠ 删除数据。state/ 下的巡逻账本原样保留。
```

---

## 四、文件清单

```
index.mjs                  模块入口：manifest 导出 + create/start + 控制台专栏登记
manifest.json              模块声明（id / requiresBase / mcpTools / promptFragments）
tools.mjs                  两个 MCP 工具的注册与 handler
routes.mjs                 两条 HTTP 端点
patrol.mjs                 后台巡逻闸门（双轨：ledger / legacy gate）
tieba-lib.mjs              贴吧抓取与解析（纯函数 + 抓取编排）
tieba-patrol-ledger.mjs    巡逻账本（持久化）
tieba-patrol-adapter.mjs   巡逻适配层
console/section.html       控制台专栏的区块标记（三个开关）
console/panel.js           控制台专栏的面板脚本（读写 socialV2.tools）
prompt/qq-chat-v2.yml      平台提示片段
```

---

## 五、控制台面板（接入后自动出现）

本模块**自带**控制台专栏，不需要改基础层的 `public/console.html`。

### 什么时候出现

| 状态 | 控制台里的贴吧专栏 |
|---|---|
| 未接入（`modules.jsonc` 里没有 tieba） | **完全不出现** —— 没有导航项、没有区块、没有面板脚本请求 |
| 已接入但 `enabled:false` | 同上（登记为 disabled，不发布任何 console 描述） |
| 已接入且 ready | 出现 |
| 已接入但启动失败（unavailable） | **不出现** —— `consoleManifest()` 只遍历已发布（`published`）的模块 |

依据：`src/core/module-registry.mjs` 的 `consoleManifest()` 只输出 `registrationsOf("console")` 的结果，
而后者只遍历 `published`（只有 `start()` 成功的模块才进）。
⇒ 「未接入模块不得留下专栏、入口或后台请求」（设计卡 D05）由机制保证，不靠人工清理。

### 面板能做什么

只有三个开关，语义与原 `public/console.html` 的三行完全一致：

| 开关 | `socialV2.tools` 键 | 关掉后的效果 |
|---|---|---|
| `qq_tieba_list` | `tiebaList` | 调该工具返回「工具未启用」 |
| `qq_tieba_read` | `tiebaRead` | 同上 |
| 自主逛贴吧（巡逻） | `patrol` | 自主访问被拒；直接请求须满足下述来源、权限及额度条件 |

**面板不发起任何贴吧抓取。** 它只读写 `/api/socialV2/config`，
不调 `/api/socialV2/tieba/bar` 或 `/thread`，也不读 cookie。
工具或管理接口的读取请求由模块路由处理；面板本身不代替读取请求。

### 直接请求与宿主接口

模型带当前 agent token 调用贴吧工具时，`reason=user` 只是路由参数，不是授权凭据。
目前支持窄范围的直接表达，例如“请查看原神吧”或“请读取贴吧帖子 123456”。
bridge 必须先记录可识别的原始单段文本消息，再由 `qq_get_unread_messages` 或
`qq_wait_for_messages` 实际返回该消息，才能绑定当前会话、token、消息序号和本地 generation。
仅有提示上下文、模型自报理由或引用文字不足以替代该绑定。

宿主提供 `services.tieba.runTiebaDirect(key, token, action, target, operation)`：
`action` 为 `bar` 或 `thread`，`target` 为指定吧名或帖子 ID；未匹配可信记录时返回 `null`，
路由按自主访问判定。匹配时执行 `operation(isStillValid)`，抓取前、抓取后和共享结果交付前复核权限。
同一记录的并行/重复调用复用执行结果；会话或本地 generation 失效后不能继续当作有效绑定。
该模型路径仅允许所请求目标的第一页，仍须通过工具开关、会话准入和日额度检查。
具体生命周期以 bridge 及 `src/core/tieba-direct-requests.mjs` 中的 delivery tracker 为准。

管理路径另有既存契约：不带 agent token 和 `x-agent-call` 的请求，必须先通过 bridge
外层控制台 token 鉴权。其 `reason=user` 不经过上述模型消息 tracker，也不受模型回调
专用的第一页限制；其他路由参数、权限和额度校验仍执行。不要把管理路径当成模型授权方法。

可信 direct 在两种门禁下都计额，仅绕过自主访问开关和静默时段。
后台巡逻启用或 New_Patrol 已就绪时使用持久化账本；两者均不满足时使用 legacy gate 的
当前进程内计数，重启后该内存计数不保留。这不增加管理员免额规则。

### 并发和日志

同一巡逻实例的持久化账本只做一次并发初始化，吧列表和帖子正文共用当日额度。加载失败时，同批请求全部拒绝。后续新请求可以在账本恢复后重新加载。此约束不提供多个桥接进程同时写同一账本的保证。

撤权后不再返回在途正文和来源。已经发生的访问保留计额与日志，不再触发汇报或参与发言归因。日志按 UTF-8 字节偏移复核完整原行，只有匹配时才把 `silent` 更新为 `spoke`。沿用最近一条记录和十分钟窗口。


### 生效时机

- 三个开关存在 `config.json` 的 `socialV2.tools` 里，保存后**立即生效**（不需要重启桥接）。
- 但已注册给 DSH 的工具 schema 要彻底从工具清单消失，需**等下次重启 DSH**。
- 面板只在切到该专栏时读一次配置，离开不轮询、不预设定时器。

---

## 六、本模块的布局约定

本目录通过包根 `shared/` 目录使用基础共享实现；该路径在根开发布局与 Basic/Selectable 同级布局中保持一致。

```
tieba-lib.mjs:28   from '../../shared/safe-fetch.mjs'
tieba-lib.mjs:35   from '../../shared/image-host-policy.mjs'
tieba-patrol-ledger.mjs:44  from '../../shared/core/background-patrol-state.mjs'
tools.mjs:30       from '../../shared/qq-model-view.mjs'
```

共享 helper 的实现位于包根 `shared/`；`src/` 与 `Basic/src/` 的旧路径仅作兼容 re-export。

---

## 七、已知限制

> 本节于 2026-12-03 按实际进展重写。原七条里有四条已不成立，逐条标注。

- ~~**未验证**：本模块落地工作副本后，未做运行时加载验证~~
  ⇒ **已变更**：模块已在隔离装配中验证 `isReady(tieba)=true`（`assembleModules` + 真实 `Selectable/Tieba`，不起 server）。
- ~~**未验证**：接入后是否 ready（需先补 tieba 能力项）~~
  ⇒ **已成立**：基础侧 `createTiebaServiceFacade()` 提供 `tieba` 能力，模块 `requiresBase` 可满足。
- ~~**两套并存**：`src/tieba-lib.js` 与模块副本并存~~
  ⇒ **已清退**：A 切片已物理删除基础层两份副本。现行事实是：
  · tieba-lib 真源 = `Selectable/Tieba/tieba-lib.mjs`
  · `src/` 下已无 tieba-lib（已清退），不再有「基础层版本」
  · 脚本一律指向 `Selectable/Tieba/`
- ~~**bridge.js 仍有 90 处 tieba 引用**，未迁移~~
  ⇒ **已移除**：t17 物理删除贴巴 bridge 内联分支（bar/thread 端点 + 巡逻块，净删 475 行）。

### 仍然成立的限制

- **合成验证与实机范围不同**：已有隔离 HTTP、真实模块路由和假抓取下的双布局八组合记录，
  覆盖来源绑定、直接请求计额和额度耗尽；未证明真实 DSH 工具消费、平台抓取或删除前后所有行为等价。
  开发证据位于工作区 `tasks/N2-direct-implementation-20261207/old-new-switch-direct.*`，交付包不含这些测试。
- **控制台面板未在真实浏览器里点过**：本面板的 DOM 契约照 `Selectable/Diary/console/panel.js` 的同款写法，
  但本轮只做到静态与结构核对，未做真实渲染验证。
- ~~**`src/tieba-lib.js` 与模块副本仍在磁盘上并存**（一个 .js 一个 .mjs）~~
  ⇒ **已解决**：基础层副本（`src/tieba-lib.js`、`src/core/tieba-patrol-adapter.mjs`、`src/core/tieba-patrol-ledger.mjs`）已随 A 切片清退，
  现只剩 `Selectable/Tieba/tieba-lib.mjs` 一份实现。`background-patrol-state` 仍留基础层（它被多个非 tieba 消费者使用）。
