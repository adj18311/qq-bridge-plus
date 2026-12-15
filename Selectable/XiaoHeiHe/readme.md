# 小黑盒（XiaoHeiHe）模块

> 位置：Selectable/XiaoHeiHe/　模块 id：xiaoheihe
> 本文只写**代码里真实存在的签名与行为**。没跑过的写成「未验证」，不写「应该没问题」。

---

## 1. 这个模块是干什么的

/api/console/xiaoheihe-column/* 下 **8 个控制台专栏端点**的 HTTP 行为：

| 方法 | 路径 | 会话门禁 | 关键语义 |
|---|---|---|---|
| GET  | /auth/status | **无** | 纯读；回 state / lockedSeconds / failedAttempts / agentPaused / session{valid,expiresAt} |
| POST | /auth/setup | 无 | 首设密码；成功后**立即用同一密码签发会话**并 Set-Cookie |
| POST | /auth/verify | 无 | locked→423 / wrong-password→400 / unset·untrusted→409 / persist-failed→500 |
| POST | /auth/logout | 无 | **不读请求体**；有 token 才 revoke；恒回 {ok:true} 并清 Cookie |
| POST | /auth/forgot-reset | 无 | agent-not-paused→409；成功后废**全部**旧会话并清 Cookie |
| GET  | /settings | **有**→403 | 配置 + quotaMax + patrol + controller + degrade |
| POST | /settings/apply | **有**→403 | 保存→下发额度→逐条重置/恢复；首败即停、**不重试不回滚** |
| GET  | /audit | **有**→403 | 当日审计尾部；7 字段白名单 |

---

## 2. 这个模块**不**负责什么

| 不负责 | 在哪 | 为什么不能在这里 |
|---|---|---|
| **鉴权**（控制台令牌 / CSRF / agent-token 隔离） | 基础全局中间件 | 早于模块路由分派。模块拿到的请求已经过完三关。 |
| **专栏密码算法**（scrypt / 失败锁定 / 会话 Map） | src/core/console-column-auth.mjs | 持有**进程内 sessions Map**。必须用宿主 import 的**同一实例**。 |
| **Cookie 名称与 Path** | 基础（columnSession.sessionCookie） | Path 必须是 /api/，改了恢复端点永远 403。 |
| **6 个恢复端点** | 基础 | 本轮边界明确不含。 |
| **专栏配置校验与落盘** | src/core/xiaoheihe-console-settings.mjs | 宿主注入同一实例，模块不复制。 |
| **内存快照 consoleColumnSettings** | bridge 闭包 | 模块**没有合法途径**写它；必须由宿主通过 replaceSettingsSnapshot 执行。 |
| **巡逻 / 降级 / 审计写入** | bridge 闭包 | 模块经 host 门面**读取**，不持有实现。 |

---

## 3. 导出面

| 文件 | 导出 | 用途 |
|---|---|---|
| index.mjs | manifest | { id, displayName, requires, optional, requiresBase } |
| index.mjs | create(ctx) | 返回 { start, stop, getRoutes } |
| index.mjs | CONSOLE_PATHS | 8 条 **exact** 路径 |
| index.mjs | REQUIRED_HOST_SERVICES | xiaoheihe-host 门面的完整形状（9 项） |
| routes.mjs | createColumnRoutes({...}) | 返回 { handle(req,res,url,handles), auditPathOf } |
| routes.mjs | AUDIT_FIELD_WHITELIST / AUDIT_LIMIT_DEFAULT / AUDIT_LIMIT_MAX / AUDIT_TIMEZONE | /audit 的 4 条常量 |
| routes.mjs | ROUTE_TABLE / isConsolePath | 诊断用 |

---

## 4. manifest 的真实字段

```js
{
  id: 'xiaoheihe',
  displayName: '小黑盒',
  requires: [],                                                       // 无模块级依赖
  optional: [],
  requiresBase: ['http', 'state-dir', 'column-session', 'xiaoheihe-host']
}
```

| 能力名 | 现状 | 说明 |
|---|---|---|
| http | ✅ 已在 assemble.mjs | 宿主实现了模块路由分派 |
| state-dir | ✅ 已在 assemble.mjs | 只要求 stateDir 绝对路径（**不复用 data-paths**，那个还要求 diaryRoot） |
| column-session | 根和 Basic 装配器均已注册 | 会话读侧 6 件，由对应 bridge 注入 facade |
| xiaoheihe-host | 根和 Basic 装配器均已注册 | 闭包侧能力 9 项（见 §5），由对应 bridge 注入 facade |

---

## 5. xiaoheihe-host 门面（9 项）

| 字段 | 签名 | 来源 |
|---|---|---|
| columnAuth | object | src/core/console-column-auth.mjs 命名空间（**宿主 import 的那份**） |
| columnSettings | object | src/core/xiaoheihe-console-settings.mjs 命名空间 |
| agentPaused | () => { socialV2, backgroundPatrol } | bridge 现算；**绝不读请求体** |
| consoleToken | () => string | bridge 模块级 consoleToken（空串合法） |
| ensureSettings | () => settings | bridge 的 ensureConsoleColumnSettings（懒加载 + fail-safe） |
| replaceSettingsSnapshot | (settings) => void | bridge 的 consoleColumnSettings 赋值（**只能宿主做**） |
| recordAudit | (reason, action, result, extra?, platform?) => void | bridge 的 recordBackgroundPatrolAudit |
| getAuditDir | () => string | bridge 提供的实际审计目录，读写共用 |
| patrol | { statusView, degradeView, controllerStatus, applyConsoleSettings, resetDailyCounts, recoverColumnScope } | bridge 的巡逻/降级/hook |

**为什么 columnAuth 必须由宿主注入，而不是模块自己 import**：
console-column-auth.mjs 持有**进程内 sessions Map**。由宿主传入「它已经 import 的那份」
是唯一不依赖路径约定的做法 —— 模块自行 import 一旦解析出第二份实例，
logout / 过期判定会**静默失效**（不报错）。

---

## 6. 路径契约

| 契约 | 来源 | 缺失时 |
|---|---|---|
| ctx.stateDir（绝对路径） | assemble.mjs 的 hostPaths.stateDir | start() 抛错 ⇒ 模块 UNAVAILABLE，**基础继续运行** |

本模块**不**提供任何 cwd / os.tmpdir() 兜底 —— 那样一次启动就会在错误位置生成
xiaoheihe-audit/ 目录，属于静默数据错位。

审计路径由宿主 `getAuditDir()` 提供，文件名为 `background-patrol-audit-<day>.jsonl`；未配置自定义目录时使用状态目录下的 `xiaoheihe-audit`。路由与 bridge 写入侧使用同一启动时目录。

---

## 7. 接入方式（**人工操作，本目录无任何自动化脚本**）

> 本目录**不含** install.sh / setup.ps1 / enable.bat / activate.mjs / 任何自动改
> config/modules.jsonc 的程序。模块只负责提供接口。

1. 先检查 <basicRoot>/config/modules.jsonc 的 modules 数组是否已有 id 为 `xiaoheihe` 的条目。已有时将该条目设为 `enabled: true`，并将 `entry` 核对/设为 `XiaoHeiHe/index.mjs`；仅在没有该 id 时才新增：

   ```jsonc
   { "id": "xiaoheihe", "enabled": true, "entry": "XiaoHeiHe/index.mjs" }
   ```

2. 当前候选的根和 Basic 已包含能力探针和 bridge facade 接线；无需对本候选手工合入宿主补丁。其他宿主仍需提供相同能力。

3. **重启桥接进程**（装配只在启动时跑一次，不支持热插拔）。

4. 装配入口 src/app/assemble.mjs 会 import 本文件、调 create()、start()，
   再把暂存区里的路由描述一次性发布。

5. 验证：控制台「小黑盒」页的 8 个请求仍照常工作；日志出现
   模块激活并发布的记录。
   没出现就查 registry.snapshot() 里的 state/reason。

---

## 8. 移除本模块后

- 8 个专栏端点回落到基础 404（{ok:false,error:"not found"}）；
- **6 个恢复端点照常**（它们一直在基础里，不依赖本模块）；
- state/ 下的密码文件 / 配置 / 审计 JSONL **原样保留**（移除 ≠ 删除数据）；
- 聊天 / 记忆 / 巡逻 / 分享**照常**（无 import 关系）。

---

## 9. 已验证 / 未验证

本节为当时开发工作区的历史记录，不代表当前候选已重新通过；当前候选不包含这里提及的 `scripts/verify-candidate.mjs`，不能在此候选直接执行该命令。当前候选的验证范围以单独的交付证据为准。

**已验证**（node scripts/verify-candidate.mjs ⇒ **60 通过 / 0 失败**）：

用的是**真实的** console-column-auth.mjs 与 xiaoheihe-console-settings.mjs，以及**真实的**门面
src/app/xiaoheihe-column-facade.mjs。

- 8 条路径的注册形状（paths:[8]、无 prefix）；
- 5 个无门禁端点 + 3 个有门禁端点的全部分支（400/403/409/423/500）；
- Set-Cookie 在**真实 http 响应头**上保真（HttpOnly / SameSite=Strict / Path=/api/）；
- **真实 scrypt 落盘**：auth 文件真的生成；**真实失败锁定**：连错 5 次后第 6 次 423；
- /audit 的 6 条硬行为逐条；
- settings/apply 的步骤顺序、首败即停、**真实落盘**、快照替换、审计行；
- 缺服务 / stateDir 非绝对 ⇒ start() 抛错；
- stop() 幂等。

上述历史测试范围不等于当前候选的完整验收。当前候选两套源码已接线；真实宿主和现场业务行为须按相应验证记录单独判断。

---

## 10. 控制台面板（阶段 1 · t26）

本模块自带控制台专栏前端，**位于 `console/` 目录**，由基础控制台在「本模块已接入且已就绪」时按需加载。

| 文件 | 作用 | 大小 |
|---|---|---|
| `console/section.html` | 专栏区块标记（根元素 `id="section-xiaoheihe"`） | 10,693 B / 162 行 |
| `console/panel.js` | 面板逻辑（60 个函数的整体迁入） | 61,168 B / 1,235 行 |

### 10.1 注册方式

`index.mjs` 的 `start()` 里调用 `context.staging.console({ column, sectionId, assets, endpoints })`：

- `column` = `CONSOLE_COLUMN`（id / title / note / icon / subtitle / description / sectionId）
- `assets` = 两个文件（section.html → `text/html`，panel.js → `text/javascript`）
- `endpoints` = 8 条专栏端点（与 `CONSOLE_PATHS` 一致）

### 10.2 D05 的双向保证（机制保证，不靠人工清理）

| 状态 | 机制 | 结果 |
|---|---|---|
| **未接入** | `moduleConsoleAssets` 是空 Map ⇒ `/console/module-assets/xiaoheihe/*` 全 404 ⇒ `loadModuleColumns` 的 fetch 失败 ⇒ 不插 section、不建导航、不加载脚本 | 页面零元素、零请求 ✅ |
| **已接入且 ready** | `consoleManifest()` 只遍历 `published` ⇒ 专栏描述下发 ⇒ section 插入 + panel.js 加载 + 导航自动创建 | 功能完整 ✅ |

### 10.3 面板职责边界

- 只读写专栏自有端点（`/api/console/xiaoheihe-column/*` 8 条）+ 降级/守卫端点（`/api/degrade/*`、`/api/identity-guard/recover`、`/api/status`）。
- **不发起**任何贴吧抓取，不读 cookie。
- 未接入时 `panel.js` 根本不会被请求（见 10.2）。

### 10.4 当前离页契约

两布局基础控制台均已提供可选 `leave` 钩子：换页时调用 `invokeModulePageLeave(previousPage)`，由注册表调用该页的 `hooks.leave()`；不要求所有模块实现此钩子。

本模块已注册 `leave()` 并转到面板的清理逻辑。旧版“基础只有 enter、尚不调用 leave”的描述不再适用于当前源码。这里仅确认源码接线，不代表真实浏览器中轮询停止、重复挂载或异常路径已全部验收。

### 10.5 位置变化（预期行为）

迁入模块后：
- **导航项**由基础 `mountModuleColumn()` 依据专栏描述自动创建，位置在 `moduleNavAnchor`（原硬编码位置之后）。
- **面板区块**插到 `moduleSectionAnchor`（qzone 之后、usage 之前），比原来靠后。

⇒ 功能不受影响，但用户会看到导航顺序与面板位置变化。这是机制决定的，不是缺陷。
