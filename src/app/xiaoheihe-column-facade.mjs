/**
 * 小黑盒专栏闭包侧门面 —— 拟落地路径 src/app/xiaoheihe-column-facade.mjs
 *
 * ⚠ 本文件是**候选**，位于 R8-XIAOHEIHE-EXTRACT-CANDIDATE/，按相对最终路径镜像布局。
 *   **不改工作副本 src/**；本目录不参与装配。
 *
 * ── 它解决什么问题 ────────────────────────────────────────────────────
 *   8 个专栏端点需要 6 类 bridge **闭包内**能力：
 *     · consoleColumnSettings（内存快照变量，只有 main() 作用域能写）
 *     · backgroundPatrolHook / DegradeView / StatusView
 *     · recordBackgroundPatrolAudit
 *     · 服务端现算的门槛（socialV2.paused / cfg.backgroundPatrol.paused / consoleToken）
 *     · columnAuth / columnSettings 两个 core 模块的**同一实例**
 *   这些模块代码 import 不到，只能由宿主收集后传进来。
 *
 * ── 关键设计：本文件**不引用任何闭包变量** ───────────────────────────────
 *   它只导出**纯工厂**：所有闭包能力由调用方（bridge.js 的 main() 内）以参数传入。
 *   这样本文件可以放在 src/app/ 作为普通 ESM 模块，
 *   而**不需要**写进 main() 内部 —— 也就不会踩到「顶层 typeof 闭包函数 = undefined」那个坑。
 *
 * ── 它不是什么 ──────────────────────────────────────────────────────────
 *   · 不是接入脚本：不写 config/modules.jsonc、不启进程、不探测宿主根；
 *   · 不是权限层：不做任何门禁判定；
 *   · 不含业务逻辑：只做转发与形状装配。
 */
import path from 'node:path';

/**
 * 构造 xiaoheiheHost 门面。
 *
 * 缺任一项依赖 ⇒ **抛错**（不是返回 null）。
 * 理由：调用点在 main() 里，抛错会冒泡到 loadOptionalModules 的 try/catch，
 * 那里会记一条日志并让基础继续运行 —— 与返回 null 的可观察结果相同，
 * 但**带原因**，排障时能直接看出缺哪一项。
 *
 * @param {object} deps
 * @param {object} deps.columnAuth      src/core/console-column-auth.mjs 的命名空间（宿主 import 的那份）
 * @param {object} deps.columnSettings  src/core/xiaoheihe-console-settings.mjs 的命名空间
 * @param {() => ({socialV2: boolean, backgroundPatrol: boolean})} deps.agentPaused
 * @param {() => string} deps.consoleToken
 * @param {() => object} deps.ensureSettings
 * @param {(settings: object) => void} deps.replaceSettingsSnapshot
 * @param {Function} deps.recordAudit
 * @param {object} deps.patrol          { statusView, degradeView, hook }
 * @returns {object} 形状见 Selectable/XiaoHeiHe/index.mjs 的 REQUIRED_HOST_SERVICES
 */
export function createXiaoheiheHostFacade(deps) {
  const {
    columnAuth,
    columnSettings,
    agentPaused,
    consoleToken,
    ensureSettings,
    replaceSettingsSnapshot,
    recordAudit,
    patrol,
  } = deps ?? {};

  // ── 逐项 fail-fast：缺什么报什么 ───────────────────────────────────────
  const missing = [];
  for (const [name, v] of Object.entries({
    columnAuth, columnSettings, agentPaused, consoleToken,
    ensureSettings, replaceSettingsSnapshot, recordAudit,
  })) {
    if (typeof v !== 'function' && (name !== 'columnAuth' && name !== 'columnSettings')) {
      missing.push(name + '（期望 function，实际 ' + typeof v + '）');
    }
    if ((name === 'columnAuth' || name === 'columnSettings')
        && (v === null || typeof v !== 'object')) {
      missing.push(name + '（期望 object，实际 ' + typeof v + '）');
    }
  }
  if (patrol === null || typeof patrol !== 'object') {
    missing.push('patrol（缺失）');
  } else {
    for (const fn of ['statusView', 'degradeView', 'hook']) {
      if (typeof patrol[fn] !== 'function') missing.push('patrol.' + fn + '（期望 function）');
    }
  }
  if (missing.length > 0) {
    throw new Error('xiaoheihe-column-facade: 依赖不完整（' + missing.length + ' 项）：' + missing.join('; '));
  }

  return Object.freeze({
    columnAuth,
    columnSettings,
    agentPaused,
    consoleToken,
    ensureSettings,
    replaceSettingsSnapshot,
    recordAudit,

    patrol: Object.freeze({
      statusView: () => patrol.statusView(),
      degradeView: () => patrol.degradeView(),
      /**
       * controller 快照。源码是
       *   backgroundPatrolHook === null ? null : (await hook.statusAsync()).controller
       * 且整体包 try/catch ⇒ 异常一律 null。
       * 本门面**故意不 catch**：catch 按原样留在 routes.mjs（异常语义与源码一致）。
       */
      controllerStatus: async () => {
        const hook = patrol.hook();
        if (hook === null) return null;
        const snapshot = await hook.statusAsync();
        return snapshot?.controller ?? null;
      },
      /**
       * 下发额度：逐字复刻源码三分支：
       *   hook 缺失 ⇒ { ok:false, reason:'endpoint-not-started' }
       *   方法缺失  ⇒ { ok:false, reason:'hook-without-applyConsoleSettings' }
       *   正常调用  ⇒ await hook.applyConsoleSettings()
       * ⚠ 这里**不 catch**：源码把 try/catch 转成 apply-threw:<message>，
       *   该 catch 已按原样搬进 routes.mjs；此处吞掉会产生两条不同的 reason 文案。
       */
      applyConsoleSettings: async () => {
        const hook = patrol.hook();
        if (hook === null) return { ok: false, reason: 'endpoint-not-started' };
        if (typeof hook.applyConsoleSettings !== 'function') {
          return { ok: false, reason: 'hook-without-applyConsoleSettings' };
        }
        return hook.applyConsoleSettings();
      },
      /**
       * reset / recover：源码直接 await backgroundPatrolHook.x(...)，无 null 判断；
       * 那条路径**不可达**（hook 为 null 时 apply-quota 已失败、动作循环被跳过）。
       * 这里补的 null 分支属**新增防御**，只覆盖不可达路径。
       */
      resetDailyCounts: async (scope) => {
        const hook = patrol.hook();
        if (hook === null) return { ok: false, reason: 'endpoint-not-started' };
        return hook.resetDailyCounts(scope);
      },
      recoverColumnScope: async (scope) => {
        const hook = patrol.hook();
        if (hook === null) return { ok: false, reason: 'endpoint-not-started' };
        return hook.recoverColumnScope(scope);
      },
    }),
  });
}

export default createXiaoheiheHostFacade;