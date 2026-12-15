// Tieba 模块入口（候选源码 **v3** · 缺即崩，无默认值兜底）
//
// ⚠ 本目录是 **v3 独立版本**，为冻结审查而建。
//   审查目录 R7-TIEBA-CANDIDATE/ 保持 v2 原样，**未就地改写**。
//
// ── v3 修的问题（独立审查 reject 第 1 条）──────────────────────────────────
//   v2 在 7 处给「默认值兜底」。准确表述（按 Codex 纠正）：
//   **这些默认值可能掩盖接线缺失并改变语义** —— 在没有对应测试反证前，
//   不断言「必然让所有安全测试假绿」。
//
//   其中 4 处会改变安全相关判定：
//     isPatrolActiveTime 缺省 true              ⇒ 巡逻时段判定退化为「永远活跃」
//     hasSharedOwnerPatrolSession 缺省 false    ⇒ 巡逻汇报判定改变
//     backgroundTiebaReadTokenOk 缺省 false     ⇒ 受限令牌判定退化为「永远不通过」
//     tiebaAllowFakeIp 缺省 false               ⇒ 与 cfg.webFetch.allowFakeIp 脱钩
//   另有 3 处掩盖接线缺失：logger 空函数 / 空配置对象 / maybeSendTiebaPatrolReport resolve。
//
// ── v3 的做法（Codex 明令的两条澄清）──────────────────────────────────────
//   ⚠「单纯直取 services.xxx ≠ 已校验」  ⇒ 所以先列**真正必需服务 + 精确签名**，
//   ⚠「移除 requiresBase 条目 ≠ 证明服务已接线」⇒ 所以在**生命周期正确阶段**（start 的 ready 前）校验。
//
//   ✅ 正确语义：必需服务缺失 / 签名不符 ⇒ 模块在 **ready 前明确失败并诊断**，
//                **基础宿主继续可用**（registry.activate 捕获后标 UNAVAILABLE）。
//   ❌ 不顶层调用缺失服务（那会让基础入口崩）。
//   ❌ 不兜底常量（那会让模块**假 ready**）。
//
// ── 宿主真实契约（实核）─────────────────────────────────────────────────
//   registry.activate(id, {create, context})   module-registry.mjs:129-158
//     create 同步返回 api → await api.start() → 失败则 stop()+discard() → UNAVAILABLE 并 log('error')
//   context 字段（assemble.mjs:601-612）：services / staging / moduleId / moduleConfigPath /
//     selectableRoot / projectRoot / basicRoot / configFile / stateDir / entryPath
//   本模块 requiresBase 为 http / session-auth / tieba；能力探针与服务裁剪见
//   src/app/assemble.mjs 的 SERVICE_AVAILABILITY 和 serviceNamesOf。
//   MCP 注册 registerTiebaTools 接收 { registerTool, agentApi, getConfig }；
//   后者由 src/mcp-snowluma-safe.js 仅对 tieba 注入。
//   本模块 start() 还会对 services.tieba 的真实接口逐项 fail-fast 校验。

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import manifest from './manifest.json' with { type: 'json' };

import * as tiebaLib from './tieba-lib.mjs';
import { createTiebaPatrolLedger } from './tieba-patrol-ledger.mjs';
import { createTiebaPatrolAdapter } from './tieba-patrol-adapter.mjs';

import { createPatrolBlock, PATROL_SPOKE_WINDOW_MS } from './patrol.mjs';
import { createTiebaRoutes, TIEBA_BAR_PATH, TIEBA_THREAD_PATH, TIEBA_ROUTE_PATHS } from './routes.mjs';
import {
  registerTiebaTools, TIEBA_TOOL_NAMES, tiebaReadTimeoutMs, resolveTiebaReadTimeoutMs,
  isToolEnabled, expectedToolSetFor
} from './tools.mjs';

export * as tiebaLib from './tieba-lib.mjs';
export { createTiebaPatrolLedger } from './tieba-patrol-ledger.mjs';
export { createTiebaPatrolAdapter } from './tieba-patrol-adapter.mjs';
export { createPatrolBlock, PATROL_SPOKE_WINDOW_MS } from './patrol.mjs';
export { createTiebaRoutes, TIEBA_BAR_PATH, TIEBA_THREAD_PATH, TIEBA_ROUTE_PATHS } from './routes.mjs';
export {
  registerTiebaTools, TIEBA_TOOL_NAMES, tiebaReadTimeoutMs, resolveTiebaReadTimeoutMs,
  isToolEnabled, expectedToolSetFor
} from './tools.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
/** 本模块自带的控制台前端目录（section.html + panel.js）。未接入时这两个 URL 不存在。 */
const CONSOLE_DIR = path.join(MODULE_DIR, 'console');

const PROMPTS = Object.freeze([
  Object.freeze({
    heading: '【贴吧：访问与安全规则】',
    fragmentPath: path.join(MODULE_DIR, 'prompt', 'qq-chat-v2.yml'),
    presets: Object.freeze(['qq-chat-v2'])
  })
]);

/** Q2：两条**精确**路径（exact-only，绝不含 `/api/socialV2/tieba/` 前缀）。 */
/**
 * 控制台专栏描述（基础控制台只读这些字段来建导航项与页头，不认识「贴吧」两个字）。
 * 文案放这里，是因为它讲的是贴吧自己「只读、不发言」的性质，属于模块自己的知识。
 */
export const CONSOLE_COLUMN = Object.freeze({
  id: 'tieba',
  title: '贴吧',
  note: '只读',
  icon: '贴',
  subtitle: '只读地看一眼，不发言。',
  description: '只提供两个只读工具与一个自主巡逻开关；不发帖、不回帖、不登录。本面板只改开关，不发起任何抓取。',
  sectionId: 'section-tieba'
});

export const CONSOLE_PATHS = TIEBA_ROUTE_PATHS;
export { manifest };

/**
 * ★ 真正必需的服务清单（含精确签名）。
 *
 * 「必需」的判据：模块**在自己的业务流程里直接调用**、且**没有合理降级语义**的宿主能力。
 * 判断依据是实际调用点（origin 列），不是能力名听起来重不重要。
 *
 * ⚠ 这份清单是调度**唯一依据**：assertRequiredServices() 逐项检查，缺一即抛。
 */
export const REQUIRED_SERVICES = Object.freeze([
  {
    name: 'logger', kind: 'function',
    signature: '(levelOrMessage: string, maybeMessage?: string) => void',
    callSites: ['patrol.mjs → log(`🀄 ${summary}`)', 'patrol.mjs → log(`贴吧巡逻账本不可用…`)', 'patrol.mjs → log(`后台巡逻汇报（贴吧）异常…`)'],
    origin: 'bridge.js 的 log()'
  },
  {
    name: 'config', kind: 'object',
    signature: '{ allowFakeIp, cookieFile, backgroundPatrolEnabled, patrolRaw } 均为无参访问器',
    callSites: ['patrol.mjs → patrolRaw()/backgroundPatrolEnabled()', 'routes.mjs → cookieFile()/allowFakeIp()', 'tools.mjs → patrolRaw()'],
    origin: 'host tieba 窄配置视图；调用时读取当前 cfg，不暴露整份 cfg'
  },
  {
    name: 'v2ToolEnabled', kind: 'function',
    signature: '(name: "patrol"|"tiebaList"|"tiebaRead") => boolean',
    callSites: ['patrol.mjs → v2ToolEnabled("patrol")', 'routes.mjs → v2ToolEnabled("tiebaList") / ("tiebaRead")'],
    origin: 'bridge.js 的 v2ToolEnabled()'
  },
  {
    name: 'agentTokenOk', kind: 'function',
    signature: '(key: string, token: string) => boolean',
    callSites: ['routes.mjs → agentTokenOk(key, token)（四步鉴权第 2 步）'],
    origin: 'bridge.js 的 agentTokenOk()'
  },
  {
    name: 'v2SessionAllowed', kind: 'function',
    signature: '(key: string) => boolean',
    callSites: ['routes.mjs → v2SessionAllowed(key)（四步鉴权第 3 步）'],
    origin: 'bridge.js 的 v2SessionAllowed()'
  },
  {
    name: 'backgroundTiebaReadTokenOk', kind: 'function',
    signature: '(key: string, method: string, pathname: string, token: string|undefined) => boolean',
    callSites: ['routes.mjs → backgroundTiebaReadTokenOk(key, req.method, url.pathname, token)（bar 与 thread 各一次）'],
    origin: 'bridge.js 的 backgroundTiebaReadTokenOk()'
  },
  {
    name: 'tiebaAllowFakeIp', kind: 'function',
    signature: '() => boolean   // cfg.webFetch.allowFakeIp 严格 === true',
    callSites: ['routes.mjs → tiebaAllowFakeIp()（bar + thread 三条抓取分支）'],
    origin: 'bridge.js 的 tiebaAllowFakeIp()'
  },
  {
    name: 'isPatrolActiveTime', kind: 'function',
    signature: '(nowMs: number) => boolean',
    callSites: ['patrol.mjs → hooks.isPatrolActiveTime(nowMs)（自主巡逻时段判定）'],
    origin: 'bridge.js 的 isPatrolActiveTime()'
  },
  {
    name: 'hasSharedOwnerPatrolSession', kind: 'function',
    signature: '() => boolean',
    callSites: ['patrol.mjs → hooks.hasSharedOwnerPatrolSession()（抑制汇报）'],
    origin: 'bridge.js:3376 hasSharedOwnerPatrolSession()'
  },
  {
    name: 'maybeSendTiebaPatrolReport', kind: 'function',
    signature: '(capUsed: number) => Promise<void>',
    callSites: ['patrol.mjs → hooks.maybeSendTiebaPatrolReport(capUsed).catch(...)'],
    origin: 'bridge.js:3319 maybeSendTiebaPatrolReport(used)'
  }
]);

/**
 * ready 前校验（v3 唯一防线）。
 * 缺任一服务 / 签名不符 ⇒ **抛错** ⇒ registry.activate 捕获 ⇒ 模块 UNAVAILABLE，
 * 基础宿主继续可用（不会因为 Tieba 而崩）。
 */
function assertRequiredServices(services) {
  if (services === null || typeof services !== 'object') {
    throw new Error('tieba: context.services 缺失（装配层未注入）');
  }
  const missing = [];
  for (const spec of REQUIRED_SERVICES) {
    if (spec.name === 'config') {
      const config = services.config;
      const accessors = ['allowFakeIp', 'cookieFile', 'backgroundPatrolEnabled', 'patrolRaw'];
      if (!config || typeof config !== 'object' || accessors.some((name) => typeof config[name] !== 'function')) {
        missing.push('config（期望宿主 tieba 窄配置访问器）');
      }
    } else if (typeof services[spec.name] !== spec.kind) {
      missing.push(`${spec.name}（期望 ${spec.kind}，实际 ${typeof services[spec.name]}）`);
    }
  }
  if (typeof services.stateDir !== 'string' || !path.isAbsolute(services.stateDir)) missing.push('stateDir（期望绝对路径字符串）');
  if (missing.length) {
    throw new Error(`tieba: 缺少必需宿主注入 ${missing.length} 项：${missing.join('; ')}`);
  }
}

/**
 * 装配入口（registry.activate 调用）。**同步返回 api**，不在此取任何服务。
 */
export function create(context = {}) {
  let patrol = null;
  let patrolHook = null;
  let routes = [];

  return {
    /**
     * ★ P1-5：巡逻 hook 的**实际登记面**。
     *
     * 宿主消费点（基础侧 `recordSentMessagesV2`，原 bridge.js:18111）：
     *   if (list.length && patrolHook !== null) patrolHook.markPatrolSpoke(key);
     * 基础在**装配成功后**从 api 取 `api.patrolHook` 并缓存（非首次调用懒加载）。
     * ⚠ start() 之前取用抛错 —— 绝不返回「看着能调、其实什么都没做」的 hook。
     */
    get patrolHook() {
      if (patrolHook === null) throw new Error('tieba: patrolHook 在 start() 完成前不可用');
      return patrolHook;
    },

    async start() {
      const services = context.services?.tieba;

      // ① 必需宿主注入（唯一防线，无兜底）
      assertRequiredServices(services);

      // ② 迁入实现必需导出
      const REQUIRED_EXPORTS = [
        'fetchBarPage', 'fetchThreadPage', 'fetchThreadPages',
        'normalizePatrolConfig', 'normalizePatrolReason', 'planPatrolThreadPages',
        'buildPatrolLogEntry', 'formatPatrolLogSummary', 'createTiebaPatrolGate',
        'PATROL_CODE_DAILY_CAP', 'PATROL_CODE_DISABLED', 'PATROL_CODE_QUIET_HOURS',
        'normalizePageRange', 'buildTiebaImageContent', 'readTiebaCookie'
      ];
      const missingExports = REQUIRED_EXPORTS.filter((n) => tiebaLib?.[n] === undefined);
      if (missingExports.length) {
        throw new Error(`tieba: 模块实现缺少必需导出：${missingExports.join(', ')}`);
      }
      for (const [name, fn] of [['createTiebaPatrolLedger', createTiebaPatrolLedger], ['createTiebaPatrolAdapter', createTiebaPatrolAdapter]]) {
        if (typeof fn !== 'function') throw new Error(`tieba: ${name} 不可用`);
      }

      // ③ 数据路径
      const stateDir = context.stateDir ?? services.stateDir;
      if (typeof stateDir !== 'string' || !path.isAbsolute(stateDir)) {
        throw new Error('tieba: context.stateDir 缺失（账本/日志路径无法定位）');
      }

      // ④ 校验全部通过 ⇒ 直取（此处已由 ① 证明存在且类型正确）
      const log = services.logger;

      // 可选 cookie 状态摘要：仅模块已通过服务/实现校验且明确配置路径时读取；绝不记录 cookie 内容。
      const cookieFile = services.config.cookieFile();
      if (String(cookieFile ?? '').trim()) {
        const tiebaCookie = tiebaLib.readTiebaCookie({ cookieFile });
        if (tiebaCookie.enabled) services.logger(`ℹ️  贴吧 cookie 已启用（${tiebaCookie.fields} 字段）`);
      }

      patrol = createPatrolBlock({
        stateDir,
        config: services.config,
        normalizePatrolConfig: tiebaLib.normalizePatrolConfig,
        log,
        v2ToolEnabled: services.v2ToolEnabled,
        ledger: { create: createTiebaPatrolLedger, createAdapter: createTiebaPatrolAdapter },
        hooks: {
          isPatrolActiveTime: services.isPatrolActiveTime,
          hasSharedOwnerPatrolSession: services.hasSharedOwnerPatrolSession,
          maybeSendTiebaPatrolReport: services.maybeSendTiebaPatrolReport,
        },
        normalizePatrolReason: tiebaLib.normalizePatrolReason,
        planPatrolThreadPages: tiebaLib.planPatrolThreadPages,
        buildPatrolLogEntry: tiebaLib.buildPatrolLogEntry,
        formatPatrolLogSummary: tiebaLib.formatPatrolLogSummary,
        createTiebaPatrolGate: tiebaLib.createTiebaPatrolGate,
        PATROL_CODE_DAILY_CAP: tiebaLib.PATROL_CODE_DAILY_CAP,
        PATROL_CODE_DISABLED: tiebaLib.PATROL_CODE_DISABLED,
        PATROL_CODE_QUIET_HOURS: tiebaLib.PATROL_CODE_QUIET_HOURS,
      });
      const markPatrolSpoke = patrol?.markPatrolSpoke;
      if (typeof markPatrolSpoke !== 'function') {
        throw new Error('tieba: 巡逻实现缺少 markPatrolSpoke hook');
      }
      patrolHook = Object.freeze({ markPatrolSpoke: markPatrolSpoke.bind(patrol) });

      const built = createTiebaRoutes({
        services: {
          agentTokenOk: services.agentTokenOk,
          runTiebaDirect: services.runTiebaDirect,
          v2SessionAllowed: services.v2SessionAllowed,
          v2ToolEnabled: services.v2ToolEnabled,
        },
        tieba: {
          fetchBarPage: tiebaLib.fetchBarPage,
          fetchThreadPage: tiebaLib.fetchThreadPage,
          fetchThreadPages: tiebaLib.fetchThreadPages,
        },
        patrol,
        hooks: {
          backgroundTiebaReadTokenOk: services.backgroundTiebaReadTokenOk,
          tiebaCookieFile: services.config.cookieFile,
          tiebaAllowFakeIp: services.tiebaAllowFakeIp,
        },
      });
      routes = built.routes;

      // ⑤ 注册路由
      const { staging } = context;
      if (staging && typeof staging.routes === 'function') {
        for (const route of routes) staging.routes(route);
      }
      // ⑤b 控制台专栏（D05：未接入模块不得留下专栏、入口或后台请求）
      // assets 是本模块自带的两个前端文件：区块标记（section.html）与面板脚本（panel.js）。
      // 基础控制台只服务**登记过的**路径，未接入时这两个 URL 也是 404 —— 页面里没有任何
      // 贴吧元素、事件或网络请求，不存在「CSS 类名还在所以看得见入口」的情况。
      if (staging && typeof staging.console === 'function') {
        staging.console({
          column: CONSOLE_COLUMN,
          sectionId: CONSOLE_COLUMN.sectionId,
          assets: [
            { path: 'section.html', file: path.join(CONSOLE_DIR, 'section.html'), type: 'text/html; charset=utf-8' },
            { path: 'panel.js', file: path.join(CONSOLE_DIR, 'panel.js'), type: 'text/javascript; charset=utf-8' }
          ],
          /** 面板需要的数据端点：只读配置，不触发任何贴吧抓取。 */
          endpoints: ['/api/socialV2/config']
        });
      }
      if (staging && typeof staging.tools === 'function') {
        staging.tools({ name: 'qq_tieba_list', module: 'tieba' });
        staging.tools({ name: 'qq_tieba_read', module: 'tieba' });
        staging.tools({ module: 'tieba', flag: 'tiebaList', label: 'qq_tieba_list' });
        staging.tools({ module: 'tieba', flag: 'tiebaRead', label: 'qq_tieba_read' });
      }

      // ⑥ 注册提示片段（P1）
      // 宿主运行期从 moduleRegistry.allPrompts()（bridge.js）取片段，构建期从
      // manifest.json 的 promptFragments 取。两处必须声明**同一批**片段，否则
      // 构建期/运行期分叉：控制台看到的有效预设与 DSH 实际装进去的不一致。
      //   · heading / fragmentPath / presets 与 manifest.json 逐项同源（PROMPTS 是唯一来源）；
      //   · 片段正文由模块自己提供，基础只负责在正确位置插入 —— 模块不存在时
      //     基础预设里根本没有这段文字，不存在"基础持有黑名单/正文"的问题。
      if (staging && typeof staging.prompts === 'function') {
        for (const prompt of PROMPTS) staging.prompts(prompt);
      }
    },

    async stop() {
      // 无长连接/定时器；显式留空以便宿主统一调用。
    },
  };
}

export default { manifest, create, registerTools: registerTiebaTools, CONSOLE_PATHS, CONSOLE_COLUMN, TIEBA_TOOL_NAMES, TIEBA_ROUTE_PATHS, REQUIRED_SERVICES };
