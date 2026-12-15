# 鱼缸日记（Diary）

> 位置：`Selectable/Diary/`　模块 id：`diary`　清单项：`{ "id": "diary", "enabled": true }`
> 本文只写**代码里真实存在的签名与行为**。每条验证结论都标了出处（套件名 / 实跑命令），
> 没跑过的会明确写成「未执行」而不是「应该没问题」。代码快照时间：2026-11-30 12:2x。

---

## 1. 这个模块是干什么的

两本纯文本日记的读写与治理：

| 日记 | `which` | 正文文件（真实文件名） |
| --- | --- | --- |
| 日常记录 | `notebook` | `<diaryRoot>/Fish Diary/Fish Diary Notebook.txt` |
| 私密日记 | `privy` | `<diaryRoot>/Fish Diary/Fish Privy Diary Notebook.txt` |

能力边界（代码事实）：

- **读**：按字节 `offset` 续读、按 1-based 行号 `afterLine` 起读；单页上限 500 行 / 65536 字节；
  返回 `sha256`、`hasMore` + `nextOffset` 续读。
- **写**：`overwrite` 整篇替换（先备份）、`append` 追加（不备份，自动补行尾换行）。
- **改**：内容模式（`oldText`→`newText`，多次匹配要 `replaceAll`）或行号模式
  （`replaceLines` / `insertBefore` / `insertAfter` / `deleteLines`），两种模式不能混用。
- **删**：软删除——先备份再把正文清空，文件保留为空，不删文件本身。
- **治理**：每北京日每本写入计数、单文件/单次写入上限、备份保留份数、
  只含元数据的审计 JSONL、控制台元数据看板。

**它不负责**：会话与令牌、模式准入、工具开关、控制台管理员判定、HTTP 请求体上限、模块路由分派。
这六样全在基础层（见 §11）。

---

## 2. 接入后新增什么 / 移除后失去什么

| | 接入（`enabled: true` 且启动成功） | 移除（清单里没有 `diary`） |
| --- | --- | --- |
| HTTP 路由 | 4 个 `/api/socialV2/diary/{read,write,edit,delete}` + 7 个 `/api/diary/*` | 11 条路径回落到基础 default-404（`{"ok":false,"error":"not found"}`） |
| MCP 工具 | 模块导出 `registerTools`，由基础 `loadToolRegistrars` 通用装配后发布 4 个 `qq_diary_*` | 不在注册函数列表里 → 四个工具消失 |
| 控制台 | 出现「鱼缸日记」导航项 + 区块 + 面板脚本 | 无导航项、无区块、无资产、无前端请求 |
| 提示片段 | 由**模块正向贡献**：`ready` 时才把 `prompt/diary-block.yml` 注入二代预设的有效提示词 | **没有贡献者** ⇒ 基础预设里本来就没有日记段，无需剥离 |
| 数据 | 读写 `<diaryRoot>/Fish Diary/`、`<stateDir>/diary-*` | **数据原样保留**，模块不删任何文件 |
| 聊天 / 记忆 / 巡逻 / 分享 | 照常 | **照常**（模块内外无 import 关系） |

---

## 3. 目录与入口

```
Selectable/Diary/
├─ index.mjs                      # 模块入口：manifest + create() + registerTools 别名
├─ manifest.json                  # 静态声明（**仅供构建期**读）：promptFragments[].presets
│                                  # 运行期不用它——未接入时根本不会 import 本模块，也就不贡献任何片段
├─ prompt/
│  └─ diary-block.yml             # 提示片段正文（只由本模块提供，基础不持有）
├─ tools.mjs                      # 4 个 MCP 工具的 schema/描述/handler
├─ console/
│  ├─ section.html                # 控制台区块片段（未接入时不加载）
│  └─ panel.js                    # 面板脚本，注册到 window.qqbConsoleShell
├─ config/
│  └─ diary-config.sample.json    # 配置样例（§6，**不要无条件覆盖已有配置**）
├─ src/
│  ├─ diary-service.mjs           # 服务层：路径契约、store 单例、审计、备份清理、usage 重置
│  ├─ routes.mjs                  # 11 个 HTTP 端点的业务处理
│  └─ core/
│     ├─ diary-store.mjs          # 存储实现（读写/编辑/删除/备份/审计/额度）
│     └─ diary-config.mjs         # 配置读写与校验（热重读）
└─ readme.md
```

**导出入口**

| 文件 | 导出 | 用途 |
| --- | --- | --- |
| `index.mjs` | `manifest` | 清单：`id` / `displayName` / `requires` / `requiresBase` / `optional` / `console` |
| `index.mjs` | `create(ctx)` | 模块工厂；`start()` 把路由/工具/提示片段/控制台描述写入暂存区 |
| `index.mjs` | `TOOL_NAMES` | 4 个工具名（**只是名字**，实现在 `tools.mjs` 的 `registerTools`） |
| `index.mjs` | `registerTools`（= `registerDiaryTools`） | `({ registerTool, agentApi }) => string[]`，基础按注册函数列表发布工具 |
| `index.mjs` | `AGENT_PREFIX` / `CONSOLE_PATHS` / `isDiaryAgentPath` / `isDiaryConsolePath` | 路径常量与判定（基础据此登记「已声明路径」，用于 503） |
| `src/diary-service.mjs` | `createDiaryService({ diaryRoot, stateDir, fs?, logger? })` | 服务实例 |
| `src/routes.mjs` | `createDiaryRoutes({ service, services, log })` | `→ { handleAgent, handleConsole, agentGate }` |

### 3.1 manifest 的真实字段

```js
export const manifest = {
  id: 'diary',
  displayName: '鱼缸日记',
  requires: [],                                                    // 无**模块**级硬依赖
  requiresBase: ['http', 'session-auth', 'console-auth', 'data-paths'],
  optional: [],
  console: { id, title, note, icon, subtitle, description, sectionId }
};
```

- `requires` 是**模块**依赖（会进依赖图）——日记不依赖任何其他模块，故为空数组。
  ⚠ 早期版本曾把基础能力名写进 `requires`，会被依赖图当成模块 id → 永远 `unavailable`；
  现在基础能力只走 `requiresBase`，那条坑已消除。
- `requiresBase` 是**基础能力**声明，不进依赖图；缺任何一项会在 `start()` 之前判
  `unavailable`，reason 为 `missing-base-capability`。
- `start()` 往暂存区写了 5 条工具登记（4 个工具名 + 1 条能力说明 `flag:'diary'`），
  所以激活日志里看到 `tools=5`。

**工具实现归属（容易看错的地方）**：4 个工具的 schema、描述、handler **都在**
`Selectable/Diary/tools.mjs`（`registerDiaryTools({ registerTool, agentApi })`）。
`index.mjs` 只是把它以 `registerTools` 的名字再导出，供基础 `loadToolRegistrars()` 通用发布；
基础 `src/mcp-snowluma-safe.js` 里**没有** `qq_diary_*` 的任何 schema 或 handler，它只提供
`registerTool` / `agentApi` 两个通用注入点。



---

### 3.2 提示片段：正向贡献（不是剥块）

这是早期设计里最容易理解反的一点，先说结论：**基础预设里本来就没有日记段**，
日记那段提示词只在**本模块已就绪**时由模块自己贡献进去。

| | 早期做法（已废弃） | 现在的做法 |
| --- | --- | --- |
| 正文在哪 | 基础预设 `dsh/agent-presets/*/agent.cordis.yml` 里写着全文 | 模块自己的 `prompt/diary-block.yml` |
| 怎么生效 | ~~基础扫各模块 `manifest.json` 的标题，把**未接入**模块的块剥掉~~ | 模块 `ready` 时把片段**注入**到有效提示词末尾（**现行机制，唯一**） |
| 为什么不行 | 模块目录连 `manifest.json` 一起删掉后，基础失去「待剥标题」，预设原文又冒出来 —— 做不到真正移除 | 没有贡献者就是没有这段文字，不需要任何黑名单 |

**三处声明，同一份事实**：

1. `Selectable/Diary/index.mjs` 的 `start()`：

   ```js
   ctx.staging.prompts({
     heading: '【日记：Fish Diary（两本，随手记）】',
     fragmentPath: path.join(MODULE_DIR, 'prompt', 'diary-block.yml'),
     presets: ['qq-chat-v2']      // 只属二代
   });
   ```

2. `Selectable/Diary/manifest.json`（静态、只读 JSON，**不 import 模块代码**）：
   `promptFragments: [{ "path": "prompt/diary-block.yml", "presets": ["qq-chat-v2"] }]`。
   构建期与「模块没被接入但需要知道它贡献什么」的场景读的就是这份。
3. `Selectable/Diary/prompt/diary-block.yml`：片段正文本身（当前 2224 字节，
   首行是 `      【日记：Fish Diary（两本，随手记）】`）。

**`presets` 限定为什么必须有**：一代预设 `qq-chat` 的源文件里**自带**日记段
（实测：`dsh/agent-presets/qq-chat/agent.cordis.yml` 含 `【日记：` 与 `qq_diary_`），
而二代 `qq-chat-v2` 的源文件里**没有**（实测：两者都不出现）。若不加限定，运行期再往一代注入
就会得到 2 份同样的日记块。所以：

- 一代 `qq-chat`：沿用源文件自带的日记段，模块**不注入**；
- 二代 `qq-chat-v2`：源文件干净，模块 `ready` 时注入**恰好 1 份**。

片段身份的稳定字段（编辑边界靠它）：`id = "<moduleId>:<文件名>"`（本模块是
`diary:diary-block.yml`）、`sha256` = 对归一化后的正文（`\r\n`→`\n`、去尾部空白）算的
SHA-256（当前正文为 `ed624f3b…`）。

**四处入口，同一份 `presets` 过滤**（都在基础侧，模块只提供声明与正文）：

| 入口 | 代码位置 | 过滤依据 |
| --- | --- | --- |
| 读取有效提示词（`readPresetPromptText`，GET 与保存前的比对都用它） | `src/bridge.js` `collectModulePromptFragments({ preset })` | 运行期 `staging.prompts` 的 `presets` |
| 保存（校验片段身份 / 渲染 patch / 注入 cordis） | `collectModulePromptFragmentRecords({ preset })`、`renderPatch({ promptFragments })`、`injectFragmentsIntoPresetYaml()` | 同上 |
| 还原（重新渲染 patch / 注入 cordis） | 同上三处（还原走与保存同一条组合路径） | 同上 |
| 构建期（`scripts/build-agent-preset-patches.mjs`） | `collectBuildTimePromptFragments({ repoRoot, preset })` | **静态** `manifest.json` 的 `promptFragments[].presets` |

运行期与构建期读的**不是同一份 JSON**（前者从已就绪模块的 `staging.prompts`，后者从
`manifest.json`），但 `presets` 的取值是同一个 `['qq-chat-v2']`，所以两侧对「这段属于哪一代」的结论一致。

> 实现备注：早期剥块用的五个函数（`filterModulePromptBlocks()`、
> `filterBlocksByHeadingSet()`、`modulePromptHeadings()`、`stripModulePromptFragments()`、
> `activeModulePromptHeadings()`）**已全部删除**——它们零活引用，留着只会让人以为
> 「剥块又回来了」。现在提示词合成只有一条路径：正向贡献。

---

### 3.3 移除本模块时，提示词会怎样

不需要任何「剥块」动作：模块从清单消失 → 不再 `ready` → `collectModulePromptFragmentRecords()`
返回空 → 有效提示词就是基础源本身。已安装到 DSH 的那份产物要等**下次保存/还原/重新构建**
才会跟着变（见 §7.7）。

---

## 4. 接入前提

1. 基础部分可运行（`Basic`，或过渡期的仓库根）。
2. 宿主必须**显式提供两个绝对路径**：
   - `diaryRoot`：正文根，正文落在 `<diaryRoot>/Fish Diary/`
   - `stateDir`：承载 `diary-usage.json`、`diary-backups/`、`diary-audit.jsonl`、`diary-config.json`
   
   缺任一项 → 装配判 `missing-base-capability`（不会悄悄回落到 cwd 生成空账本）。
3. 当前过渡形式的注入方式是环境变量（**不是最终交付形态**，最终由 Basic 侧装配显式提供）：
   `QQ_BRIDGE_DIARY_ROOT` / `QQ_BRIDGE_DIARY_STATE_DIR`。

---

## 5. 接入步骤

1. 先检查 `<basicRoot>/config/modules.jsonc` 的 `modules` 数组是否已有 `id` 为 `diary` 的条目。已有时将该条目设为 `enabled: true`，并将 `entry` 核对/设为 `Diary/index.mjs`；仅在没有该 `id` 时才新增：
   ```jsonc
   { "id": "diary", "enabled": true, "entry": "Diary/index.mjs" }
   ```
2. 提供 `diaryRoot` 与 `stateDir`（见 §4）。
3. **重启桥接进程**（装配只在启动时跑一次，没有热插拔）。
4. 重启后确认（三处，都是真实可读的）：
   - `state/bridge.log` 出现 `可选模块装配完成：diary=ready`
     （同一次装配在它前面还会有一行 `模块 diary 已激活并发布（tools=5 routes=2 console=1）`）；
   - 控制台「鱼缸日记」导航项出现；
   - `GET /api/diary/status` 回 200 且带 `enabled/tools/limits/files`。

工具要从 DSH 工具表消失/出现，还要重启 **DSH** 进程本身（schema 在启动时注册）。

---

## 6. 配置：`<stateDir>/diary-config.json`

### 6.1 位置与热生效

`<stateDir>/diary-config.json`，**与 `config.json` 分离**。桥接**每次调用都重读**它：
改完下一次请求即生效，不必重启桥接。

### 6.2 ⚠ 已有配置的使用者：不要无条件用样例覆盖

`config/diary-config.sample.json` 的内容与**默认值完全相同**（已用真实 `loadDiaryConfig` 加载验证：
`source:'file'`、`corrupt:false`，且与 `defaultDiaryConfig()` 逐字段相等）。因此
**直接覆盖 = 把你自定义过的 `dailyWrites` / `backupKeep` / `tools.*` 全部重置成默认值**。

实测对照（用真实 `loadDiaryConfig` 跑出来的）：

| | `limits` | `tools.edit` |
| --- | --- | --- |
| 使用者原有配置 | `{maxFileBytes:2097152, maxPayloadBytes:500000, dailyWrites:30, backupKeep:40}` | `false` |
| 被样例覆盖后 | `{maxFileBytes:10485760, maxPayloadBytes:1000000, dailyWrites:10, backupKeep:10}` | `true`（被悄悄打开） |

**推荐顺序**（从安全到危险）：

1. **首选**：在控制台「鱼缸日记」页改完点「保存设置」。它走 `mergeDiaryConfig` 深合并，
   只提交表单里那几个字段，未提交的字段保持原值（实测：只提交 `{limits:{dailyWrites:12}}` 时
   `maxFileBytes/maxPayloadBytes/backupKeep` 与 `tools.edit=false` 全部保留）。
2. 手工改文件：只改要改的那一个键，别整份替换。
3. 只有**全新部署且目标文件不存在**时，才复制样例。

**Windows 可执行示例**（占位符：`<REPO>` 仓库根、`<STATE_DIR>` 状态目录——请换成本机绝对路径）：

```bat
rem 1) 首次部署：仅当目标不存在时才复制（存在就跳过，不覆盖你的配置）
if not exist "<STATE_DIR>\diary-config.json" copy /Y "<REPO>\Selectable\Diary\config\diary-config.sample.json" "<STATE_DIR>\diary-config.json"

rem 2) 已有配置：只改单字段（PowerShell，深合并等价操作）
powershell -NoProfile -Command "$p='<STATE_DIR>\diary-config.json'; $c=Get-Content -Raw -LiteralPath $p | ConvertFrom-Json; $c.limits.dailyWrites=20; $c | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $p -Encoding utf8"
```

说明：PowerShell 5.1 的 `Set-Content -Encoding utf8` 会写 BOM；`loadDiaryConfig` 会剥掉开头 BOM
（`charCodeAt(0) === 0xFEFF` 时 slice），实测可正常加载，不需要额外处理。

### 6.3 字段

| 字段 | 类型 | 默认 | 区间 | 说明 |
| --- | --- | --- | --- | --- |
| `schemaVersion` | number | 1 | 只接受 1 | 版本门槛，其它值直接拒 |
| `enabled` | boolean | true | — | 总开关；false 时**下一次调用立即** 403 |
| `tools.read/edit/write/delete` | boolean | true | — | 单工具开关；false 时该工具**下一次调用立即** 403 |
| `limits.maxFileBytes` | number | 10485760 | 1024 ~ 104857600 | 单文件上限 |
| `limits.maxPayloadBytes` | number | 1000000 | 1 ~ 1000000 | 单次写入上限；上限由基础 HTTP 常量封顶 |
| `limits.dailyWrites` | number | 10 | 1 ~ 1000 | 每北京日每本写入次数 |
| `limits.backupKeep` | number | 10 | 1 ~ 200 | 备份保留份数 |

校验：未知字段一律报错 `bad-diary-config`（400，不静默忽略）；`maxPayloadBytes > maxFileBytes` 也报错。
配置损坏时回落到默认值并标记 `configCorrupt: true`（控制台显示），**不静默关功能**。

### 6.4 两个「关闭」不是一回事（最容易混的地方）

| | `modules.jsonc` 里 `enabled: false` | `diary-config.json` 的 `enabled` / `tools.*` |
| --- | --- | --- |
| 生效时机 | **下次装配**（= 重启桥接） | **下一次调用**（热生效，同一进程内） |
| 注册表状态 | `disabled`（reason=`disabled-in-config`） | 仍是 `ready` |
| 路由 / 工具 / 控制台 | **不注册**：11 条路径 404、无专栏、4 个工具不发布 | 全部照常注册 |
| 调用表现 | 404（`{"ok":false,"error":"not found"}`） | 403 `diary-disabled`（文案区分「总开关关闭」/「该工具关闭」） |
| 数据 | 不创建、不修改 | 不创建、不修改（在鉴权闸门就被拦下） |

实测（同一进程内改文件、不重启）：
写盘 `enabled:false` → 下一次 `read` 立刻 `403 {"code":"diary-disabled","error":"鱼缸日记已在控制台关闭（state/diary-config.json）"}`；
控制台 `/api/diary/status` 仍 200 且 `enabled:false`；改回 `true` → 下一次调用 200；
`tools.write=false` → `write` 403（`日记工具 write 已在控制台关闭`）而 `read` 仍 200。

---

## 7. HTTP 接口

全部挂在桥接控制台服务上（默认 `http://127.0.0.1:<consolePort>`，`consolePort` 来自 `config.json`）。

### 7.1 请求头与鉴权（所有 11 个端点共用）

| 头 / 参数 | 用途 | 缺失时 |
| --- | --- | --- |
| `x-console-token: <控制台令牌>` 或 `?token=<控制台令牌>` | **全局控制台鉴权**（所有 /api/* 都要，含 agent 端点） | 401 `未授权：请提供控制台访问令牌` |
| `x-console-admin: 1` | **console 端点**的管理端正向标记 | 403 `console-only`（`日记控制台仅控制台可用`） |
| `x-agent-token: <会话令牌>` | **agent 端点**的会话绑定令牌 | 401 `missing-agent-token` |
| `x-agent-call: 1` | 声明「这是智能体调用」；有它时令牌必须是活跃会话令牌 | 403 `未授权：智能体调用必须携带有效的会话令牌` |
| `content-type: application/json` | POST 必须；否则 415 | 415 `请求必须是 application/json` |
| `Host` | 只接受 `127.0.0.1:<port>` / `localhost:<port>` / `[::1]:<port>` | 403 `Host 头不被允许` |

两条容易踩的边界（都是基础层的行为，不是日记特有）：

- **agent 令牌不能调 console 端点**：带 `x-agent-token` 时只放行 `/api/status`、
  `/api/socialV2/*`、`/api/send/*`、`/api/images/*`、`/api/authorize/read`；
  `/api/diary/*` 会得到 403 `该接口仅控制台可用`。
- **agent 调用 `/api/socialV2/*` 需要 `reserved2` 模式**；其它模式下带 agent 令牌会被 403
  （`该接口仅 reserved2 模式可用`）。

请求体上限：**1 000 000 字节（含 JSON 外壳）**，超限 413 `body-too-large`。

### 7.2 agent 侧 4 个端点（只接受 POST）

前缀 `/api/socialV2/diary/`。非 POST → 405 `method-not-allowed`。
请求体里**必须带 `key`**（会话 key，格式 `group:群号` / `private:QQ号`），令牌校验依赖它。

| 方法 | 路径 | 必需参数 | 可选参数 | 成功返回（关键字段） |
| --- | --- | --- | --- | --- |
| POST | `/api/socialV2/diary/read` | `key`、`which` | `offset`（字节偏移）、`afterLine`（1-based 行号，与 offset 二选一）、`maxLines`（上限 500）、`maxBytes`（上限 65536） | `{ok, which, text, lineCount, startLine, endLine, totalLines, offset, sha256, hasMore, nextOffset, overlongLine, encoding, eol}`；`afterLine` 超总行数时回空页 + `afterLineBeyondEnd:true`（不回落第一页） |
| POST | `/api/socialV2/diary/write` | `key`、`which`、`text`（必须是字符串） | `mode`：`overwrite`（默认）/ `append`；`sha256`（见下方说明） | `{ok, which, mode, bytes, sha256, lineCount, backupId}`；**不含正文** |
| POST | `/api/socialV2/diary/edit` | `key`、`which`，加「`edits` 数组」或「扁平单次编辑」 | `sha256`（乐观锁，**真校验**） | `{ok, which, bytes, sha256, lineCount, backupId}`；**不含正文** |
| POST | `/api/socialV2/diary/delete` | `key`、`which` | `sha256`（乐观锁，**真校验**） | `{ok, which, removed, reason?, bytes, sha256, lineCount, backupId}`；文件本不存在 → `removed:false, reason:'not-found'`（仍 200，不建文件不烧额度） |

`edit` 的两种写法（`diaryCollectEdits` 归一）：

- 内容模式：`oldText` + `newText`（+`replaceAll`）。`oldText` 多次匹配且无 `replaceAll` → 409 `ambiguous-match`；
  不匹配 → 404 `not-found`。
- 行号模式：`op` 为 `replaceLines`/`insertBefore`/`insertAfter`/`deleteLines`，配 `start`/`end` 或 `line`，加 `text`。
- 两种模式**不能混用** → 400 `mixed-edit-kinds`；`edits: []` → 400 `bad-edit`。

> **`write` 的 `sha256` 当前不生效**（实测：带错误 sha256 仍 200 并写入）。原因是路由把 `expectSha256`
> 传给了 `store.write`，而 `store.write` 的写路径不读这个字段；`edit` / `delete` 走的是
> `guardSha256` 路径，真校验（错误 sha256 → 409 `stale-snapshot`）。这是当前实现的差异，
> 不要按「write 也能乐观锁」来设计调用方。

### 7.3 console 侧 7 个端点

路径精确匹配，全部要求 `x-console-admin: 1`（见 §7.1）。

| 方法 | 路径 | 参数 | 返回（关键字段） |
| --- | --- | --- | --- |
| GET | `/api/diary/status` | 无 | `{ok, enabled, tools, limits, effectiveLimits:{maxPayloadBytes, configuredMaxPayloadBytes, capped, httpMaxBodyBytes}, configSource, configCorrupt, configError, configNotice, configPath, files:{notebook, privy}}`；每个 `files.*` 是 `store.status()` 的元数据（`exists/bytes/lineCount/sha256/encoding/eol/mtimeMs/day/usedToday/dailyWrites/remaining/usageCorrupt/backupCount/backupKeep/lastBackupAt`），**无正文字段** |
| POST | `/api/diary/config` | 部分补丁：`enabled?`、`tools?`、`limits?`（未知键 400 `bad-diary-config`） | `{ok, enabled, tools, limits, effectiveLimits, configPath, note}`；写盘后 `invalidateStore()`，下一次调用按新限额重建 store |
| POST | `/api/diary/reset-usage` | **可选** `which`（不传 = 两本都清；传非法值 400 `bad-which`） | `{ok, day, which: "both" 或 "notebook" 或 "privy", before:{...}, after:{notebook, privy}}`；**真清零**并写一条 `op:'reset-usage'` 审计 |
| GET | `/api/diary/backups` | **可选** `?which=`（`notebook` 或 `privy`） | 带 which：`{ok, which, backups:[{id, at, bytes, kind}]}`；不带：`{ok, which:null, backups:{notebook:[...], privy:[...]}}` |
| POST | `/api/diary/restore` | **必需** `which` + `backupId`（也接受别名 `id`） | `{ok, which, restoredFrom, bytes, sha256, lineCount, backupId}`；恢复前先把当前版本备份，占 1 次当日写入额度 |
| POST | `/api/diary/cleanup` | **可选** `which`（不传 = 两本）、**可选** `keep`（缺省取配置里的 `limits.backupKeep`，最小 1） | `{ok, keep, removed:{notebook:N, privy:N}, total}`；写一条 `op:'cleanup'` 审计 |
| GET | `/api/diary/audit` | **可选** `?limit=`（默认 50，store 侧再夹到 1~500） | `{ok, count, entries:[{at, file, op, mode, bytes, sha256, backup, ok}]}`；白名单投影，**永不含正文** |

> 注意 `/api/diary/backups` 返回的是 `backups`（不是 `entries`）、`/api/diary/audit` 返回的是 `entries`。
> 两个端点形状不同，别照着一个改另一个。

### 7.4 鉴权次序（刻意保留差异，不是 bug）

- **agent 侧**：405 检查 → **先读 body** → 再校验 `key`/令牌/模式/工具开关/配置。
  校验需要 `body.key`，结构上离不开 body。后果：带控制台令牌但 body 超限的请求会得到 **413**。
- **console 侧**：**先判 `x-console-admin`** → 再读 body。被拒的调用**零副作用**，
  不等 body 发完就能拒绝。同样场景得到 **403**（`console-only`），不是 413。

这条差异有专门用例守着（`test-diary-endpoints` ⑳：声明 50MB 却不发 body，console 端点必须秒回 403）。

### 7.5 错误码 → HTTP 状态

| 状态 | code |
| --- | --- |
| 400 | `bad-key` `bad-which` `bad-text` `bad-mode` `bad-sha256` `bad-edit` `bad-edit-op` `bad-edit-range` `line-out-of-range` `overlap` `mixed-edit-kinds` `bad-backup-id` `bad-path` `bad-root` `bad-diary-config` `bad-body` |
| 401 | `missing-agent-token`、`未授权：请提供控制台访问令牌` |
| 403 | `bad-agent-token` `not-allowlisted` `diary-disabled` `console-only` `path-escape` |
| 404 | `not-found` `unknown-diary-op` `unknown-diary-console-op` |
| 405 | `method-not-allowed` |
| 409 | `ambiguous-match` `stale-snapshot` `busy` |
| 413 | `write-too-large` `file-too-large` `body-too-large` |
| 415 | 请求必须是 application/json |
| 429 | `daily-write-limit` |
| 500 | `backup-failed`、未登记 code 的兜底 `internal-error` |
| 503 | `usage-unreadable`；以及**未就绪模块**的 `module-unavailable`（由基础层回，见 §13） |

> 以上 11 个端点**都不返回提示词正文**；提示词走的是基础自己的 `/api/preset/sim-prompt*`（§7.6），
> 模块只**贡献片段正文**，不实现那条路由。

### 7.6 提示词编辑边界（基础端点 `/api/preset/sim-prompt*`，模块片段在此进出）

日记自己不实现这条路由；它是基础控制台「仿真提示词」的接口，本节只写**与模块片段相关的契约**。
以下所有字段与错误码都在真实桥接子进程上实测过（临时副本 + 临时数据根 + 临时 `DSH_HOME`）：

```
GET  qq-chat-v2 → 200 { content, base, fragments:[{id:"diary:diary-block.yml", heading, sha256, text}] }
GET  qq-chat    → 200 { content, base, fragments:[] }      ← 一代不注入
旧协议 原样提交          → 200 { ok:true, unchanged:true, legacy:true, fragmentGuard:"none" }
旧协议 改一个字符        → 409 preset-legacy-content-modified
新协议 base 未变         → 200 { ok:true, unchanged:true, fragmentGuard:"verified" }
新协议 片段 sha 错       → 409 fragment-stale
新协议 漏报片段          → 409 fragments-incomplete
新协议 缺 sha256        → 400 fragment-sha-required
```

**GET `/api/preset/sim-prompt?preset=<预设名>` 返回三段**（实测字段）：

| 字段 | 含义 | 可编辑 |
| --- | --- | --- |
| `content` | `base` + 模块片段的**合成物** | **否**（兼容字段，仅供只读展示） |
| `base` | 基础可编辑源（`dsh/agent-presets/<preset>/agent.cordis.yml` 里的 `persona.prefix`） | **是** |
| `fragments` | 模块贡献的只读片段数组，每项含 `{ id, heading, sha256, text }` | **否** |

外加 `chars` / `bytes` / `warnings` / `status`（`installed`、`installKind`、`promptEditable`、`saveMode`）/ `presets`。
`fragments` 按 `preset` 过滤——一代 `qq-chat` 拿到的是空数组，二代 `qq-chat-v2` 拿到 1 条。

**保存 `POST /api/preset/sim-prompt` 两种协议**：

| 协议 | 请求体 | 行为 |
| --- | --- | --- |
| **新协议（推荐）** | `{ preset, base, fragments?: [{ id, sha256 }, …] }` | 只落盘 `base`；片段由服务端按 id 重新拼回。带 `fragments` ⇒ `fragmentGuard: 'verified'` |
| **旧协议（兼容）** | `{ preset, content }` | **只接受严格原样**：`content` 与当前合成物逐字节一致（忽略行尾/尾空白）→ 返回 `unchanged:true, legacy:true` 且**不写盘**；改了任何字符（包括片段里一个字符）→ **409 `preset-legacy-content-modified`** |

为什么旧协议这么严：旧协议无法可靠区分「改的是基础文本」还是「改的是只读片段」。
早期用「精确 replace 片段原文」还原基础源，用户把 `【日记：` 改成 `【日记改：` 就匹配不到，
改动会被当基础文本写进源，基础源随即重新出现 `qq_diary_*`。**宁可让旧客户端重读一次**。

**`fragmentGuard` 的语义**（保存响应里的字段，必须如实理解）：

| 值 | 含义 | 是否具版本冲突保护 |
| --- | --- | --- |
| `'verified'` | 客户端声明了 `fragments` 且逐条通过 id + sha256 校验 | **有**：片段过期会 409 `fragment-stale` |
| `'none'` | 客户端只交 `base`（或走旧协议未改动的分支） | **无**：不会因为片段已更新而拒绝，服务端按当前片段重新合成 |

**保存相关错误码**：

| 状态 | code | 触发条件 |
| --- | --- | --- |
| 400 | `fragments-not-array` | `fragments` 存在但不是数组（整体省略是合法的） |
| 400 | `fragment-malformed` | 条目不是对象，或缺非空 `id` |
| 400 | `fragment-sha-required` | 条目缺 `sha256`（**不接受「省略就跳过校验」**） |
| 400 | `fragment-duplicate` | 同一次提交里 `id` 重复 |
| 409 | `fragment-stale` | 该 id 当前不存在 / 模块已不可用，或 `sha256` 与当前不符 |
| 409 | `fragments-incomplete` | 声明了 `fragments` 却漏掉当前某个片段（想只改基础、跳过校验时会撞到这个） |
| 409 | `preset-legacy-content-modified` | 旧协议提交的内容与当前合成物不一致 |
| 409 | `preset-requires-build` | 当前是 bundle patch 形态且本进程没有运行时渲染器 |

集合语义：声明了 `fragments` 就必须**覆盖当前全部片段**（集合相等、顺序无关），不能只声明一部分。

### 7.7 保存 / 还原的两种安装形式

预设装进 DSH 有两种形态，`presetInstallKind(preset)` 现算（先查 patch，再查 cordis，都没有就是 `null`）：

| 形态 | 判据 | 保存/还原时写什么 | 产物要求 |
| --- | --- | --- | --- |
| **bundle patch** | `plugins/qq-agent-presets/presets/<preset>.patch.yml` 存在 | 先用 `renderPatch(preset, { source, promptFragments })` **重新渲染**再原子写；渲染器不在场 ⇒ 409 `preset-requires-build`，一个字节都不动 | 产物里**恰 1 份**片段，基础源**纯净** |
| **cordis** | `<DSH_HOME>/.agent-presets/<preset>/agent.cordis.yml` 存在 | 不能直接拷源（源里没有片段）；走 `injectFragmentsIntoPresetYaml(source, fragments)` 注入后写安装副本 | 同上 |

两种形态的共同不变量：**基础源纯净**（`dsh/agent-presets/qq-chat-v2/agent.cordis.yml` 里没有日记段）
+ **安装产物里恰 1 份片段**。顺序也是共同的：**先渲染、后动盘**（渲染失败时源文件一个字节都没动，
所以不需要回滚）；写安装产物失败时，只有确认目标仍是旧版才回滚源，其余（updated/unknown/missing）停下交人工。

**实测对照**（临时副本里接入 diary 后跑 `node scripts/build-agent-preset-patches.mjs`）：

| 预设 | 源文件里 `【日记：` | 构建出的 `.patch.yml` 里 `【日记：` | 结论 |
| --- | --- | --- | --- |
| `qq-chat-v2` | 0 | **1** | 源纯净 + 产物恰 1 份 ✔ |
| `qq-chat`（一代） | 1（自带） | 1 | 不注入，沿用自带那份 ✔（若也不加 `presets` 限定就会变 2 份） |

> 工作区里**已提交**的 `plugins/qq-agent-presets/presets/qq-chat-v2.patch.yml` 当前 `【日记：` 为 0 ——
> 那是最后一次构建时接入清单里没有 `diary`（`config/modules.jsonc` 的 diary 行是注释状态）。
> 要让已安装产物也带上日记段，得先接入 diary 再重新跑构建脚本；这一步属于用户的安装流程，
> 本文不替用户执行。

```
GET  /api/preset/sim-prompt?preset=qq-chat-v2   → { content, base, fragments:[{id,sha256,text}] }
POST /api/preset/sim-prompt  { preset, base, fragments:[{id,sha256}] }  → fragmentGuard:'verified'
POST /api/preset/sim-prompt/restore { preset, file? }                   → 同样重新渲染/注入，产物含片段
GET  /api/preset/sim-prompt/backups?preset=…                            → 备份列表
```

---

## 8. 控制台变化

| | 接入且就绪 | 未接入 / disabled / unavailable |
| --- | --- | --- |
| `GET /api/modules` | 含 diary 的专栏描述（`sectionUrl`/`scriptUrl`/7 个 `endpoints`） | **空数组**（只列 ready） |
| 导航项 | 出现「鱼缸日记」（带「隐私」角标） | **无** |
| 页面区块 | 拉 `/console/module-assets/diary/section.html` 插入 | 不加载 |
| 面板脚本 | 拉 `/console/module-assets/diary/panel.js` 并 `registerPage('diary', …)` | 不加载 |
| 前端请求 | 进入该专栏时才拉 3 个端点；**离开不轮询、不预设定时器** | 不发任何 diary 请求 |
| 搜索索引 | 区块插入后重建一次，日记页里的设置项可搜到 | 无残留 |
| 仿真提示词页 | 二代预设的「模块片段」只读区出现 1 条（`diary:diary-block.yml`），可编辑区是纯基础源 | 无该片段（一代预设本来也不注入） |

隐私红线：控制台**只渲染元数据**（字节数 / 行数 / sha256 / 时间 / 今日写入次数 / 备份份数），
永不渲染正文；前端也不发任何「取正文」的请求。

---

## 9. 移除

1. 从 `modules.jsonc` 删掉 diary 那一行（或改 `enabled:false`，两者差别见 §6.4）。
2. 重启桥接进程。
3. 结果：11 条路由 404、无导航项/区块/资产/请求；4 个 MCP 工具在**下次 DSH 重启**后消失；
   提示词不再注入日记段（基础源本来就没有，无需剥离），但**已安装到 DSH 的产物**要等下次
   保存/还原/重新构建才会同步（见 §7.7）。
4. **数据保留**：`<diaryRoot>/Fish Diary/*.txt`、`<stateDir>/diary-{usage,audit,config}.json*`、
   `<stateDir>/diary-backups/` 全部原样保留，不清空不迁移。

---

## 10. 预计耗时

| 场景 | 预计 | 前提 |
| --- | --- | --- |
| 使用者完成接入（改清单 + 配路径 + 重启 + 核对） | 10 ~ 20 分钟 | 已熟悉 `modules.jsonc`；`diaryRoot`/`stateDir` 已确定 |
| 真实验证（在真实 QQ 里跑一遍读/写/改/删） | 30 ~ 60 分钟 | 需要用户另行安排真机验证窗口 |

以上为**估算**，本轮**未做计时实验**，不提供任何「实测 X 秒」数字。

---

## 11. 背后的机制

```
QQ 会话 / MCP 客户端
  → qq_diary_* 工具（Selectable/Diary/tools.mjs 的 handler）
  → agentApi('/api/socialV2/diary/<op>')            ← 真实 HTTP
       headers: x-console-token（全局控制台鉴权）
                x-agent-call: 1 + x-agent-token: <会话令牌>
  → 基础 HTTP 层：Host 校验 → 控制台令牌 → agent 调用隔离 → CSRF → 模式/开关闸门
                  → 无内置端点匹配 → 模块路由分派（逐请求注入 sendJson/readBody）
  → Selectable/Diary/src/routes.mjs   handleAgent：读 body → agentGate → 业务
  → diary-service（buildStore 单例，限额变化才重建）
  → diary-store：路径白名单 → 编码/EOL 识别 → 额度计数 → 备份 → 原子写 → 审计
  → <diaryRoot>/Fish Diary/*.txt + <stateDir>/{usage,backups,audit}
```

控制台侧同理，只是走 `/api/diary/*` 的 7 条 console 端点，且**先鉴权再读 body**。

**归属**：

| 能力 | 归属 |
| --- | --- |
| 会话令牌、模式准入、工具开关、控制台管理员判定、Host/CSRF | 基础 |
| 全局请求体上限（1 000 000） | 基础共享实现（`shared/core/http-limits.mjs`） |
| 清单解析、依赖图、装配、模块路由分派、503 未就绪提示 | 基础（`src/app/assemble.mjs`、`src/core/module-registry.mjs`、`src/bridge.js`） |
| 日记读写、额度、备份、审计、配置、usage 重置 | 本模块 |
| 提示片段**正文与声明**（`prompt/diary-block.yml`、`staging.prompts`、`manifest.json` 的 `promptFragments`） | 本模块 |
| 提示片段的**注入/过滤/渲染**（`collectModulePromptFragmentRecords`、`renderPatch`、`injectFragmentsIntoPresetYaml`、构建脚本） | 基础 |

---

## 12. 验证状态

本节及第 15 节列出的测试和结果是当时开发工作区的历史记录，不表示当前候选已重新通过。当前候选未包含其中多数 `scripts/test-*.mjs`、`browser-console-e2e.mjs` 与 `child-close.mjs`，不能直接在此候选中执行这些命令。当前候选的验证范围以单独的交付证据为准。

分三类，互不冒充。

### 12.1 已实际执行且通过（命令 + 结果）

| 套件 | 结果 |
| --- | --- |
| `node scripts/test-module-assembly.mjs` | 26 pass / 0 fail |
| `node scripts/test-diary-store.mjs` | 86 / 86 通过 |
| `node scripts/test-diary-endpoints.mjs` | 25 tests / 25 pass / 0 fail |
| `node scripts/test-diary-console.mjs` | 13 tests / 13 pass / 0 fail |
| `node scripts/test-mcp-l1-tool-matrix.mjs` | 4 tests / 4 pass / 0 fail |
| `node scripts/test-mcp-l2-call-chain.mjs` | 4 tests / 4 pass / 0 fail |
| `node scripts/test-mcp-config-access-trace.mjs` | 3 tests / 3 pass / 0 fail |
| `node scripts/test-native-entry-isolation.mjs` | 3 tests / 3 pass / 0 fail |
| `node scripts/test-harness-isolation-negative.mjs` | 13 pass / 0 fail / 0 skip |
| `node scripts/test-preset-prompt.mjs` | 12 tests / 12 pass / 0 fail |
| `node --test scripts/test-preset-prompt-publish.mjs` | **11 tests / 11 pass / 0 fail**（含一代 bundle restore、按 file 字段恢复、多备份区分） |
| `node scripts/test-module-prompt-gating.mjs` | 14 tests / 14 pass / 0 fail（C2 变异锚点已随实现签名更新为 `collectModulePromptFragments(options = {})`，变异重新生效） |
| `node --test scripts/test-preset-install-shape.mjs` | **ALL PASS（failures=0）**。此前的 `QQ_BRIDGE_DIARY_ROOT 最终上下文缺失` 已修：夹具让 DSH_HOME 与 harness 共用同一棵受控根，未放宽隔离守卫 |

本次修订文档时另外实跑的**临时核对脚本**（`%TEMP%` 下，未入库；只碰临时目录）：

| 核对项 | 结果 |
| --- | --- |
| three states 诊断（入口缺失 / disabled / 未接入） | `bridge.log` 分别写入 `模块 diary 不可用：模块入口不存在：…` + `diary=unavailable` / `diary=disabled` / `（未接入任何模块）`；三者 `/api/modules` 均为 `[]`，`/api/diary/status` 均 404 |
| 未就绪但已声明路径 | 真实 `src/bridge.js` 子进程、缺 `data-paths`：`/api/diary/status` 与 agent 端点均 **503** `{"code":"module-unavailable","error":"模块「diary」已接入但当前不可用：缺少必需基础能力：data-paths"}`；日志 `模块 diary 不可用：缺少必需基础能力：data-paths` |
| 运行时开关 | `enabled:false` → 下一次调用 403 `diary-disabled`（控制台 status 仍 200 且 `enabled:false`）；改回 true → 200；`tools.write=false` → write 403、read 200；全程未重启 |
| `reset-usage` | 写 3 次后 `{"notebook":3}` → 调用后 `diary-usage.json` 变 `{"notebook":0,"privy":0}`，返回 `before/after/day/which` |
| `restore` / `cleanup` / `audit` | restore 用 `backupId` 与别名 `id` 都能恢复（正文回到旧版本）；cleanup 不传 `which` 清两本、返回 `{keep, removed, total}`；audit 默认 50 条、`limit=1` 得 1 条、字段白名单 8 个 |
| `write` 的 sha256 | 带错误 sha256 仍 **200 并写入**（未生效）；`edit`/`delete` 带错误 sha256 → **409 `stale-snapshot`** |
| 样例配置 | `loadDiaryConfig` 加载样例 → `source:'file'`、`corrupt:false`，与默认值逐字段相等；覆盖用户配置会把 `dailyWrites/backupKeep/tools.edit` 重置（见 §6.2 表） |
| 提示片段正向贡献 | 真实子进程：`GET /api/preset/sim-prompt?preset=qq-chat-v2` → `fragments` 恰 1 条（id=`diary:diary-block.yml`，含 heading/sha256/text），`base` 内无 `【日记：`；同一接口 `preset=qq-chat` → `fragments:[]` 且 `base` 自带日记段 |
| 编辑边界 | 旧协议原样 → 200 `unchanged:true, legacy:true, fragmentGuard:'none'`；旧协议改一个字符 → 409 `preset-legacy-content-modified`；新协议 `base` 未变 → 200 `fragmentGuard:'verified'`；sha 错 → 409 `fragment-stale`；漏片段 → 409 `fragments-incomplete`；缺 sha → 400 `fragment-sha-required` |
| 构建期片段注入 | 临时副本接入 diary 后跑 `build-agent-preset-patches.mjs`：`qq-chat-v2` 源纯净（0）→ 产物 `【日记：` = **1**；`qq-chat` 源自带 1 → 产物仍 1（不重复注入） |

### 12.2 待补（本轮未完成）

- **浏览器端到端断言**：`scripts/browser-console-e2e.mjs`（真实 headless Chrome + CDP）。
  当前版本为 **44 pass / 0 fail / 0 skip，exit 0（约 24 秒，依赖已改为完整复制）**，覆盖 A0（端口归属到子进程 PID）、
  A5/A5b/A5c（panel 回填状态卡片、限额输入、状态表、备份区）、A6a–A6d（DOM 含 input.value 与 JSON 都
  不含正文、元数据非空）、B1/B2（真实 `Page.reload` 与深链）、C1（导航前后 3s 窗口内零 diary 请求 +
  C1b 采集器自证）、D1/D1b（浏览器侧资产走 query 令牌 200）与 Node 侧 D2/D3（401/404）。
  **已知范围限制**（不隐藏）：B1 能在鉴权开启下停在控制台页，靠的是 CDP
  `Network.setExtraHTTPHeaders` 给**文档请求**注入 `x-console-token`，
  这是"带令牌的客户端"行为，**不是**普通用户从地址栏刷新的路径；
  纯 401 令牌页那条路径无法自动验证（页面用 `prompt()` 询问令牌，会卡住渲染进程）。
  未在 Edge 上验证，也未在真实 DSH 中验证。
- **深链刷新后的鉴权恢复**：reload 会丢掉 `?token=`（控制台用 `history.replaceState` 抹掉令牌），
  落回 401 令牌页；「令牌页自动恢复进日记页」没有自动化断言。
- ~~`test-preset-install-shape` 失败~~：**已修**。夹具原先把整份 `process.env` 换成只含
  `DSH_HOME` 的桩，丢掉隔离守卫要求的数据根；现在 DSH_HOME 与 harness 共用同一棵受控根，
  隔离守卫未放宽。当前 **ALL PASS（failures=0）**，见 §12.1。

### 12.3 用户另行安排（本批不执行）

- **真实 QQ / 平台业务操作**：需要在全真实环境下验证；本批未做，也不自动执行。
- **真实 DSH 重启与工具 schema 刷新**：schema 在 DSH 启动时注册，重启后是否消失需真机确认。
- **真实数据接入**：`diaryRoot`/`stateDir` 指向真实位置由用户决定；本批未迁移任何真实数据。

---

## 13. 排错：可读诊断到底在哪

先把一个容易搞错的点说清：**`GET /api/modules` 只返回「已接入且已就绪」的专栏**。
`not-integrated`（没接入）/ `disabled`（`enabled:false`）/ `unavailable`（接入了但起不来）
**都不会出现在里面**，清单为空不代表「没有日记模块」——它只代表「没有可渲染的专栏」。
所以它**不能**用来判断失败原因。

真实可读的诊断有四个来源：

**① `state/bridge.log`（最全；同时打到 stdout 和该文件）**

装配阶段每次启动都会写两类行：

```
模块 diary 已激活并发布（tools=5 routes=2 console=1）
可选模块装配完成：diary=ready
```

失败时是（实测得到的原文）：

| 情况 | 日志行 |
| --- | --- |
| 入口不存在 | `模块 diary 不可用：模块入口不存在：..\diary\index.mjs` + `可选模块装配完成：diary=unavailable` |
| 缺基础能力（如没给路径） | `模块 diary 不可用：缺少必需基础能力：data-paths` + `…diary=unavailable` |
| 清单里写了 `enabled:false` | `可选模块装配完成：diary=disabled` |
| 清单里没有 diary | `可选模块装配完成：（未接入任何模块）` |
| 清单本身写坏（JSONC/结构） | `可选模块装配失败（基础继续运行）：<脱敏原因>` |
| 启动抛错 | `模块 diary 激活失败（不可用）：<原始错误>` |

日志按 20000 行轮转、保留 3 份（`bridge.log` → `.1` → `.2` → `.3`）。
注意：**双实例**（另一个实例占着锁/端口）那几条退出路径是刻意不写 `bridge.log` 的
（避免两个实例写同一个文件），可判读信息只在 stderr。

**② 未就绪模块的 HTTP 响应（503）**

已 import 成功、路径也已声明、但没激活成功时，它的路径**不会退化成 404**，而是：

```json
{"ok":false,"code":"module-unavailable","module":"diary","state":"unavailable",
 "error":"模块「diary」已接入但当前不可用：缺少必需基础能力：data-paths"}
```

`error` 里带着注册表记下的原因。
**注意"读到原因"的前提**：这是**鉴权通过之后**、针对**已声明路径**的请求才拿得到的诊断，
不是匿名握手——401/403 响应里**不含** `moduleId` 与失效原因（见 §15.5）。

判据（与 §15.5 同一张表，这里不重复第二套说法）：

| 情形 | 路径归属 | 响应 |
| --- | --- | --- |
| 入口缺失 / 加载失败 / 无 `manifest` / id 不一致 / 缺 `create` | 无（代码没读到） | 404 |
| 已加载、`manifest` 合法、id 一致，仅**依赖不满足** | **保留** | 503 `module-unavailable` |
| 已加载但缺基础能力 / `start()` 抛错 | **保留** | 503 `module-unavailable` |

**③ MCP 进程 stderr 的 `[mcp] 模块工具诊断`**

MCP 侧装配工具注册函数时（与桥接走**同一套** `loadModulesConfig` + 依赖图）会给脱敏诊断：

```
[mcp] 模块工具诊断：entry-missing diary
[mcp] 模块工具诊断：import-failed diary <kind>
[mcp] 模块工具诊断：manifest-missing diary
[mcp] 模块工具诊断：manifest-id-mismatch diary
[mcp] 模块工具诊断：dependency-blocked diary <reason>
[mcp] 模块工具诊断：manifest-invalid <kind@field>
[mcp] 模块工具诊断：assembler-unavailable <kind>
```

只看「工具在不在」时，这里是唯一能区分「没接入」与「接入失败」的地方。诊断只含固定 kind + 模块 id，
**不含配置取值**（清单里可能有凭据）。

**④ 进程内注册表快照（仅开发/测试）**

`moduleRegistry.snapshot()` 能给出 `{id, displayName, state, reason}` 全量四态，
`unavailableClaimOf(path)` 能查「这条路径被哪个未就绪模块占用」。但它**没有 HTTP 端点**，
只能在进程内（harness / 调试脚本）读——不要在排错文档里假装它能在页面上看到。

### 常见故障对照

| 现象 | 去哪看 | 常见原因 |
| --- | --- | --- |
| `diary=unavailable`，reason 含 `缺少必需基础能力` | bridge.log ①（另有 ② 的 503 响应体） | 没给 `diaryRoot`/`stateDir`，或给的不是绝对路径 |
| `entry-missing` | bridge.log ①、MCP stderr ③ | `Selectable/Diary/index.mjs` 不存在、目录名大小写不符、清单 `entry` 写错 |
| `id-mismatch` | bridge.log ①、MCP stderr ③ | 清单 `id` 与 `manifest.id` 不一致（都应是 `diary`） |
| 端点 503 `module-unavailable` | 响应体 `error` 字段 | 已 import 但未激活（缺基础能力 / 依赖 / start 抛错） |
| 端点 404 `not found` | bridge.log ① | 没接入 / `enabled:false` / 入口缺失（都没声明路径） |
| 工具调用 403 `diary-disabled` | `/api/diary/status` 的 `enabled`/`tools` | `diary-config.json` 里总开关或该工具开关被关（热生效，不用重启） |
| 工具不在 DSH 工具表 | MCP stderr ③ | 需要重启 **DSH**；只重启桥接不够 |
| 写入 429 `daily-write-limit` | `/api/diary/status` 的 `usedToday`/`dailyWrites` | 当日该本写满（默认 10 次/北京日）；可控制台重置或调限额 |
| 写入 413 `body-too-large` | 响应 `error` 文案 | 整个 JSON 请求体（含外壳）超 1 000 000 字节 |
| `/api/diary/*` 一律 403 `console-only` | 请求头 | 带 `x-agent-token`/`x-agent-call` 会被判为 agent，不能调 console 面 |
| `/api/diary/*` 一律 401 | 请求头 | 缺 `x-console-token`（或 `?token=`） |

---

## 14. 组合关系

- **与记忆**：完全独立。移除日记不影响记忆读写与快照。
- **与巡逻**：完全独立。日记不是巡逻的必经收尾步骤。
- **与分享**：日记不参与分享决策；移除后分享照常。
- **与聊天**：移除日记后 QQ 收发不受影响；日记正文也不会被自动塞进聊天上下文
  （只有模型主动调 `qq_diary_read` 才读）。
- **与控制台其它专栏**：基础只把模块注册描述当数据用，不认识日记内部；任一模块
  unavailable 都不拖垮其它模块（失败只沿硬依赖链传播）。

---

## 15. 最终实现口径（2026-11-30 收口）

### 15.1 依赖隔离：完整复制，不建链接

离线测试曾用 junction 把仓库 `node_modules` 链进临时树。2026-11-30 发生过两次
**依赖被清空**事件（机制未查明），因此三处测试改为**完整复制依赖**
（`cpSync(..., { dereference: false })`），复制失败直接抛错、不退回链接。

代价：浏览器 e2e 从约 13 秒升到约 24 秒，t6 从约 8 秒升到约 57 秒。
这是隔离的代价，不是性能回归。

### 15.2 关闭边界：没有 close 就是失败

`scripts/child-close.mjs` 在 spawn 后立刻登记一次性 close 记录。
`stopAndAwaitClose()` **只认 close**：

- `exit` 不算 close（进程可能还没完成资源收口）
- 超时不算成功，SIGKILL 之后再等一次真实 close
- 仍未 close → 返回 `never-closed` → 调用方**保留树/profile** 并让退出码非零

`exit` 不等于"进程必然还在跑"，它只是**不能替代 close** 作为资源收口证据。

### 15.3 静态判定与动态失败的边界

**可静态判定**（构建期与运行期结论一致）：
入口定位、`manifest.id` 身份、`create` 是否存在、硬依赖闭包、依赖环。

**只能动态判定**（构建期不做，两侧允许不同）：
缺少基础能力、`start()` 抛错。这些情况下构建期仍会收片段，运行期是 unavailable。
**这是设计内差异，不宣称两侧相等。**

### 15.4 依赖失败传播与顺序无关

`planDependencyOrder` 用 `failed` 集合 + 不动点传播。多级硬依赖链上，
无论清单顺序如何，被阻断的闭包一致。

### 15.5 失效模块的路径归属

| 情形 | 路径归属 | 响应 |
| --- | --- | --- |
| 入口缺失 / 加载失败 / 无 manifest / id 不一致 / 缺 create | 无（代码未读到） | 404 |
| 已加载、manifest 合法、id 一致，仅依赖不满足 | **保留** | 503 `module-unavailable` |

鉴权在失效判定**之前**：401/403 响应不含模块 id 与失效原因。

### 15.6 测试清单

`scripts/test-suite-manifest.mjs` 的 `R3_MODULE_TESTS`（13 项）注册进 `FULL_TESTS`。
`browser-console-e2e.mjs` 需要真实 headless Chrome，**不注册**，属显式 e2e 命令。
