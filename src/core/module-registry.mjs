/**
 * 可选模块注册表（基础侧的**唯一**装配登记点）。
 *
 * 职责边界：
 *   · 只负责「谁接入了、注册了什么、当前是什么状态」，不扮演插件市场，
 *     不提供运行中热插拔（装卸靠停进程 + 重启，见任务卡 D04）。
 *   · **不 import 任何模块实现**。模块由装配入口 `src/app/assemble.mjs` 显式导入后
 *     通过 `register()` 交进来；基础业务代码只从这里取"已发布的接口对象或 undefined"。
 *
 * 四态（任务卡 §7.3 + Codex R2 裁决）：
 *   · not-integrated  接入清单里没有该模块 → 不导入、不注册、控制台无入口、路由 404
 *   · disabled        已接入但模块自身开关为关 → 保留配置与状态界面，业务工具不注册
 *   · unavailable     已接入但**无法启动**（目录缺失 / 依赖缺失 / start 失败 / 数据映射缺失）
 *                     → 路由 503 + 原因，绝不静默成功
 *   · ready           start() 成功且已发布
 *
 * 暂存发布（Codex R2 裁决 D）：
 *   `activate()` 期间模块产生的工具/路由/控制台描述先收进**本地暂存区**，
 *   start() 成功后才一次性提交到注册表。start() 抛错则丢弃暂存、不发布任何东西。
 *   注意：这只保证"注册表不残留"，start() 中途已创建的 timer/listener/handle
 *   必须由模块自己在失败路径释放（模块约定：失败与 stop 走同一条 dispose）。
 */

export const MODULE_STATE = Object.freeze({
  NOT_INTEGRATED: 'not-integrated',
  DISABLED: 'disabled',
  UNAVAILABLE: 'unavailable',
  READY: 'ready'
});

/**
 * 模块控制台资产 URL 前缀（基础侧固定，模块不必知道自己的 URL）。
 *
 * 只服务**已注册**的资产（见 consoleAssets()）：请求路径在启动时生成的映射里查，
 * 查不到就是 404。这样模块目录之外的文件永远不可能被读到，也不存在路径穿越面。
 */
export const CONSOLE_ASSET_PREFIX = '/console/module-assets/';

/** 注册表内部用的状态记录。 */
function createEntry(id) {
  return {
    id,
    state: MODULE_STATE.NOT_INTEGRATED,
    reason: null,
    manifest: null,
    api: null
  };
}

/**
 * 创建注册表。
 *
 * @param {{ logger?: { info?: Function, warn?: Function, error?: Function } }} [options]
 * @returns {object} 注册表实例
 */
export function createModuleRegistry(options = {}) {
  const logger = options.logger ?? {};
  const entries = new Map();       // id -> entry
  const published = new Map();     // id -> ModuleApi（只放 start 成功的）
  const claimedPaths = new Map();  // id -> [{kind:'prefix'|'exact', value}]（声明的 HTTP 路径）

  const log = (level, message) => {
    const fn = logger[level];
    if (typeof fn === 'function') { try { fn(message); } catch { /* 日志失败不影响装配 */ } }
  };

  function ensureEntry(id) {
    if (!entries.has(id)) entries.set(id, createEntry(id));
    return entries.get(id);
  }

  /**
   * 登记一个模块的静态描述（尚未启动）。重复登记同 id 会被拒绝，避免两份实现互相覆盖。
   * @param {object} manifest 模块清单：{ id, displayName, requires?, optional? }
   * @returns {object} 该模块的 entry（只读视图由 snapshot() 提供）
   */
  function register(manifest) {
    if (!manifest || typeof manifest.id !== 'string' || manifest.id === '') {
      throw new Error('register: manifest.id 必填');
    }
    if (published.has(manifest.id)) {
      throw new Error(`register: 模块 ${manifest.id} 已发布，不能重复登记`);
    }
    const entry = ensureEntry(manifest.id);
    if (entry.manifest !== null) {
      throw new Error(`register: 模块 ${manifest.id} 已登记过`);
    }
    entry.manifest = manifest;
    entry.state = MODULE_STATE.DISABLED; // 已登记未激活，统一按 disabled 起算
    entry.reason = 'not-activated';
    return entry;
  }

  /**
   * 暂存区：activate() 期间模块用它收集注册描述，成功后由 `commit` 一次性发布。
   * 这是**唯一**保证"半初始化不留残留"的机制；模块内部资源需要自行释放。
   */
  function createStagingArea(id) {
    const staged = { tools: [], routes: [], console: [], tasks: [], prompts: [] };
    let closed = false;
    const guard = () => {
      if (closed) throw new Error(`模块 ${id} 的暂存区已提交或丢弃，不能再注册`);
    };
    return {
      tools: (desc) => { guard(); staged.tools.push(desc); return () => { staged.tools = staged.tools.filter((t) => t !== desc); }; },
      routes: (desc) => { guard(); staged.routes.push(desc); return () => { staged.routes = staged.routes.filter((t) => t !== desc); }; },
      console: (desc) => { guard(); staged.console.push(desc); return () => { staged.console = staged.console.filter((t) => t !== desc); }; },
      tasks: (desc) => { guard(); staged.tasks.push(desc); return () => { staged.tasks = staged.tasks.filter((t) => t !== desc); }; },
      prompts: (desc) => { guard(); staged.prompts.push(desc); return () => { staged.prompts = staged.prompts.filter((t) => t !== desc); }; },
      /** 丢弃暂存（start 失败时调用）。幂等。 */
      discard() { closed = true; staged.tools = []; staged.routes = []; staged.console = []; staged.tasks = []; staged.prompts = []; },
      /** 取出暂存内容并封口。 */
      take() { guard(); closed = true; return staged; },
      peek() { return staged; }
    };
  }

  /**
   * 激活一个已登记的模块。
   *
   * 顺序由调用方保证：create() 只构造、start() 才做副作用。
   * 若 create 或 start 抛错 → 该模块记为 unavailable，**不发布**任何暂存内容，
   * 也不影响其他模块。
   *
   * @param {string} id 模块 id
   * @param {{ create: Function, start?: Function, context: object }} plan
   * @returns {Promise<{ ok: boolean, state: string, reason?: string }>}
   */
  async function activate(id, plan) {
    const entry = ensureEntry(id);
    if (entry.manifest === null) throw new Error(`activate: 模块 ${id} 未登记`);
    if (published.has(id)) return { ok: true, state: MODULE_STATE.READY, reason: null };

    const staging = createStagingArea(id);
    const context = { ...(plan.context ?? {}), staging, moduleId: id };

    let api = null;
    try {
      api = plan.create(context);
      if (api && typeof api.start === 'function') await api.start();
    } catch (error) {
      // start 失败：先让模块自己释放已创建资源，再丢弃暂存。
      try { if (api && typeof api.stop === 'function') await api.stop(); } catch { /* 清理失败不掩盖原始错误 */ }
      staging.discard();
      entry.state = MODULE_STATE.UNAVAILABLE;
      entry.reason = error?.message ?? String(error);
      log('error', `模块 ${id} 激活失败（不可用）：${entry.reason}`);
      return { ok: false, state: MODULE_STATE.UNAVAILABLE, reason: entry.reason };
    }

    const taken = staging.take();
    published.set(id, { api, ...taken });
    entry.state = MODULE_STATE.READY;
    entry.reason = null;
    entry.api = api;
    log('info', `模块 ${id} 已激活并发布（tools=${taken.tools.length} routes=${taken.routes.length} console=${taken.console.length}）`);
    return { ok: true, state: MODULE_STATE.READY, reason: null };
  }

  /**
   * 登记某模块**声明占用的 HTTP 路径**。
   *
   * 为什么需要：模块已接入但启动失败/未就绪时，它的路径不能退化成 404 ——
   * 那会让调用方以为"这个功能根本不存在"，而事实是"接入了但坏了"。
   * 基础据此返回 503 + 不可用原因，诊断页也能区分 not-integrated / unavailable。
   *
   * @param {string} id 模块 id
   * @param {Array<{kind:'prefix'|'exact', value:string}>} paths
   */
  function claimPaths(id, paths) {
    if (!Array.isArray(paths) || paths.length === 0) return;
    const existing = claimedPaths.get(id) ?? [];
    for (const p of paths) {
      if (!p || typeof p.value !== 'string') continue;
      const kind = p.kind === 'exact' ? 'exact' : 'prefix';
      if (!existing.some((e) => e.kind === kind && e.value === p.value)) {
        existing.push({ kind, value: p.value, ...(p.preAuth === true ? { preAuth: true } : {}) });
      }
    }
    claimedPaths.set(id, existing);
  }

  /**
   * 查这条路径是否被某个**未就绪**的模块占用。
   * 已就绪的模块走正常路由分派，不走这里。
   * @returns {{moduleId:string, state:string, reason:string}|null}
   */
  function unavailableClaimOf(pathname, options = {}) {
    const target = String(pathname ?? '');
    for (const [id, paths] of claimedPaths) {
      if (published.has(id)) continue;              // 已就绪：正常分派
      const entry = entries.get(id);
      if (!entry || entry.state !== MODULE_STATE.UNAVAILABLE) continue;
      for (const p of paths) {
        if (options.preAuth === true && p.preAuth !== true) continue;
        const hit = p.kind === 'exact' ? target === p.value : target.startsWith(p.value);
        if (hit) return { moduleId: id, state: entry.state, reason: entry.reason ?? 'unavailable' };
      }
    }
    return null;
  }

  /** 标记一个已登记但本次不可用的模块（目录缺失、依赖缺失等）。 */
  function markUnavailable(id, reason) {
    const entry = ensureEntry(id);
    entry.state = MODULE_STATE.UNAVAILABLE;
    entry.reason = reason ?? 'unavailable';
    log('warn', `模块 ${id} 不可用：${entry.reason}`);
    return entry;
  }

  /** 标记 not-integrated（清单里没有该模块）。 */
  function markNotIntegrated(id) {
    const entry = ensureEntry(id);
    entry.state = MODULE_STATE.NOT_INTEGRATED;
    entry.reason = null;
    return entry;
  }

  /** 某模块是否已发布可用。 */
  function isReady(id) { return published.has(id); }

  /** 取已发布模块的 api；未接入/未就绪一律 undefined（调用方据此跳过，不做静默分支）。 */
  function get(id) {
    const p = published.get(id);
    return p ? p.api : undefined;
  }

  /** 取已发布模块的某项注册描述（tools/routes/console/tasks/prompts）。 */
  function registrationsOf(kind) {
    const out = [];
    for (const [id, p] of published) {
      const list = p[kind];
      if (Array.isArray(list)) for (const d of list) out.push({ moduleId: id, ...d });
    }
    return out;
  }

  /** 全部已发布工具的合并视图（基础层据此注册到 MCP / 工具表）。 */
  function allTools() { return registrationsOf('tools'); }
  function allRoutes() { return registrationsOf('routes'); }
  function allConsole() { return registrationsOf('console'); }
  function allTasks() { return registrationsOf('tasks'); }
  function allPrompts() { return registrationsOf('prompts'); }

  /** 停止全部已发布模块（幂等；单个失败不影响其他）。 */
  async function stopAll() {
    const errors = [];
    for (const [id, p] of [...published.entries()]) {
      try { if (p.api && typeof p.api.stop === 'function') await p.api.stop(); }
      catch (error) { errors.push({ id, error }); }
      published.delete(id);
      const entry = ensureEntry(id);
      entry.state = MODULE_STATE.DISABLED;
      entry.reason = 'stopped';
      entry.api = null;
    }
    return { ok: errors.length === 0, errors };
  }

  /** 只读快照：给状态页 / 诊断用，不含任何模块内部对象。 */
  function snapshot() {
    return [...entries.values()]
      .map((e) => ({
        id: e.id,
        displayName: e.manifest?.displayName ?? e.id,
        state: e.state,
        reason: e.reason,
        requires: Array.isArray(e.manifest?.requires) ? [...e.manifest.requires] : [],
        optional: Array.isArray(e.manifest?.optional) ? [...e.manifest.optional] : []
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  /**
   * 已就绪模块的「控制台专栏清单」——基础侧 /api/modules 直接下发这个形状。
   *
   * 只包含**ready** 且登记了 console 描述的模块：未接入 / disabled / unavailable
   * 一律不出现。前端据此决定建不建导航项、插不插区块、加不加载脚本；
   * 清单为空就等于「控制台没有任何可选专栏」，不存在靠前端兜底隐藏的分支。
   *
   * 只输出公开字段（标题、文案、URL），**不含**任何文件系统路径。
   *
   * @returns {Array<object>} 专栏描述数组（按 id 排序，保证输出稳定）
   */
  function consoleManifest() {
    const out = [];
    for (const reg of registrationsOf('console')) {
      const column = reg.column;
      if (!column || typeof column !== 'object') continue;
      if (typeof column.id !== 'string' || column.id === '') continue;
      const assets = Array.isArray(reg.assets) ? reg.assets : [];
      const assetUrl = (wanted) => {
        const hit = assets.find((a) => a && a.path === wanted);
        return hit ? `${CONSOLE_ASSET_PREFIX}${reg.moduleId}/${wanted}` : null;
      };
      out.push({
        moduleId: reg.moduleId,
        id: column.id,
        title: typeof column.title === 'string' ? column.title : column.id,
        note: typeof column.note === 'string' ? column.note : null,
        icon: typeof column.icon === 'string' ? column.icon : null,
        subtitle: typeof column.subtitle === 'string' ? column.subtitle : '',
        description: typeof column.description === 'string' ? column.description : '',
        sectionId: typeof reg.sectionId === 'string'
          ? reg.sectionId
          : (typeof column.sectionId === 'string' ? column.sectionId : null),
        sectionUrl: assetUrl('section.html'),
        scriptUrl: assetUrl('panel.js'),
        /**
         * 模块是否**要求**自己的面板脚本调用 registerPage()。
         *
         * **默认 false = 兼容**：不给这个字段的模块保持原有行为
         * （有脚本但没注册也不报错，因为脚本可能只是完成静态 section 的
         *   事件绑定或其它自执行工作，没有 hooks 不等于没有合法用途）。
         *
         * 只有**明确声明 true** 的模块（例如依赖 enter/leave 做轮询清理的），
         * 脚本执行完却没注册才会被基础判为挂载失败。
         *
         * 注意：这个字段来自 staging.console() 的 desc（column 的兄弟字段），
         * 与 column 里的同名字段等价 —— 两者都读，便于模块自由选择放哪。
         */
        requiresPageRegistration: reg.requiresPageRegistration === true
          || column.requiresPageRegistration === true,
        endpoints: Array.isArray(reg.endpoints) ? [...reg.endpoints] : []
      });
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  /**
   * 已注册的控制台资产：URL → { file, type }。
   *
   * 基础侧只把这个映射放进 HTTP 路由做查表；模块没登记过的路径不会被读盘。
   * 含文件系统路径，因此**只能**在基础侧使用，不能下发到浏览器。
   *
   * @returns {Array<{ url: string, file: string, type: string }>}
   */
  function consoleAssets() {
    const out = [];
    for (const reg of registrationsOf('console')) {
      const assets = Array.isArray(reg.assets) ? reg.assets : [];
      for (const asset of assets) {
        if (!asset || typeof asset.path !== 'string' || asset.path === '') continue;
        if (typeof asset.file !== 'string' || asset.file === '') continue;
        // 资产路径由模块自己给出，但仍按约定限制在 console/ 下并拒绝穿越写法。
        if (asset.path.includes('..') || asset.path.startsWith('/')) continue;
        out.push({
          url: `${CONSOLE_ASSET_PREFIX}${reg.moduleId}/${asset.path}`,
          file: asset.file,
          type: typeof asset.type === 'string' && asset.type !== '' ? asset.type : 'application/octet-stream'
        });
      }
    }
    return out;
  }

  return {
    register,
    activate,
    claimPaths,
    unavailableClaimOf,
    markUnavailable,
    markNotIntegrated,
    isReady,
    get,
    registrationsOf,
    allTools,
    allRoutes,
    allConsole,
    allTasks,
    allPrompts,
    stopAll,
    snapshot,
    consoleManifest,
    consoleAssets,
    MODULE_STATE
  };
}
