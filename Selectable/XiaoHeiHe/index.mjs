/**
 * 小黑盒（XiaoHeiHe）模块入口 —— Selectable/XiaoHeiHe/index.mjs。
 *
 * 当前候选的根和 Basic 宿主已提供装配接线；基础能力检查见各自
 * src/app/assemble.mjs，宿主服务由各自 src/bridge.js 注入。
 *
 * ── 这个模块负责什么 ────────────────────────────────────────────────────
 *   /api/console/xiaoheihe-column/* 下 8 个控制台专栏端点的 HTTP 行为
 *   （逐分支搬运自 bridge.js 的同名前缀块，见 routes.mjs）。
 *
 * ── 这个模块**不**负责什么 ──────────────────────────────────────────────
 *   · 鉴权：控制台传输令牌 / CSRF / agent-token 隔离全在基础全局中间件，且早于
 *     模块路由分派。本模块只保留 x-column-request: 1 这个 CSRF 纵深头（不是鉴权）。
 *   · 专栏密码算法（scrypt / 失败锁定 / 会话 Map）：留在 src/core/console-column-auth.mjs。
 *     本模块**不复制**、也不自己 import —— 由宿主注入**同一实例**（理由见下）。
 *   · 专栏配置的校验与原子落盘：留在 src/core/xiaoheihe-console-settings.mjs，同样宿主注入。
 *   · Cookie 的名称与 Path：由基础注入（columnSession.sessionCookie / clearSessionCookie）。
 *     Path 必须是 /api/ —— 改成专栏路径会让 /api/identity-guard/* 收不到凭证。
 *   · 6 个恢复端点（identity-guard × 3、degrade × 3）：留在基础。
 *   · 巡逻 / 降级 / 审计写入 / 内存配置快照：都是 bridge 闭包，模块经 host 门面调用。
 *
 * ── 为什么 columnAuth / columnSettings 必须由宿主注入，而不是模块自己 import ──
 *   console-column-auth.mjs 持有**进程内 sessions Map**（模块级 const）。
 *   ESM 的实例同一性取决于**解析后的绝对 URL**：模块若用相对路径 import，一旦
 *   目录层级与 bridge 不同（例如 Selectable/XiaoHeiHe/ → src/core/ 的层数与
 *   src/ → core/ 不同），解析结果就是同一个文件，但**一旦将来任一侧改成软链或
 *   路径归一化方式变化**，就可能拿到第二份 Map ⇒ logout / 过期判定全部静默失效。
 *   由宿主把「它已经 import 的那份命名空间」直接传进来，是唯一不依赖路径约定的做法。
 *
 * ── 接法 ────────────────────────────────────────────────────────────────
 *   在实际使用的 modules.jsonc 的 modules 中声明
 *   { "id": "xiaoheihe", "enabled": true }；选择入口由宿主装配器解析。
 *   修改接入配置后重启桥接进程（装配只在启动时跑一次，不支持热插拔）。
 *   宿主须提供 manifest.requiresBase 中的能力；详见 readme.md。
 *
 * ── 路径契约 ────────────────────────────────────────────────────────────
 *   ctx.stateDir 必须由宿主显式提供（绝对路径）；缺失 ⇒ start() 抛错 ⇒ 模块
 *   UNAVAILABLE，**基础继续运行**。本模块**不**提供 cwd / tmpdir 兜底。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createColumnRoutes,
  CONSOLE_PATHS as ROUTE_PATHS,
  COLUMN_PREFIX,
  AUDIT_FIELD_WHITELIST,
  AUDIT_LIMIT_DEFAULT,
  AUDIT_LIMIT_MAX,
  AUDIT_TIMEZONE,
  ROUTE_TABLE,
  isConsolePath,
} from './routes.mjs';

/**
 * 8 条 exact 路径。装配层与基础侧都从这里读，不在别处再写一遍。
 *
 * ⚠ 绝不能改成 prefix：findModuleRoute() 见到 paths 数组就只走 exact 分支，
 *   paths: [] + prefix 会永久不匹配（详见 routes.mjs 文件头）。
 */
export const CONSOLE_PATHS = ROUTE_PATHS;

/**
 * 本模块自带的控制台前端目录（section.html + panel.js）。
 * 未接入本模块时，这两个 URL 不存在 —— 基础拿不到专栏描述，页面里没有任何本模块元素。
 */
const CONSOLE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'console');

/**
 * 控制台专栏描述（与 console/panel.js 里的 CONSOLE_COLUMN 必须逐字一致）。
 *
 * 为什么两处都要有：
 *   · 这里这份给**装配期**用（staging.console 登记，未加载 panel.js 就要能出专栏描述）；
 *   · panel.js 那份给**运行期**用（getView 返回页头三元组，并供诊断）。
 */
export const CONSOLE_COLUMN = Object.freeze({
  id: 'xiaoheihe',
  /**
   * 本模块的面板脚本**必须**调用 registerPage()。
   *
   * 为什么本模块要声明：它靠 enter/leave 管理三张轮询表
   * （status 5s / degrade 5s / tick 1s），没有 hooks 就没人启动、也没人停止。
   * 若脚本没注册成功，基础会把它判为挂载失败（移除 section、不写页头、深链回退），
   * 而不是切进一张永远不刷新的空壳面板。
   *
   * 其它模块（Tieba / Diary）不声明此字段 => 默认 false => 行为不变。
   */
  requiresPageRegistration: true,
  title: '小黑盒',
  note: '密码',
  icon: '◆',
  subtitle: '独立密码，才动得了。',
  description: '通过专栏密码进入小黑盒管理功能；密码独立于控制台令牌，每 15 分钟无操作或 2 小时后需要重新验证。',
  sectionId: 'section-xiaoheihe'
});

export {
  COLUMN_PREFIX,
  AUDIT_FIELD_WHITELIST,
  AUDIT_LIMIT_DEFAULT,
  AUDIT_LIMIT_MAX,
  AUDIT_TIMEZONE,
  ROUTE_TABLE,
  isConsolePath,
};

/**
 * 模块清单。
 *
 * requires 是**模块**依赖（进依赖图）—— 本模块不依赖任何其它模块 ⇒ []。
 * requiresBase 是**基础能力**名（不进依赖图），必须与 assemble.mjs 的
 * SERVICE_AVAILABILITY / serviceNamesOf 逐项对齐，否则 pickServices 判
 * missing-base-capability ⇒ 模块在 start() 之前就 UNAVAILABLE。
 */
export const manifest = Object.freeze({
  id: 'xiaoheihe',
  displayName: '小黑盒',
  requires: [],
  optional: [],
  /**
   * http           宿主确实实现了模块路由分派（assemble.mjs 的 http 探针）
   * state-dir      只要 stateDir 绝对路径（**不复用 data-paths** —— 那个探针同时
   *                要求 diaryRoot，而小黑盒不需要日记根）
   * column-session 专栏会话读侧 6 件（sessionFromRequest / sessionTokenFromRequest /
   *                sessionCookie / clearSessionCookie / operatorCode / audit）
   * xiaoheihe-host 闭包侧宿主能力（密码核心 + 配置 + 巡逻/降级/审计 + 门槛）
   */
  requiresBase: ['http', 'state-dir', 'column-session', 'xiaoheihe-host'],
});

/**
 * ★ xiaoheihe-host 门面的**完整形状**（含签名与来源）。
 *
 * 为什么这些拿不到：
 *   · columnAuth / columnSettings 是基础层模块，必须用**同一实例**（见文件头）；
 *   · ensureSettings / replaceSettingsSnapshot 操作 bridge 的闭包变量 consoleColumnSettings；
 *   · patrol.* 读 backgroundPatrolHook / backgroundPatrolDegradeView / backgroundPatrolStatusView；
 *   · recordAudit 是 recordBackgroundPatrolAudit；
 *   · agentPaused / consoleToken 是服务端现算的门槛。
 */
export const REQUIRED_HOST_SERVICES = Object.freeze([
  { name: 'columnAuth', signature: 'object',
    keys: ['getAuthStatus', 'setPassword', 'verifyPassword', 'forgotResetPassword', 'revokeSession'],
    origin: "src/core/console-column-auth.mjs 的命名空间（宿主 import 的那一份）" },
  { name: 'columnSettings', signature: 'object',
    keys: ['normalizeSettings', 'saveSettings', 'XHH_CONSOLE_QUOTA_MAX', 'XHH_CONSOLE_SETTINGS_RELATIVE_PATH'],
    origin: 'src/core/xiaoheihe-console-settings.mjs 的命名空间' },
  { name: 'agentPaused', signature: '() => { socialV2, backgroundPatrol }',
    origin: 'bridge.js 的 columnAgentPaused（服务端现算，绝不读请求体）' },
  { name: 'consoleToken', signature: '() => string',
    origin: 'bridge.js 模块级 consoleToken（空串合法）' },
  { name: 'ensureSettings', signature: '() => settings',
    origin: 'bridge.js 的 ensureConsoleColumnSettings（懒加载 + fail-safe）' },
  { name: 'replaceSettingsSnapshot', signature: '(settings) => void',
    origin: 'bridge.js 的 consoleColumnSettings = settings（**只能宿主做**）' },
  { name: 'recordAudit', signature: '(reason, action, result, extra?, platform?) => void',
    origin: 'bridge.js 的 recordBackgroundPatrolAudit' },
  { name: 'getAuditDir', signature: '() => string',
    origin: 'bridge.js 的启动审计目录' },
  { name: 'patrol', signature: 'object',
    keys: ['statusView', 'degradeView', 'controllerStatus', 'applyConsoleSettings', 'resetDailyCounts', 'recoverColumnScope'],
    origin: 'bridge.js 的 backgroundPatrolStatusView / DegradeView / backgroundPatrolHook' },
]);

const COLUMN_SESSION_KEYS = Object.freeze([
  'sessionFromRequest', 'sessionTokenFromRequest', 'sessionCookie',
  'clearSessionCookie', 'operatorCode', 'audit',
]);

/**
 * ready 前校验（唯一防线）。
 * 缺任一服务 / 签名不符 ⇒ **抛错** ⇒ registry.activate 捕获 ⇒ 模块 UNAVAILABLE，
 * 基础宿主继续可用。**没有任何默认值兜底** —— 兜底会让模块假 ready。
 */
function assertHost(host) {
  if (host === null || typeof host !== 'object') {
    throw new Error('xiaoheihe: 缺少宿主注入 xiaoheiheHost（闭包侧能力；形状见 REQUIRED_HOST_SERVICES）');
  }
  const problems = [];
  for (const spec of REQUIRED_HOST_SERVICES) {
    if (spec.keys !== undefined) {
      const obj = host[spec.name];
      if (obj === null || typeof obj !== 'object') { problems.push(spec.name + '（缺失）'); continue; }
      for (const k of spec.keys) {
        const present = spec.name === 'patrol' ? typeof obj[k] === 'function' : (obj[k] !== undefined);
        if (!present) problems.push(spec.name + '.' + k + '（缺失）');
      }
      continue;
    }
    if (typeof host[spec.name] !== 'function') {
      problems.push(spec.name + '（期望 function，实际 ' + typeof host[spec.name] + '）');
    }
  }
  if (problems.length > 0) {
    throw new Error('xiaoheihe: 宿主注入不完整（' + problems.length + ' 项）：' + problems.join('; '));
  }
}

function assertColumnSession(cs) {
  if (cs === null || typeof cs !== 'object') {
    throw new Error('xiaoheihe: 缺少宿主注入 columnSession（会话读侧 6 件）');
  }
  const missing = COLUMN_SESSION_KEYS.filter((n) => typeof cs[n] !== 'function');
  if (missing.length > 0) {
    throw new Error('xiaoheihe: columnSession 缺少 ' + missing.length + ' 项：' + missing.join(', '));
  }
}

/**
 * 装配入口（registry.activate 调用）。**同步返回 api**，不在此取任何服务。
 *
 * @param {object} context
 * @param {object} context.services      基础服务（按 manifest.requiresBase 裁剪后注入）
 * @param {object} context.staging       暂存区（routes / tools / prompts / console）
 * @param {string} [context.stateDir]    本次实际生效的基础状态根
 * @param {string} context.moduleId
 * @returns {{ start: Function, stop: Function, getRoutes: Function }}
 */
export function create(context = {}) {
  let routes = null;
  let started = false;

  return {
    /** 启动：校验 → 构造路由 → 写入暂存区。失败必须抛（注册表会丢弃暂存）。 */
    async start() {
      if (started) return;

      const services = context.services;
      if (services === null || typeof services !== 'object') {
        throw new Error('xiaoheihe: context.services 缺失（装配层未注入）');
      }

      // ① 会话读侧（能力 'column-session'）
      const columnSession = services.columnSession;
      assertColumnSession(columnSession);

      // ② 闭包侧宿主能力（能力 'xiaoheihe-host'）
      const host = services.xiaoheiheHost;
      assertHost(host);

      // ③ 数据路径：必须绝对路径，缺失即抛（不回落 cwd）。
      const stateDir = context.stateDir;
      if (typeof stateDir !== 'string' || !path.isAbsolute(stateDir)) {
        throw new Error('xiaoheihe: 宿主未提供绝对路径 stateDir（审计/配置/密码文件的落点由宿主决定）');
      }

      // ④ 构造 8 条路由
      const log = typeof services.logger === 'function' ? services.logger : () => {};
      routes = createColumnRoutes({
        columnSession,
        columnAuth: host.columnAuth,
        columnSettings: host.columnSettings,
        host,
        stateDir,
        fs,
        log,
      });

      // ⑤ 注册到暂存区：kind:'console' + 8 条 exact paths。
      context.staging.routes({
        kind: 'console',
        paths: [...CONSOLE_PATHS],
        handle: (req, res, url, handles) => routes.handle(req, res, url, handles),
      });

      // ⑤b 控制台专栏前端（D05：未接入模块不得留下专栏、入口或后台请求）
      // assets 是本模块自带的两个前端文件：区块标记（section.html）与面板脚本（panel.js）。
      // 基础控制台只服务**登记过的**路径，未接入时这两个 URL 也是 404 —— 页面里没有任何
      // 小黑盒元素、事件或网络请求。
      if (context.staging && typeof context.staging.console === 'function') {
        context.staging.console({
          column: CONSOLE_COLUMN,
          sectionId: CONSOLE_COLUMN.sectionId,
          assets: [
            { path: 'section.html', file: path.join(CONSOLE_DIR, 'section.html'), type: 'text/html; charset=utf-8' },
            { path: 'panel.js', file: path.join(CONSOLE_DIR, 'panel.js'), type: 'text/javascript; charset=utf-8' }
          ],
          /** 面板需要的数据端点：全部是专栏自有端点，不触发任何贴吧抓取。 */
          endpoints: [...CONSOLE_PATHS]
        });
      }

      if (typeof context.staging?.prompts === 'function') {
        context.staging.prompts({
          heading: '【小黑盒：平台工具与安全规则】', presets: ['qq-chat-v2'],
          fragmentPath: fileURLToPath(new URL('./prompt/qq-chat-v2.yml', import.meta.url))
        });
      }

      started = true;
      log('[xiaoheihe] 已启动：' + CONSOLE_PATHS.length + ' 个专栏端点，stateDir=' + stateDir);
    },

    /** 停止：只清理本模块引用。对未完整启动的实例也必须安全（幂等、不抛）。 */
    async stop() {
      started = false;
      routes = null;
    },

    /** 诊断用：取路由对象（正常业务走 staging 分派）。 */
    getRoutes() { return routes; },
  };
}

export default { manifest, create, CONSOLE_PATHS, REQUIRED_HOST_SERVICES };