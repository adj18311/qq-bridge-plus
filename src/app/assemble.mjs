/**
 * 模块装配入口（**唯一**允许 import 可选模块实现的基础文件）。
 *
 * 为什么单独一层：任务卡要求「基础业务代码不能无条件导入所有可选模块」。
 * 如果 `bridge.js` 直接 import `Selectable/Diary/index.mjs`，那模块就被钉死在基础里，
 * 移除目录就会 MODULE_NOT_FOUND。所以只有本文件做动态导入，且**按接入清单**决定导不导入。
 *
 * 三层路径根（Codex 裁决，Basic 与 Selectable 是**兄弟目录**）：
 *   projectRoot    仓库根（含 Basic/ 与 Selectable/）
 *   basicRoot      基础根（当前过渡期 = projectRoot）
 *   selectableRoot 可选模块根（当前过渡期 = projectRoot/Selectable）
 *
 * 导入零副作用：本文件不读盘、不建目录；`assembleModules()` 才是显式启动点。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createModuleRegistry, MODULE_STATE } from '../core/module-registry.mjs';
import { parseJsonc } from '../core/jsonc.mjs';
import { resolveHostPaths } from './paths.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** 基础根：当前过渡期等于仓库根。Basic/ 落地后改为 path.join(PROJECT_ROOT,'Basic')。 */
export const BASIC_ROOT = path.resolve(__dirname, '..', '..');
/** 项目根：Basic/ 与 Selectable/ 的父目录。过渡期二者相同。 */
export const PROJECT_ROOT = BASIC_ROOT;
/** 可选模块根：与 basicRoot 平级。 */
export const SELECTABLE_ROOT = path.join(PROJECT_ROOT, 'Selectable');
/** 基础接入清单（描述「接入了哪些模块」）。 */
export const MODULES_CONFIG_RELATIVE = path.join('config', 'modules.jsonc');

/**
 * 宿主**能提供**的基础服务全集（能力目录）。
 *
 * 这是「有哪些能力可给」，**不是**「每个模块都会拿到」。实际注入 = 本全集 ∩ 模块声明
 * （manifest.requiresBase）∩ 宿主确实提供了实现的那些。
 */
export const BASE_SERVICE_NAMES = Object.freeze([
  'superMemoryHost',
  'logger', 'sendJson', 'readBody', 'agentTokenOk', 'v2SessionAllowed',
  'v2ToolEnabled', 'isConsoleAdminRequestV2', 'diaryRoot', 'stateDir', 'tieba',
  // 注意：这里是【注入字段名】，不是能力名。能力名是 'column-session'（带连字符），
  // 而 pickServices 的注入循环按 src[name] 取同名字段，所以必须写驼峰 columnSession。
  'columnSession',
  // 基础状态目录（≠ stateDir 那个日记根）。见 SERVICE_AVAILABILITY 里 state-dir 的注释。
  'baseStateDir',
  // 小黑盒的闭包侧宿主门面（9 个成员，形状见 Selectable/XiaoHeiHe/index.mjs REQUIRED_HOST_SERVICES）
  'xiaoheiheHost',
  // QZone 的过渡宿主能力门面（窄方法，形状见 bridge.js createQzoneRuntimeFacade）。
  // 能力名 'qzone-runtime'，注入字段驼峰 qzoneRuntime。
  'qzoneRuntime', 'newPatrol'
]);

/** qzone-runtime 门面必须有的成员（与 bridge.js QZONE_RUNTIME_MODULE_SERVICES 一一对应）。 */
const QZONE_RUNTIME_MEMBERS = Object.freeze([
  'getRuntime', 'startMaintenance', 'stopMaintenance', 'sendOwnerPrivateWithReceipt', 'recoveryIdentity', 'recoveryReady', 'readRecoveryOwnerSpace', 'opportunityContext', 'deliverOpportunity'
]);

/** xiaoheihe-host 门面必须有的 9 个成员。 */
const XHH_HOST_MEMBERS = Object.freeze([
  'columnAuth', 'columnSettings', 'agentPaused', 'consoleToken',
  'ensureSettings', 'replaceSettingsSnapshot', 'recordAudit', 'getAuditDir', 'patrol'
]);

/** column-session 模块需要的 facade 函数名（context.services.columnSession）。 */
const COLUMN_SESSION_FUNCTIONS = Object.freeze([
  'sessionFromRequest',
  'sessionTokenFromRequest',
  'sessionCookie',
  'clearSessionCookie',
  'operatorCode',
  'audit'
]);

/** Tieba 模块需要的嵌套 facade 函数名（context.services.tieba）。 */
const TIEBA_FACADE_FUNCTIONS = Object.freeze([
  'logger',
  'v2ToolEnabled',
  'agentTokenOk',
  'v2SessionAllowed',
  'backgroundTiebaReadTokenOk',
  'tiebaAllowFakeIp',
  'isPatrolActiveTime',
  'hasSharedOwnerPatrolSession',
  'maybeSendTiebaPatrolReport'
]);
/** facade.config 的无参访问器名。 */
const TIEBA_CONFIG_ACCESSORS = Object.freeze([
  'allowFakeIp', 'cookieFile', 'backgroundPatrolEnabled', 'patrolRaw'
]);

/** 能力名 → 判断宿主是否真的提供了该能力。缺实现即视为该能力不可用。 */
/** 绝对路径判定：不接受相对路径与空串。 */
function isAbsPath(value) {
  return typeof value === 'string' && value !== '' && path.isAbsolute(value);
}

const SERVICE_AVAILABILITY = Object.freeze({
  // The bridge owns the session roster, Desktop, reviewed transport, policy
  // and data path. Only its revocable lifecycle facade crosses this boundary.
  'super-memory-host': s => typeof s.superMemoryHost?.bindSuperMemory === 'function'
    && typeof s.superMemoryHost.unbindSuperMemory === 'function',
  // http：宿主**确实提供**模块路由分派协议才算可用，不能写成 ()=>true --
  // 那只是"能力名存在"，不是"宿主实现了它"。判定依据是宿主注入的 routing 钩子。
  // sendJson / readBody 是**逐请求**注入的句柄（见 bridge 的模块路由分派），
  // 不存在于长期 services 里是正常的，所以不拿它们存在性来判。
  http: (s) => !!s.__routing && typeof s.__routing === 'object' && s.__routing.routeDispatch === true,
  // 会话门禁是**三步**：令牌 → 模式准入 → 工具开关。声明 session-auth 的模块
  // （日记的 4 个 agent 端点）三步都要用，少放 v2ToolEnabled 就会在第一条请求上 500。
  'session-auth': (s) => typeof s.agentTokenOk === 'function'
    && typeof s.v2SessionAllowed === 'function'
    && typeof s.v2ToolEnabled === 'function',
  'console-auth': (s) => typeof s.isConsoleAdminRequestV2 === 'function',
  logger: (s) => typeof s.logger === 'function',
  // data-paths：Diary 需要**两个**路径都可用（缺一不可，且必须绝对路径）。
  // 用 || 会让"只给了一个"错误地通过；相对路径会让 cwd 悄悄决定数据位置。
  'data-paths': (s) => isAbsPath(s.diaryRoot) && isAbsPath(s.stateDir),
  // state-dir：只要求【基础状态目录】可用（小黑盒只需要它，不该被 diaryRoot 连带要求）。
  //
  // ⚠️ 必须用 baseStateDir 而不是 stateDir：
  //    services.stateDir 是**日记根**（bridge.js:1352 = QQ_BRIDGE_DIARY_STATE_DIR），
  //    与基础 STATE_DIR（HOST_PATHS.stateDir）默认不同。
  //    直接复用 stateDir 会让模块静默读写到日记目录。
  'state-dir': (s) => isAbsPath(s.baseStateDir),
  // xiaoheihe-host：闭包侧宿主的 9 个成员。只检查存在性/类型，不调用任何成员。
  'xiaoheihe-host': (s) => {
    const h = s?.xiaoheiheHost;
    if (h === null || typeof h !== 'object' || Array.isArray(h)) return false;
    return XHH_HOST_MEMBERS.every((k) => (k === 'columnAuth' || k === 'columnSettings' || k === 'patrol')
      ? (h[k] !== null && typeof h[k] === 'object')
      : typeof h[k] === 'function');
  },
  // Tieba 以**一个嵌套 facade** 注入，对应模块的 context.services.tieba 契约。
  // 只检查函数存在性：不调用 config 访问器，也不收紧它们返回值的类型。
  tieba: (s) => tiebaFacadeAvailable(s),
  // qzone-runtime：QZone 的过渡宿主能力门面（窄宿主方法）。
  // 只检查方法存在性——不调用它们（那会创建 runtime / 启 tick，不是判定该做的事）。
  // 缺任意一个即视为不可用 => 模块装配时 fail-closed（missing-base-capability）。
  'new-patrol': (s) => ['createScheduler', 'isEnabled', 'isPlatformAvailable', 'getAvailability', 'dispatchOpportunity']
    .every((name) => typeof s.newPatrol?.[name] === 'function'),
  'qzone-runtime': (s) => {
    const f = s?.qzoneRuntime;
    if (f === null || typeof f !== 'object' || Array.isArray(f)) return false;
    return QZONE_RUNTIME_MEMBERS.every((k) => typeof f[k] === 'function');
  },
  // column-session：小黑盒专栏会话/cookie 的窄能力，同样以一个嵌套 facade 注入。
  // 键名是**能力名**（带连字符），注入字段是驼峰 columnSession（见 BASE_SERVICE_NAMES）。
  'column-session': (s) => columnSessionFacadeAvailable(s)
});

/**
 * 只校验 column-session facade 形状，**不调用任何函数**（与 tiebaFacadeAvailable 同款）。
 * facade 契约：6 个函数 + cookieName/cookiePath 两个非空字符串。
 *
 * fail-closed：facade 为 null（控制台尚未启动）或任一字段缺失 ⇒ 能力不可用，
 * 模块被判 missing-base-capability，而不是拿到一个调用就炸的空壳。
 */
function columnSessionFacadeAvailable(services) {
  const facade = services?.columnSession;
  if (facade === null || typeof facade !== 'object' || Array.isArray(facade)) return false;
  if (!COLUMN_SESSION_FUNCTIONS.every((name) => typeof facade[name] === 'function')) return false;
  if (typeof facade.cookieName !== 'string' || facade.cookieName === '') return false;
  if (typeof facade.cookiePath !== 'string' || facade.cookiePath === '') return false;
  return true;
}

/**
 * 只校验 facade 形状，**不调用任何 config 访问器**。
 * facade 契约：9 个函数 + config 的 4 个访问器 + 绝对路径 stateDir。
 */
function tiebaFacadeAvailable(services) {
  const facade = services?.tieba;
  if (facade === null || typeof facade !== 'object' || Array.isArray(facade)) return false;
  if (!TIEBA_FACADE_FUNCTIONS.every((name) => typeof facade[name] === 'function')) return false;
  const config = facade.config;
  if (config === null || typeof config !== 'object' || Array.isArray(config)) return false;
  if (!TIEBA_CONFIG_ACCESSORS.every((name) => typeof config[name] === 'function')) return false;
  return isAbsPath(facade.stateDir);
}

/**
 * 逐模块裁剪注入：只给该模块**声明需要**、且宿主**确实能提供**的服务。
 *
 * @param {object} services 宿主提供的服务全集
 * @param {object} manifest 模块清单（用 requiresBase 声明需要哪些能力）
 * @returns {{ injected: object, missing: string[] }} missing 非空 ⇒ 该模块不可用
 */
export function pickServices(services, manifest = null) {
  const src = (services && typeof services === 'object') ? services : {};
  if (manifest === null) return { injected: {}, missing: [] };

  const declared = Array.isArray(manifest.requiresBase) ? manifest.requiresBase : [];
  const missing = [];
  const allowedNames = new Set();

  for (const capability of declared) {
    if (capability === 'super-memory-host' && manifest.id !== 'super-memory') {
      missing.push(capability);
      continue;
    }
    const probe = SERVICE_AVAILABILITY[capability];
    if (typeof probe !== 'function') {
      // 声明了未知能力：按缺失处理，而不是默默忽略（否则模块以为自己拿到了）。
      missing.push(capability);
      continue;
    }
    if (!probe(src)) { missing.push(capability); continue; }
    // 能力 → 具体服务名的映射（同一个能力可以放出多个名字）。
    for (const name of serviceNamesOf(capability)) allowedNames.add(name);
  }

  const injected = {};
  for (const name of BASE_SERVICE_NAMES) {
    if (!allowedNames.has(name)) continue;
    if (!Object.prototype.hasOwnProperty.call(src, name)) continue;
    // null / undefined 视为「宿主没给」：注入一个空句柄只会让模块在第一条请求时才炸。
    if (src[name] === null || src[name] === undefined) continue;
    injected[name] = src[name];
  }
  return { injected, missing };
}

/** 能力名 → 该能力解锁的服务字段。未列出的能力只靠 SERVICE_AVAILABILITY 校验，不放字段。 */
function serviceNamesOf(capability) {
  switch (capability) {
    // http 能力不放行这些字段：它们是逐请求注入的，模块应通过 handle(req,res,url,handles) 取。
    case 'http': return [];
    case 'super-memory-host': return ['superMemoryHost'];
    case 'session-auth': return ['agentTokenOk', 'v2SessionAllowed', 'v2ToolEnabled'];
    case 'console-auth': return ['isConsoleAdminRequestV2'];
    case 'logger': return ['logger'];
    case 'data-paths': return ['diaryRoot', 'stateDir'];
    case 'state-dir': return ['baseStateDir'];
    case 'xiaoheihe-host': return ['xiaoheiheHost'];
    case 'qzone-runtime': return ['qzoneRuntime'];
    case 'new-patrol': return ['newPatrol'];
    case 'tieba': return ['tieba'];
    // 能力名带连字符，放出的是驼峰字段名（与 BASE_SERVICE_NAMES 里的条目逐字一致）。
    case 'column-session': return ['columnSession'];
    default: return [capability];
  }
}

/**
 * 构造**脱敏**的清单结构错误：只含固定 kind + 文件 + 字段位置。
 *
 * 为什么不用模板串拼原文：`enabled: "SYNTHETIC-PRIVATE-MARKER"` 这种非法标量
 * 一旦被拼进 message，就会随日志/HTTP 诊断一起外泄。配置里本来就可能有凭据。
 *
 * @param {string} kind 固定错误码
 * @param {string} file 清单文件路径
 * @param {string} field 字段位置（如 `modules[0].enabled`），不含取值
 */
export function manifestError(kind, file, field) {
  const error = new Error(`接入清单结构错误（${kind} @ ${field}）`);
  error.name = 'ManifestError';
  error.kind = kind;
  error.file = file ?? null;
  error.field = field ?? null;
  return error;
}

/**
 * 读接入清单。
 *
 * 语义：
 *   · 文件不存在 → 「没有任何可选模块」，返回空清单，属**合法组合**（A01）。
 *   · `Selectable/` 不存在 → 同上，合法。
 *   · 文件存在但语法/结构非法 → 抛错（真正无法解释的基础配置才允许明确失败）。
 *
 * 校验（装配前一次性做完，不等到 register 抛）：id 非空字符串、不重复；
 * enabled 只接受布尔（`"false"` 这种字符串**不**默认成 true，直接报错）。
 */
export function loadModulesConfig(options = {}) {
  // 清单定位规则**唯一**：显式 options.file > 环境变量 QQ_BRIDGE_MODULES_CONFIG > Basic/config/modules.jsonc。
  // 环境变量存在的唯一理由是让隔离测试/多装配点指向同一份清单 —— 桥接与该 MCP 进程
  // 必须看到同一个接入组合，不能各自按不同的默认路径推断。
  const file = options.file
    ?? process.env.QQ_BRIDGE_MODULES_CONFIG
    ?? path.join(BASIC_ROOT, MODULES_CONFIG_RELATIVE);
  if (!fs.existsSync(file)) return { modules: [], file: null };
  const text = fs.readFileSync(file, 'utf8');
  const parsed = parseJsonc(text, { file });
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`接入清单必须是对象：${file}`);
  }
  const list = parsed.modules;
  if (list === undefined) return { modules: [], file };
  if (!Array.isArray(list)) throw new Error(`接入清单的 modules 必须是数组：${file}`);

  const seen = new Set();
  const modules = list.map((item, index) => {
    const at = `modules[${index}]`;
    // 规矩：清单结构错误一律用**固定错误码 + 字段位置**表达，
    // 绝不把非法标量、重复 id 原文或任意 message 拼进错误文本。
    // 配置里可能就写着凭据，错误会进日志/HTTP 诊断，等于二次泄漏。
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw manifestError('manifest-item-not-object', file, at);
    }
    if (typeof item.id !== 'string' || item.id.trim() === '') {
      throw manifestError('manifest-id-invalid', file, `${at}.id`);
    }
    const id = item.id.trim();
    if (seen.has(id)) throw manifestError('manifest-id-duplicate', file, `${at}.id`);
    seen.add(id);
    if (item.enabled !== undefined && typeof item.enabled !== 'boolean') {
      throw manifestError('manifest-enabled-not-boolean', file, `${at}.enabled`);
    }
    if (item.entry !== undefined && typeof item.entry !== 'string') {
      throw manifestError('manifest-entry-not-string', file, `${at}.entry`);
    }
    if (item.config !== undefined && typeof item.config !== 'string') {
      throw manifestError('manifest-config-not-string', file, `${at}.config`);
    }
    return {
      id,
      index,
      enabled: id === 'super-memory' ? item.enabled === true : item.enabled !== false,
      entry: typeof item.entry === 'string' ? item.entry : null,
      config: typeof item.config === 'string' ? item.config : null
    };
  });
  return { modules, file };
}

/** 模块默认入口：`<selectableRoot>/<id>/index.mjs`。 */
function defaultEntryOf(selectableRoot, id) {
  return path.join(selectableRoot, id, 'index.mjs');
}

/**
 * 依赖图：环检测 + 启动顺序。
 *
 * 规则（Codex 裁决 C）：
 *   · 环内的模块标 unavailable（带环路径），**只**把失败传递给硬依赖它们的模块；
 *   · 独立模块继续；
 *   · 按拓扑序启动，硬依赖必须已经 ready 才允许下游 start。
 *
 * @returns {{ order: string[], cycles: string[][], blocked: Map<string,string> }}
 */
/**
 * 静态装配描述（**不 start**）：入口定位、manifest 身份、依赖计划。
 *
 * 为什么需要单独一个导出：构建期（scripts/build-agent-preset-patches.mjs）需要知道
 * "哪些模块会真的 ready"，才能决定要不要把它的提示片段注入产物。以前构建器自己写了一套
 * 近似规则（只按 id 拼目录、只 stat 目录），于是与运行期在下面这些点上分叉：
 *   · 显式 entry 的锚点（运行期相对 selectableRoot，构建期曾错误地相对 repoRoot）
 *   · 入口文件不存在（运行期 entry-missing，构建期仍收片段）
 *   · manifest.id 与清单 id 不一致（运行期 id-mismatch，构建期仍收）
 *   · 硬依赖缺失 / 依赖环（运行期 dependency-blocked，构建期仍收）
 *
 * 现在两侧共用**这一个**函数：构建器不再维护第二套规则。
 *
 * 边界（如实说明）：这里只做**静态可用性**判定，import 入口取 manifest、跑依赖图，
 * **不调用 create()/start()**，因此不覆盖"启动时才失败"的情形
 * （缺少基础能力、start() 抛错等）。那些情况下构建期仍会收片段，
 * 而运行期是 unavailable —— 这个差异是**设计内的**，不宣称两侧相等。
 *
 * @param {object} options
 * @param {string} options.selectableRoot 模块根
 * @param {string} [options.file] 清单路径（默认走 loadModulesConfig 的定位规则）
 * @returns {Promise<{
 *   modules: Array<{id:string, entryPath:string|null, manifest:object|null, staticState:'ready'|'unavailable'|'disabled', reason:string|null}>,
 *   readyEntries: Map<string, {manifest:object, entryPath:string}>
 * }>}
 */
export async function describeModulesStatic(options = {}) {
  const selectableRoot = options.selectableRoot ?? SELECTABLE_ROOT;
  // 与主装配同一条导入路径（原生 ESM）；测试可注入。
  const importModule = typeof options.importModule === 'function'
    ? options.importModule
    : (p) => import(pathToFileURL(p).href);
  const { modules } = loadModulesConfig(options);
  const results = [];
  const loaded = new Map();

  for (const item of modules) {
    // index 用于诊断占位（modules[N]），未知 id 不能原样回显。
    if (!item.enabled) {
      results.push({ id: item.id, index: item.index, entryPath: null, manifest: null, staticState: 'disabled', reason: 'disabled-in-config' });
      continue;
    }
    // 入口锚点与运行期**完全一致**：显式 entry 相对 selectableRoot。
    const entryPath = item.entry !== null
      ? path.resolve(selectableRoot, item.entry)
      : defaultEntryOf(selectableRoot, item.id);
    if (!fs.existsSync(entryPath)) {
      results.push({ id: item.id, index: item.index, entryPath, manifest: null, staticState: 'unavailable', reason: 'entry-missing' });
      continue;
    }
    let mod;
    try { mod = await importModule(entryPath); }
    catch (error) {
      results.push({ id: item.id, index: item.index, entryPath, manifest: null, staticState: 'unavailable', reason: 'import-failed' });
      continue;
    }
    const manifest = mod?.manifest ?? mod?.default?.manifest;
    if (!manifest || typeof manifest.id !== 'string') {
      results.push({ id: item.id, index: item.index, entryPath, manifest: null, staticState: 'unavailable', reason: 'manifest-missing' });
      continue;
    }
    if (manifest.id !== item.id) {
      results.push({ id: item.id, index: item.index, entryPath, manifest, mod, staticState: 'unavailable', reason: 'id-mismatch' });
      continue;
    }
    // ── 结构契约（可静态判定，不需要执行 create/start）─────────────────
    // 运行期在"依赖就绪 + 基础能力齐备"之后才检查 create 是否存在；
    // 但"模块导出了合法 manifest 却没有 create"是**结构缺陷**，与
    // "缺基础能力 / start() 抛错"那种**动态失败**不是一回事 ——
    // 前者在静态阶段就能确定，不应该被算作"设计内的动态差异"。
    const createFn = mod?.create ?? mod?.default?.create;
    if (typeof createFn !== 'function') {
      results.push({ id: item.id, index: item.index, entryPath, manifest, staticState: 'unavailable', reason: 'create-missing' });
      continue;
    }
    // 模块**声明的路径**（可选）：即使随后启动失败，这些路径仍属于它。
    // 基础据此返回 503 + 原因，而不是 404 ——「已接入但未就绪」不能混同「未接入」。
    // 这段是**静态可判定**的（只读导出），所以放在共享描述里，运行期直接用。
    const claimedPaths = [];
    if (typeof mod?.AGENT_PREFIX === 'string') claimedPaths.push({ kind: 'prefix', value: mod.AGENT_PREFIX });
    if (Array.isArray(mod?.CONSOLE_PATHS)) for (const cp of mod.CONSOLE_PATHS) claimedPaths.push({ kind: 'exact', value: cp });
    if (Array.isArray(mod?.LOCAL_TOKEN_PATHS)) {
      for (const routePath of mod.LOCAL_TOKEN_PATHS) claimedPaths.push({ kind: 'exact', value: routePath, preAuth: true });
    }

    loaded.set(item.id, { mod, manifest, entryPath, claimedPaths });
    // results 里必须带 mod/claimedPaths：运行期要拿它做 create/start 与路径登记，
    // 不能重新 import 一次（重复 import 有副作用，也违背"共用同一份描述"）。
    results.push({ id: item.id, index: item.index, entryPath, manifest, mod, claimedPaths, staticState: 'ready', reason: null });
  }

  // 依赖计划：与运行期同一个 planDependencyOrder（环 + 硬依赖缺失）。
  const plan = planDependencyOrder(new Map([...loaded].map(([id, v]) => [id, v.manifest])));
  for (const [id, reason] of plan.blocked) {
    const hit = results.find((r) => r.id === id);
    if (hit) { hit.staticState = 'unavailable'; hit.reason = 'dependency-blocked:' + reason; }
  }

  // 只有静态 ready 且未被依赖计划阻塞的才算"会贡献"
  const readyEntries = new Map();
  for (const r of results) {
    if (r.staticState === 'ready' && !plan.blocked.has(r.id)) readyEntries.set(r.id, loaded.get(r.id));
  }
  // items：清单条目（含 config 路径等），运行期组装 context 时要用
  const items = new Map(modules.map((m) => [m.id, m]));
  return { modules: results, readyEntries, plan, items };
}

/** 静态不可用的对外 reason 码（去掉内部前缀，只保留稳定标签）。 */
function staticReasonCode(reason) {
  const text = String(reason ?? '');
  if (text.startsWith('dependency-blocked:')) return 'dependency-blocked';
  return text || 'unavailable';
}

/** 静态不可用的诊断文本：只给固定标签，不回显配置取值。 */
function staticUnavailableMessage(d) {
  const code = staticReasonCode(d.reason);
  switch (code) {
    case 'entry-missing': return '模块入口不存在';
    case 'import-failed': return '模块加载失败';
    case 'manifest-missing': return '模块未导出 manifest';
    case 'id-mismatch': return 'manifest.id 与接入清单 id 不一致';
    case 'create-missing': return '模块未导出 create()';
    case 'dependency-blocked': return String(d.reason ?? '依赖不可用');
    default: return '模块不可用';
  }
}

export function planDependencyOrder(manifests) {
  const ids = [...manifests.keys()];
  const cycles = [];
  const blocked = new Map();
  const state = new Map(); // id -> 'visiting' | 'done'
  const order = [];
  const stack = [];
  // 已经判定"不可用"的模块集合。**必须单独记**：旧实现 visit 遇到
  // state==='done' 一律 return true，于是"先被访问过但因为缺依赖而失败"的模块
  // 在第二次被查询时会被当成成功返回 —— 多级依赖链上，失败传播就取决于清单顺序。
  // 这是 Codex 用 a→absent / b→a / c→b 复现的顺序敏感缺陷。
  const failed = new Set();

  function visit(id) {
    if (state.get(id) === 'done') return !failed.has(id);
    if (state.get(id) === 'visiting') {
      const at = stack.indexOf(id);
      cycles.push(at >= 0 ? stack.slice(at).concat(id) : [id, id]);
      return false;
    }
    state.set(id, 'visiting');
    stack.push(id);
    const m = manifests.get(id);
    const requires = Array.isArray(m?.requires) ? m.requires : [];
    let ok = true;
    for (const dep of requires) {
      if (!manifests.has(dep)) {
        // 硬依赖不在清单里：该模块不可用，但**不**算环，也不拖垮别人。
        // 依赖名本身是**配置取值**（清单里 requires 写什么就是什么），
        // 原样拼进 reason 会随诊断/日志外泄。这里只给固定标签。
        blocked.set(id, 'missing-required-module');
        ok = false;
        continue;
      }
      if (!visit(dep)) {
        // 依赖本身是环成员或被阻塞：本模块随硬依赖链失败。
        if (!blocked.has(id)) blocked.set(id, 'required-module-unavailable');
        ok = false;
      }
    }
    stack.pop();
    state.set(id, 'done');
    if (!ok) { failed.add(id); return false; }
    order.push(id);
    return true;
  }

  for (const id of ids) visit(id);

  // 环成员本身也标 blocked，并把失败沿硬依赖链**传播到闭包**。
  // 只标环成员是不够的：依赖环成员的模块也必须 unavailable，
  // 否则"a↔b 环 + c requires a"里的 c 会因为访问顺序不同而有时被判 ready。
  for (const cycle of cycles) {
    for (const id of cycle) {
      if (!blocked.has(id)) blocked.set(id, 'dependency-cycle');
      failed.add(id);
    }
  }

  // 传播到不动点：谁依赖了已失败模块，谁就失败（与清单顺序无关）。
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of ids) {
      if (blocked.has(id)) continue;
      const m = manifests.get(id);
      const requires = Array.isArray(m?.requires) ? m.requires : [];
      const hit = requires.find((dep) => blocked.has(dep));
      if (hit !== undefined) {
        blocked.set(id, 'required-module-unavailable');
        failed.add(id);
        changed = true;
      }
    }
  }

  // order 里剔除最终被判定失败的（visit 阶段可能已 push 成功项，
  // 但后续环/传播把它变成失败 —— 不能留在启动顺序里）。
  const finalOrder = order.filter((id) => !blocked.has(id));
  return { order: finalOrder, cycles, blocked };
}

/**
 * 装配全部已选模块。
 *
 * 行为：
 *   · 清单为空 / 文件缺失 → 空注册表，基础正常跑（A01）。
 *   · 某模块入口不存在 → unavailable，不拖垮基础（A13）。
 *   · enabled:false → **登记为 disabled**（可诊断、保留配置与状态语义），不注册业务能力。
 *   · 依赖成环 / 硬依赖未就绪 → 该模块及其硬依赖方 unavailable，其余继续。
 *   · create/start 抛错 → unavailable + 原因，暂存内容不发布。
 *
 * @param {object} options
 * @param {string} [options.selectableRoot]
 * @param {object} [options.services]  基础服务（会按白名单裁剪后注入）
 * @param {object} [options.logger]
 * @param {Function} [options.importModule] 测试注入；默认用 pathToFileURL 原生导入
 * @returns {Promise<{ registry: object, results: Array<object>, plan: object }>}
 */
export async function assembleModules(options = {}) {
  const logger = options.logger ?? {};
  const registry = createModuleRegistry({ logger });
  // ── 宿主路径上下文（R4-1，rev2 修正）──────────────────────────────────
  // 规则：显式 options > 既有 QQ_BRIDGE_* > 默认布局。
  //
  // rev2 修的三处（Codex 反例）：
  //   ① modulesFile 算出来却没用于装配 → 现在**完整算一次**再传给共享静态描述
  //   ② `basicRoot: options.basicRoot ?? BASIC_ROOT` 提前吞掉了"省略即等于本次 projectRoot"
  //      → 省略时不再塞回全局常量
  //   ③ configFile / stateDir 没透传 → 现在从 options 完整传入
  //
  // 只有**完全没有任何新参数**的旧调用，才保持当前默认根（PROJECT_ROOT/BASIC_ROOT）。
  const hasNewRootInput = options.projectRoot !== undefined
    || options.basicRoot !== undefined
    || options.selectableRoot !== undefined
    || options.file !== undefined;
  const hostPaths = resolveHostPaths({
    // 只有 **undefined** 才用默认值；其他原始值（含 null）直接交验证器判定。
    // `?? PROJECT_ROOT` 会把显式 null 悄悄换成工作副本根 —— Codex 用临时树复现过。
    projectRoot: options.projectRoot === undefined ? PROJECT_ROOT : options.projectRoot,
    // 关键：显式给了 projectRoot 但没给 basicRoot 时，**不要**塞 BASIC_ROOT，
    // 让纯函数按"省略 = 本次 projectRoot"推导。
    ...(options.basicRoot !== undefined
      ? { basicRoot: options.basicRoot }
      : (hasNewRootInput ? {} : { basicRoot: BASIC_ROOT })),
    // 低优先级 env **只在显式 options 未胜出时才读取/校验**。
    // 存在性用 `!== undefined`，不用 truthiness —— 空串 env 是"明确设置但非法"，
    // 必须原样交给验证器拒绝，不能被 `? :` 静默降级成默认路径。
    ...(options.selectableRoot !== undefined
      ? { selectableRoot: options.selectableRoot }
      : (process.env.QQ_BRIDGE_SELECTABLE_ROOT !== undefined
        ? { selectableRoot: process.env.QQ_BRIDGE_SELECTABLE_ROOT }
        : {})),
    ...(options.file !== undefined
      ? { modulesFile: options.file }
      : (process.env.QQ_BRIDGE_MODULES_CONFIG !== undefined
        ? { modulesFile: process.env.QQ_BRIDGE_MODULES_CONFIG }
        : {})),
    ...(options.configFile !== undefined ? { configFile: options.configFile } : {}),
    ...(options.stateDir !== undefined ? { stateDir: options.stateDir } : {})
  });
  const selectableRoot = hostPaths.selectableRoot;
  // Windows 原生 ESM：`import('C:\\...')` 会报 ERR_UNSUPPORTED_ESM_URL_SCHEME，
  // 必须转成 file:// URL。测试可以注入自己的加载器，但默认路径必须是这条真路径。
  const importModule = typeof options.importModule === 'function'
    ? options.importModule
    : (specifier) => import(pathToFileURL(specifier).href);

  const results = [];

  // ── ①②③ 全部来自**共享静态描述**（与构建期同一份实现）──────────────────
  // 以前这里是一份独立的"加载入口 + 读 manifest + 依赖图"循环，
  // 构建器另有一份近似规则 —— 那正是 entry 锚点、entry-missing、id-mismatch、
  // dependency-blocked 四处分叉的根源（Codex 逐项复现过）。
  // 现在：入口定位/加载/身份/结构契约/依赖计划**只有 describeModulesStatic 一处**，
  // 运行期在它之后继续做基础能力、实际依赖 ready 与生命周期（create/start）。
  // **传已确定的 modulesFile**，不传 options.file：
  // 旧写法省略 file 时，loadModulesConfig 会回落到模块常量 BASIC_ROOT/config/modules.jsonc，
  // 完全忽略本次 basicRoot —— Codex 用临时目标布局复现过它会去读工作副本。
  const described = await describeModulesStatic({
    selectableRoot,
    importModule,
    file: hostPaths.modulesFile
  });
  const loaded = new Map();

  for (const d of described.modules) {
    if (d.staticState === 'disabled') {
      const entry = registry.register({
        id: d.id, displayName: d.id, requires: [], optional: [], disabled: true
      });
      entry.state = MODULE_STATE.DISABLED;
      entry.reason = 'disabled-in-config';
      results.push({ id: d.id, ok: true, state: MODULE_STATE.DISABLED, reason: 'disabled-in-config' });
      continue;
    }
    if (d.staticState === 'unavailable') {
      const message = staticUnavailableMessage(d);
      const reasonCode = staticReasonCode(d.reason);
      registry.markUnavailable(d.id, message);
      // ── 失败模块的**路径归属**必须保留（P1，2026-11-30）──────────────────
      // 只有"物理入口缺失 / 模块加载失败 / 没有 manifest"这类情况，
      // 模块代码根本没读到，它声明的路径无从登记 → 落到普通 404，这是对的。
      //
      // 但「manifest 合法、id 一致、声明已读，只是依赖没就绪 / 缺 create」
      // 属于**已加载但未就绪**：这些路径仍属于它，必须按契约回落
      // **503 module-unavailable**，不能混同「未接入」的 404。
      // 旧实现统一只 markUnavailable，把后一类的归属丢了，于是 503 退化成 404。
      const claimable = reasonCode === 'dependency-blocked';
      if (claimable && Array.isArray(d.claimedPaths) && d.claimedPaths.length > 0) {
        // 顺序必须是 register → markUnavailable → claimPaths。
        // register() 会建一条**新记录**（默认 state），所以先 mark 再 register
        // 会把 unavailable 覆盖掉 —— 实测 registry 里变成 disabled/not-activated，
        // unavailableClaimOf 于是返回 null，503 又退化成 404。
        if (d.manifest) registry.register(d.manifest);
        registry.markUnavailable(d.id, message);
        registry.claimPaths(d.id, d.claimedPaths);
      }
      results.push({ id: d.id, ok: false, state: MODULE_STATE.UNAVAILABLE, reason: reasonCode });
      continue;
    }
    // 静态 ready 的才进入生命周期阶段
    loaded.set(d.id, {
      item: described.items?.get?.(d.id) ?? { id: d.id, config: null },
      mod: d.mod,
      manifest: d.manifest,
      entryPath: d.entryPath,
      claimedPaths: d.claimedPaths ?? []
    });
  }

  // ③ 依赖图：与静态描述**同一份** plan（环 + 硬依赖缺失，且已做到顺序无关）。
  const plan = described.plan;

  for (const [id, reason] of plan.blocked) {
    if (!loaded.has(id)) continue;
    registry.register(loaded.get(id).manifest);
    registry.markUnavailable(id, reason);
    registry.claimPaths(id, loaded.get(id).claimedPaths);
    results.push({ id, ok: false, state: MODULE_STATE.UNAVAILABLE, reason: 'dependency-blocked', detail: reason });
  }

  // ④ 按拓扑序激活（plan.order 已保证依赖在前）。
  let retrySuperMemory = null;
  for (const id of plan.order) {
    if (plan.blocked.has(id)) continue;
    const { item, mod, manifest, entryPath } = loaded.get(id);
    // 硬依赖必须真的 ready 才能启动下游（不再"清单里有就算通过"）。
    const requires = Array.isArray(manifest.requires) ? manifest.requires : [];
    const notReady = requires.filter((dep) => !registry.isReady(dep));
    if (notReady.length > 0) {
      registry.register(manifest);
      registry.markUnavailable(id, `必需依赖未就绪：${notReady.join(', ')}`);
      registry.claimPaths(id, loaded.get(id).claimedPaths);
      results.push({ id, ok: false, state: MODULE_STATE.UNAVAILABLE, reason: 'dependency-not-ready', missing: notReady });
      continue;
    }
    const create = mod?.create ?? mod?.default?.create;
    if (typeof create !== 'function') {
      registry.markUnavailable(id, '模块未导出 create()');
      results.push({ id, ok: false, state: MODULE_STATE.UNAVAILABLE, reason: 'create-missing' });
      continue;
    }

    // 逐模块窄服务：实际注入 = 能力目录 ∩ 本模块声明 ∩ 宿主确有实现。
    // 必需基础能力缺失时在**启动前**判定 unavailable，不发布 ready 再到第一条请求才暴露。
    const { injected, missing } = pickServices(options.services, manifest);
    if (missing.length > 0) {
      registry.register(manifest);
      registry.markUnavailable(id, `缺少必需基础能力：${missing.join(', ')}`);
      registry.claimPaths(id, loaded.get(id).claimedPaths);
      results.push({ id, ok: false, state: MODULE_STATE.UNAVAILABLE, reason: 'missing-base-capability', missing });
      continue;
    }

    registry.register(manifest);
    registry.claimPaths(id, loaded.get(id).claimedPaths);
    const activate = () => registry.activate(id, {
      create,
      context: {
        services: injected,
        moduleConfigPath: item.config !== null ? path.resolve(selectableRoot, item.config) : null,
        selectableRoot,
        // ctx 必须反映**本次实际生效**的宿主路径，不能固定用模块常量
        projectRoot: hostPaths.projectRoot,
        basicRoot: hostPaths.basicRoot,
        configFile: hostPaths.configFile,
        stateDir: hostPaths.stateDir,
        entryPath
      }
    });
    const outcome = await activate();
    // 仅保留已通过清单、依赖和能力检查的启动计划。重试仍经注册表创建新实例和暂存区。
    if (id === 'super-memory' && !outcome.ok && outcome.reason === 'SUPERMEMORY_DESKTOP_UNAVAILABLE') {
      retrySuperMemory = activate;
    }
    results.push({ id, ...outcome });
  }

  // ⑤ 清单里没选的模块标 not-integrated，便于区分「没接入」与「接入失败」。
  // 清单条目改从共享描述里取（重构后 modules 变量不在作用域内）
  const selectedIds = new Set(described.items.keys());
  for (const id of options.knownModuleIds ?? []) {
    if (!selectedIds.has(id)) registry.markNotIntegrated(id);
  }

  return { registry, results, plan, retrySuperMemory };
}

/**
 * 收集**已接入模块**提供的工具注册函数（供 MCP 进程发布工具用）。
 *
 * 为什么放在这里而不是 MCP 里：MCP 是独立进程，但它不该认识"diary"这个具体模块。
 * 工具提供方（模块内哪个导出是注册函数）的解析与导入规则属于**装配层**，
 * 基础 MCP 只拿到一份「注册函数列表」，然后用自己的 registerTool 逐条发布。
 *
 * 约定（最小契约）：模块在 index.mjs 里导出 `registerTools`（同步函数，签名
 * `({ registerTool, agentApi }) => string[]`）。没有该导出 = 该模块不提供工具。
 *
 * @param {object} [options] 同 assembleModules（selectableRoot / file）
 * @returns {Promise<{ tools: Array<{moduleId:string, register:(deps:object)=>string[]}>, diagnostics: Array<object> }>}
 */
/**
 * 收集已接入模块的工具注册函数。
 *
 * ⚠ **必须显式传 `selectableRoot`**（Codex N5）：零参数调用会静默回落到模块常量，
 * 目标布局下会看到错误的模块根 —— 而且 tools=0、diags=[] 的样子和"确实没接入"
 * 完全一样，排查不出来。所以零参数直接抛错，不静默。
 *
 * @param {object} options
 * @param {string} options.selectableRoot 必填，绝对路径
 * @param {string} [options.file] 接入清单
 */
export async function loadToolRegistrars(options = {}) {
  if (options.selectableRoot === undefined) {
    throw new Error(
      'loadToolRegistrars: 必须显式传 selectableRoot（零参数调用会静默回落模块常量，'
      + '目标布局下会看到错误的模块根；tools=0/diags=[] 与"确实没接入"无法区分）'
    );
  }
  const selectableRoot = options.selectableRoot;
  // Existing modules belong to the snowluma server unless explicitly targeted.
  const serverName = options.serverName ?? 'snowluma';
  const importModule = typeof options.importModule === 'function'
    ? options.importModule
    : (specifier) => import(pathToFileURL(specifier).href);

  const tools = [];
  const diagnostics = [];

  // ── 消费**同一份**静态装配描述（P1，2026-11-30）────────────────────────
  // 之前这里又写了一遍入口定位 + manifest 身份 + 依赖计划。
  // 结果就是 Codex 复现的那个分叉：入口只导出 manifest + registerTools、没有 create，
  // 桥接判 create-missing/unavailable，而 MCP 照样发布 synthetic_tool（死工具）。
  // 现在只认 describeModulesStatic 的结论：静态不可用就不发布工具。
  let described;
  try {
    described = await describeModulesStatic({
      selectableRoot,
      importModule,
      ...(options.file !== undefined ? { file: options.file } : {})
    });
  } catch (error) {
    // 清单非法不是「没接入」的事实：给固定 kind + 字段位置，不回显内容。
    diagnostics.push({ kind: 'manifest-invalid', reason: redactManifestReason(error) });
    return { tools, diagnostics };
  }

  // 静态不可用的模块：记录诊断，**不发布工具**（含 create-missing 这类结构缺陷）。
  for (const d of described.modules) {
    if (d.staticState === 'ready') continue;
    if (d.staticState === 'disabled') continue;
    const code = staticReasonCode(d.reason);
    // 诊断 kind 沿用既有对外约定（manifest-id-mismatch 等），不新造名字。
    const KIND_OF = {
      'id-mismatch': 'manifest-id-mismatch',
      'manifest-missing': 'manifest-missing',
      'import-failed': 'import-failed',
      'entry-missing': 'entry-missing',
      'create-missing': 'create-missing',
      'dependency-blocked': 'dependency-blocked'
    };
    const diag = { kind: KIND_OF[code] ?? code, moduleId: safeModuleLabel(d.id, d.index) };
    // 阻断原因本身是固定标签（missing-required-module / dependency-cycle 等），
    // 不含配置取值，可以带上；其余细节不外泄。
    if (code === 'dependency-blocked') diag.reason = String(d.reason).replace(/^dependency-blocked:/, '');
    diagnostics.push(diag);
  }

  // 只发布静态 ready 的模块（依赖计划已经算过：被阻断的不在 readyEntries 里）。
  for (const [id, entry] of described.readyEntries) {
    const mod = entry.mod;
    // A cooperative host only contributes non-overlapping controls. The
    // dedicated client and its inbox protocol remain isolated from Basic.
    if (id === 'super-memory' && serverName === 'snowluma' && options.basicSuperMemory === true
        && (!options.registry || options.registry.isReady(id)) && typeof mod?.registerBasicTools === 'function') {
      tools.push({ moduleId: id, register: mod.registerBasicTools });
      continue;
    }
    if ((entry.manifest.mcpServer ?? 'snowluma') !== serverName) continue;
    // A static import cannot prove that a live, authenticated RPC consumer
    // exists. A resident has its own supervised driver and cannot use this wire.
    if (id === 'super-memory') {
      if (serverName !== id) continue;
      const bound = options.registry?.isReady(id) && options.registry.get(id)?.supportsRpc?.() === true;
      if (!bound && (options.registry || await options.superMemoryReady?.() !== true)) continue;
    }
    const register = mod?.registerTools ?? mod?.default?.registerTools;
    if (typeof register !== 'function') continue;   // 该模块不提供工具，属正常
    tools.push({ moduleId: id, register });
  }
  return { tools, diagnostics };
}

/**
 * 允许出现在诊断里的模块 id。
 *
 * 为什么需要白名单：moduleId 本身**就是配置取值**。清单里写
 * `{id:"SYNTHETIC-PRIVATE-MARKER"}` 时，把它原样写进 stderr 就是回显配置内容。
 * 只有"确实存在、名字公开、已在接入清单契约里登记"的模块 id 才允许出现；
 * 未知/任意的用固定占位（modules[N]）代替。
 */
export const KNOWN_MODULE_IDS = Object.freeze([
  'diary', 'gif', 'new-patrol', 'old-patrol', 'qzone', 'tieba', 'xiaoheihe', 'web-search', 'super-memory'
]);

/** 诊断用的安全模块标识：已知 id 原样，未知的降级为固定占位。 */
export function safeModuleLabel(id, index) {
  if (typeof id === 'string' && KNOWN_MODULE_IDS.includes(id)) return id;
  return Number.isInteger(index) ? `modules[${index}]` : 'modules[?]';
}

/** 把任意错误压成**不含取值**的短诊断（kind/位置/错误码）。 */
function redactManifestReason(error) {
  if (typeof error?.kind === 'string' && error.kind !== '') {
    return error.field ? `${error.kind}@${error.field}` : error.kind;
  }
  if (typeof error?.code === 'string' && error.code !== '') return error.code;
  return error?.name ?? 'error';
}

export default assembleModules;
