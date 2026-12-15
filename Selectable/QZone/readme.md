# QQ 空间模块

> 当前实现除控制台资产外，还注册专栏路由和 `/api/qzone/onebot` 本机令牌路由。
> 模块通过宿主的 `http`、`qzone-runtime`、`state-dir` 和 `logger` 能力装配；OneBot 写入参数使用基础层共享契约。
> 控制台 gateway、专用 admin-router、column-auth-route 与 column-auth-audit 由本模块拥有；共享 policy、store、authority、broker 与状态逻辑仍由基础层提供。
> 下方历史页面冲突记录不代表当前实现。

> ⚠ **这不是「QZone 模块化完成」。**
> 本模块承载控制台专属 API gateway、专用 admin/auth handlers 和前端面板。
> 宿主 runtime 只接收已发布 QZone registry 暴露的 gateway factory；它不静态依赖可选模块。
> 通用策略、持久化、authority、审批 broker 与 QZone 业务状态仍由基础层共享注入，避免复制。

---

## 1. 这个模块是什么

一个可选 QZone 控制台模块：拥有专用 HTTP gateway、admin/auth 路由与审计 handler，以及自带控制台资产。

| 文件 | 作用 | 规模 |
|---|---|---|
| `console/section.html` | 专栏区块标记 | 5,908 B / 64 行 |
| `console/panel.js` | 面板逻辑 | 约 37,900 B / 664 行 |
| `qzone-console-gateway.mjs` | 专用控制台 gateway | 模块拥有 |
| `qzone-admin-router.mjs` | 专用 admin handlers | 模块拥有 |
| `qzone-column-auth-route.mjs` / `qzone-column-auth-audit.mjs` | 专用登录与审计 handlers | 模块拥有 |
| `index.mjs` | 模块入口与受限 factory 发布 | registry ready 后可用 |
| `manifest.json` | 模块身份 | 232 B |

## 2. 这个模块**不**负责什么

- 宿主 runtime 和 bridge 负责唯一 console store、pluginStore、broker 的生命周期；模块 factory 只装配专用 handlers/gateway。
- ❌ 不提供 MCP 工具（`staging.tools`）
- ❌ 不复制 shared policy/store/authority/broker/status 实现
- 状态、配置与持久化通过模块及宿主约定的路径和能力处理；不要将其理解为纯静态资产。

## 3. 宿主能力与启动边界

`index.mjs` 声明 `requiresBase: ['http', 'qzone-runtime', 'state-dir', 'logger']`。根和 Basic 的装配器均检查这些能力；`start()` 校验宿主 runtime，登记专栏路由、`/api/qzone/onebot` 本机令牌路由和控制台资产，并通过宿主能力管理维护任务。

模块 ready 表示本次装配已通过能力和启动检查，不证明独立插件正式启用、跨宿主连接代次有效或真实 QQ 操作已验证。跨宿主连接事实尚未闭合，QZone 写入发布阻断保持。

## 4. 未接入时的行为

| 方面 | 未接入时 |
|---|---|
| 控制台专栏 | **不出现**（`consoleManifest()` 遍历不到） |
| 导航入口 | **不存在**（由基础在挂载成功后自动创建） |
| `panel.js` | **不被请求**（资产 URL 404） |
| 后端 API | **不可用**（缺少可选 QZone 模块时，factory 缺失并 fail-closed） |

⇒ 后端 API 与面板共享模块 ready 边界；缺模块时 host runtime 不会静态载入专用 gateway。

## 5. 等价迁移声明

本轮是**等价迁移**，不改既有业务行为。特别说明：

### 5.1 未实现 beforeLeave（保持原行为）

现有行为：
- `qzoneDraftDirty` 只用于「跳过脏字段」与「提交后 version 判断」
- **没有任何切页拦截**

⇒ **改了配置未保存就切走，会静默丢失，无任何提示。**

本轮**保持此行为不变**。这是**已知缺陷**，建议作为独立的用户体验改进项，
不在本次迁移范围（它不是「保持既有行为」，而会是「新增功能」）。

### 5.2 事件监听的等价比

原代码是**顶层立即执行**的绑定段，现在收进 `mount()`，并改走 `bindRecorded`：

- 12 个匿名闭包**不改写具名函数** —— 只把同一引用交给 `addEventListener` 与记录器，即可精确解绑
- 第 13 个 `qzoneRefreshAudit` 本来就是具名函数，直接使用
- 行为与原来一致：点击同一元素仍触发同一逻辑

### 5.3 无定时器

QZone 面板**没有轮询/定时器**（实测 `setInterval`/`setTimeout` 0 处）。
`qzoneCheckAuth` 只在切到本页时调一次（原 `:4799` 的钩子），现由 `enter()` 承担。
⇒ `leave()` 无需停表，仅保留钩子以备将来。

## 6. 接入方式与边界

本模块由现有 optional-module registry 装配；模块 API 只有 registry 发布后才可用。两个 bridge host runtime 在创建 console runtime 前检查 QZone ready，并读取 own-data `createConsoleGateway` factory；缺失或未 ready 时拒绝打开。

接入步骤：

1. 使用对应进程的 `basicRoot/config/modules.jsonc`。未设置路径覆盖时，根入口默认以项目根为 projectRoot 和 basicRoot；Basic 入口默认以 `Basic/` 为两者，因而默认查找 `Basic/Selectable/`。若使用共同父目录下的 `Selectable/`，目标布局可显式设置绝对路径 `QQ_BRIDGE_PROJECT_ROOT=<共同父目录>` 与 `QQ_BRIDGE_BASIC_ROOT=<共同父目录>/Basic`；也可显式设置 `QQ_BRIDGE_SELECTABLE_ROOT`。`QQ_BRIDGE_MODULES_CONFIG` 可指定绝对路径的接入清单。
2. 如果接入清单不存在，可参考同目录 `modules.sample.jsonc` 建立；若已有清单，保留现有条目，仅修改其中的 qzone 项，缺失时才添加：

   ```jsonc
   { "id": "qzone", "enabled": true, "entry": "QZone/index.mjs" }
   ```

   根和 Basic 样例均为 `enabled: false`；entry 相对生效的 `selectableRoot` 解析。接入要求本模块文件及 `http`、`qzone-runtime`、`state-dir`、`logger` 宿主能力；配置启用与实际 ready 是不同状态。
3. 配置修改后重启对应 bridge 使装配生效，再按模块状态检查 ready 或缺失原因。需要停用时将该项设为 `false` 或从接入清单移除，并重启；不要删除共享状态。

本模块不自动修改配置。上述步骤只描述模块与控制台接入；独立插件及真实跨宿主连接代次仍待验证，QZone 写入保持发布阻断。

独立 DSH 插件的文件布局、入口与宿主依赖另见[根布局插件说明](../../plugins/qzone-safe/readme.md)及 [Basic 布局插件说明](../../Basic/plugins/qzone-safe/readme.md)。仅复制 `qzone-safe` 目录不能包含它引用的全部共享源码。

## 7. 验证范围

**已验证**
离线测试覆盖 registry ready/disabled 路由行为、handler 与登录契约、runtime 资源释放、approval wiring、retention prewarm、dispatch fail-closed 与控制台面板请求构造。

**后续诊断证据与保留边界（2026-12-11）**

保存的 `FINAL-DIAGNOSTIC-CLOSURE-public.json` 由一个部分主矩阵（原 `pass=false`）和一个成功恢复补验组成。它记录了指定 opendesign/deepseek-v4.1-flash 的实际诊断请求、原调用取消和迟到归属、B 会话隔离、取消后新诊断，以及观察器正常撤销；不是本 README 编辑时的新实时检查。

**本版离线补验**

机会判断等待期间，暂停、停止、替换调度实例或更换管理员会阻止旧机会发起新投递。已发出的请求仍须按实际结果结算。默认 DSH 插件的只读模式也需要配套桥接提供连接查询。详见上方两种布局的插件说明。

此前根桥接已在旧测试副本上完成诊断、空列表及机器人空间自读。可见回复和恢复补验有实机记录，取消回合的工具卡片仍需单独核实。


**仍未验证**
- 真实浏览器呈现。
- 本版真实读写在途、跨宿主重连撤销、实际切号及修订后根入口与 Basic 的联合验收。

诊断闭环不能替代上述边界，原失败记录和 QZone 写入发布限制保持。

## 8. 历史记录：模块 id 与基础页同名

本模块 `id: 'qzone'`，而基础 `BASE_PAGE_KEYS` 里**已有** `qzone`（预置页）。
基础在 `mountModuleColumn` 开头有碰撞检查：

```javascript
if (BASE_PAGE_KEYS.has(page)) {
  console.warn('模块 id 与基础页面冲突，已拒绝挂载：' + page);
  return { ok: false, reason: 'id-collision' };
}
```

该结论来自旧前端壳设计阶段，不代表当前 registry/console-shell 状态。

旧建议（已过时）：
- (a) 从 `BASE_PAGE_KEYS` 里移除 `qzone`（即从 `consolePages` 删静态条目）
- (b) 换一个不冲突的模块 id（但那样 sectionId / 路由都要跟着改）

这些不是当前接入前置条件。

---

## 9. 依赖面

| 依赖 | 提供方 | 是否在本模块边界内 |
|---|---|---|
| `/api/console/qqspace-column/*` | QZone module gateway + 两树 host runtime/bridge | ✅ 专用 gateway 在模块内 |
| `window.qqbConsoleShell` | 基础 `console.html` | ❌ 否（运行期宿主） |
| `section.html` / `panel.js` | **本模块** | ✅ 是 |

共享 policy/store/authority/broker/status 由对应 host `src/core/` 通过受限依赖束提供，不在模块内复制。factory 只接受 auth、audit append 与 admin shared functions，不接收 dispatch 能力；handler 必须同步返回。
