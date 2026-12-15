/**
 * 鱼缸日记（Fish Diary）模块入口 —— `Selectable/Diary/index.mjs`。
 *
 * ── 这个模块负责什么 ────────────────────────────────────────────────────
 *   · 两本日记（notebook / privy）的读取、写入、编辑、删除、恢复、备份清理；
 *   · 日记控制台（元数据看板、7 个 console 端点）与四个 MCP 工具的后端实现；
 *   · 日记自己的配置（`<stateDir>/diary-config.json`，热重读）与审计。
 *
 * ── 这个模块**不**负责什么 ──────────────────────────────────────────────
 *   · 会话、令牌、模式准入、工具开关、控制台管理员判定 —— 全部由基础服务提供；
 *   · HTTP 请求体上限 —— 基础中性常量（`shared/core/http-limits.mjs`）管；
 *   · 聊天、记忆、巡逻、分享 —— 与日记无关，移除本模块不影响它们。
 *
 * ── 接法（宿主侧）─────────────────────────────────────────────────────
 *   1. 在 `<basicRoot>/config/modules.jsonc` 的 modules 数组里加一行：
 *        { "id": "diary", "enabled": true }
 *   2. 重启桥接进程（不做热插拔，见任务卡 D04）。
 *   3. 装配入口 `src/app/assemble.mjs` 会 import 本文件、调 create()、start()，
 *      再把暂存区里的工具/路由/控制台描述一次性发布。
 *
 * ── 路径契约（必须由宿主显式注入，不接受请求参数）──────────────────────
 *   diaryRoot  正文根；正文文件 = `<diaryRoot>/Fish Diary/<name>.txt`
 *   stateDir   usage / backups / audit / config 的宿主目录
 *   二者都不给 → create() 抛错 → 该模块记为 unavailable，**基础继续运行**。
 *
 * ── 移除本模块后 ────────────────────────────────────────────────────────
 *   · 无 qq_diary_* 工具、无 /api/diary/* 与 /api/socialV2/diary/* 路由；
 *   · 控制台无「鱼缸日记」专栏，前端不发任何 diary 请求；
 *   · 记忆、聊天、巡逻、分享继续工作；
 *   · `state/` 下的日记文件原样保留（移除 ≠ 删除数据）。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createDiaryService } from './src/diary-service.mjs';
import { createDiaryRoutes, isDiaryAgentPath, isDiaryConsolePath, AGENT_PREFIX, CONSOLE_PATHS } from './src/routes.mjs';

/** 本模块自带的前端资产目录（只有登记过的文件才会被基础控制台读取）。 */
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const CONSOLE_DIR = path.join(MODULE_DIR, 'console');

/** 模块清单：id 必须与接入清单里的 id 一致。 */
export const manifest = Object.freeze({
  id: 'diary',
  displayName: '鱼缸日记',
  /** 硬依赖的**模块** id（可为空）。基础服务能力不算模块依赖 —— 见 requiresBase。 */
  requires: [],
  /** 需要宿主提供的基础能力名（不是模块 id，装配器不会去依赖图里找它们）。 */
  // data-paths 必须声明：本模块的读写位置只能由宿主显式注入（diaryRoot / stateDir），
  // 不声明就拿不到这两个字段，create() 会按设计 fail-closed 抛「宿主未提供 diaryRoot」。
  requiresBase: ['http', 'session-auth', 'console-auth', 'data-paths'],
  optional: [],
  /**
   * 控制台专栏描述：接入才渲染，未接入连导航项都不存在。
   *
   * 基础控制台只读这些字段来建导航项与页头，不认识「日记」两个字；
   * 文案放这里，是因为它讲的是日记的隐私红线，属于模块自己的知识。
   */
  console: Object.freeze({
    id: 'diary',
    title: '鱼缸日记',
    note: '隐私',
    icon: '✎',
    subtitle: '只属于你的那一页。',
    description: '日记内容只有你本人能看到：控制台只显示元数据、限额、备份与审计，绝不渲染正文。',
    sectionId: 'section-diary'
  })
});

/**
 * 导出符号：宿主需要知道本模块占用哪些 HTTP 路径，以便**未接入时直接 404**，
 * 而不是让请求穿透到别处。基础侧只需引用这两个判定函数，不必了解日记内部。
 */
export { isDiaryAgentPath, isDiaryConsolePath, AGENT_PREFIX, CONSOLE_PATHS };

/**
 * 四个 MCP 工具的**工具名**清单。
 *
 * 实现**不在基础里**：schema / 描述 / handler 全在 `tools.mjs`（见下方
 * `registerDiaryTools as registerTools` 的再导出）。基础只提供通用的
 * `registerTool` / `agentApi`，按注册表决定要不要发布——未接入时工具自然消失。
 */
export const TOOL_NAMES = Object.freeze(['qq_diary_read', 'qq_diary_write', 'qq_diary_edit', 'qq_diary_delete']);

/**
 * 四个 MCP 工具的**真实实现**在这里（tools.mjs），不在基础 MCP server 里。
 * 基础只提供通用的 registerTool / agentApi 注入，不认识 qq_diary_* 的细节。
 */
export { registerDiaryTools, DIARY_TOOL_NAMES } from './tools.mjs';

/**
 * 装配层的最小工具契约：模块导出 `registerTools({registerTool, agentApi}) => string[]`。
 * 有了它，基础 MCP 只按「注册函数列表」发布工具，不再认识 diary 这个具体模块。
 */
export { registerDiaryTools as registerTools } from './tools.mjs';

/**
 * 创建模块实例。
 *
 * @param {object} ctx 由 assemble.mjs 注入
 * @param {object} ctx.services 基础服务窄接口
 * @param {string} [ctx.moduleConfigPath] 模块配置文件（modules.jsonc 里可选指定）
 * @param {object} ctx.staging 暂存区（工具/路由/控制台描述）
 * @returns {object} ModuleApi { start, stop, ... }
 */
export function create(ctx) {
  const services = ctx.services ?? {};
  const log = typeof services.logger === 'function' ? services.logger : () => {};

  // 数据路径由宿主显式提供；本模块**不**提供任何 cwd / tmpdir 兜底，
  // 否则一次启动就会悄悄生成空账本，违反数据边界。
  const diaryRoot = services.diaryRoot;
  const stateDir = services.stateDir;

  let service = null;
  let routes = null;
  let started = false;

  function requirePaths() {
    if (typeof diaryRoot !== 'string' || diaryRoot === '') {
      throw new Error('diary: 宿主未提供 diaryRoot（真实数据位置由用户决定，开发期用临时目录）');
    }
    if (typeof stateDir !== 'string' || stateDir === '') {
      throw new Error('diary: 宿主未提供 stateDir');
    }
  }

  return {
    /** 启动：构造服务与路由，把注册描述写进暂存区。失败必须抛（注册表会丢弃暂存）。 */
    async start() {
      if (started) return;
      requirePaths();
      service = createDiaryService({ diaryRoot, stateDir, logger: log });
      routes = createDiaryRoutes({ service, services, log });

      // ── 路由注册 ──────────────────────────────────────────────────────
      ctx.staging.routes({
        kind: 'agent', prefix: AGENT_PREFIX,
        handle: (req, res, url, handles) => routes.handleAgent(req, res, url, handles),
        // 窄回调：请求体超限时给日记专属文案（基础不认识日记，只调这个函数）。
        bodyTooLargeHint: (base, maxBytes) => {
          let configured = null;
          try { configured = Number(service.readConfig().config?.limits?.maxPayloadBytes); } catch { configured = null; }
          const tail = Number.isFinite(configured)
            ? `日记 maxPayloadBytes 配置为 ${configured}，但实际生效值受此上限约束（最多 ${Math.min(configured, maxBytes)} 字节）`
            : '日记 maxPayloadBytes 配置不可读，实际生效值受此上限约束';
          return `${base}：${tail}。注意这是**包含 JSON 外壳在内**的整个请求体上限，`
            + `正文实际可用约 ${Math.max(0, maxBytes - 50)} 字节（外壳里的 key/which 也占地方，具体少几十字节，不是契约值）。`
            + `请在控制台把「单次写入上限」调到 ≤ ${maxBytes}，或改写成分段追加。`;
        }
      });
      ctx.staging.routes({
        kind: 'console', paths: CONSOLE_PATHS,
        handle: (req, res, url, handles) => routes.handleConsole(req, res, url, handles)
      });

      // ── 工具注册 ──────────────────────────────────────────────────────
      // 除了工具名，还要给基础贡献一条**能力说明**（flag/label）：
      // 基础不认识日记，但模型需要知道"能不能写日记、怎么用"。
      // 模块未接入时这段代码不执行 ⇒ 基础的能力清单里自然没有日记，构造性成立。
      for (const name of TOOL_NAMES) {
        ctx.staging.tools({ name, module: 'diary' });
      }
      ctx.staging.tools({
        module: 'diary',
        // 与基础 toolMap 同形的开关名，运行期关掉 diary 工具时这条也会消失
        flag: 'diary',
        label: 'qq_diary_read / qq_diary_edit / qq_diary_write / qq_diary_delete'
      });

      // ── 提示片段注册（A13）───────────────────────────────────────────────
      // 登记模块自己的提示片段标题、正文路径和适用预设。
      // 基础在模块就绪后读取正文，并将片段注入对应预设。
      ctx.staging.prompts({
        heading: '【日记：Fish Diary（两本，随手记）】',
        // 片段正文**由模块自己提供**（原文），基础只负责在正确位置插入。
        // 这样模块完全不存在时，基础预设里根本没有这段文字，
        // 不存在"基础持有黑名单/正文"的问题。
        fragmentPath: path.join(MODULE_DIR, 'prompt', 'diary-block.yml'),
        // 该片段只属于二代预设：一代 qq-chat 源里本来就自带日记段，
        // 运行期再注入会重复（Codex 已复现 1→2）。构建期读 manifest.json 的同一份声明。
        presets: ['qq-chat-v2']
      });

      // ── 控制台注册 ────────────────────────────────────────────────────
      // assets 是本模块自带的两个前端文件：区块标记（section.html）与面板脚本（panel.js）。
      // 基础控制台只服务**登记过的**路径，未接入时这两个 URL 也是 404 —— 页面里没有任何
      // 日记元素、事件或网络请求，不存在「CSS 类名还在所以看得见入口」的情况。
      ctx.staging.console({
        column: manifest.console,
        sectionId: manifest.console.sectionId,
        assets: [
          { path: 'section.html', file: path.join(CONSOLE_DIR, 'section.html'), type: 'text/html; charset=utf-8' },
          { path: 'panel.js', file: path.join(CONSOLE_DIR, 'panel.js'), type: 'text/javascript; charset=utf-8' }
        ],
        /** 前端需要的数据端点（未接入时控制台不会请求它们）。 */
        endpoints: [...CONSOLE_PATHS]
      });

      started = true;
      log(`[diary] 已启动：diaryRoot=${diaryRoot} stateDir=${stateDir}`);
    },

    /** 停止：只清理本模块资源。对未完整启动的实例也必须安全（幂等、不抛）。 */
    async stop() {
      started = false;
      routes = null;
      service = null;
    },

    /** 供基础侧在需要时取服务（诊断用；正常业务走路由）。 */
    getService() { return service; },
    getRoutes() { return routes; }
  };
}

export default { manifest, create };
