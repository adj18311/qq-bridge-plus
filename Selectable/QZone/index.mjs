import { createQzoneOpportunityLoop } from './opportunity-loop.mjs';
import { createQzoneRecoveryProbePass } from './recovery-probe.mjs';
/**
 * QZone 控制台模块入口。它拥有专属 HTTP route 与模块生命周期；桥接层在既有
 * maintenance timer 中通过已发布 registry 调用本模块的审计导出 API。
 *
 * start() 不创建控制台 runtime：请求到达时仍按原懒加载路径获取 runtime。
 * route 继续位于全局鉴权之后，并保留原有请求体、cookie 与 503 行为。
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { authorizeQzoneOnebotRequest, buildQzoneOnebotEnvelope, createQzoneOnebotEndpoint } from './src/onebot-endpoint.mjs';
import { createQzoneOnebotRoute } from './src/onebot-route.mjs';
import { createQzoneAuditExportPass } from './audit-export.mjs';
import { createQzoneOwnerNoticePass } from './notice-delivery.mjs';
import { createQzoneConsoleGateway } from './qzone-console-gateway.mjs';

const CONSOLE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'console');

/** QZone 专属控制台端点前缀（末尾带斜杠，走 prefix 匹配分支）。 */
export const CONSOLE_PREFIX = '/api/console/qqspace-column/';
export const LOCAL_TOKEN_PATHS = Object.freeze(['/api/qzone/onebot', '/api/qzone/connection']);

/**
 * 10 条精确路径 —— 用于 registry 的路径认领（unavailableClaimOf）。
 *
 * ⚠ 与 staging.routes 的 prefix 是**两套机制**：
 *   · staging.routes({ prefix }) 管运行期匹配
 *   · CONSOLE_PATHS 管「模块已接入但未就绪时该路径归我」的所有权声明
 *   assemble.mjs:392-393 只读 CONSOLE_PATHS / AGENT_PREFIX，不读 route.prefix。
 */
export const CONSOLE_PATHS = Object.freeze([
  '/api/console/qqspace-column/auth/status',
  '/api/console/qqspace-column/auth/setup',
  '/api/console/qqspace-column/auth/verify',
  '/api/console/qqspace-column/auth/logout',
  '/api/console/qqspace-column/auth/forgot-reset',
  '/api/console/qqspace-column/config',
  '/api/console/qqspace-column/status',
  '/api/console/qqspace-column/audit',
  '/api/console/qqspace-column/quota/reset',
  '/api/console/qqspace-column/pause/restore',
]);

export const CONSOLE_COLUMN = Object.freeze({
  id: 'qzone',
  title: 'QQ 空间专栏',
  note: '独立受控',
  icon: '◎',
  subtitle: 'QQ 空间，独立受控。',
  description: '独立密码会话、空间权限、额度与审计。',
  sectionId: 'section-qzone',
  requiresPageRegistration: true,
});

export const manifest = Object.freeze({
  id: 'qzone',
  displayName: 'QQ 空间控制台',
  version: '0.1.0',
  /**
   * 空数组：本模块不依赖其它模块（requires 是模块间依赖）。
   */
  requires: [],
  optional: [],
  // 'http'：宿主确实实现了模块路由分派（__routing.routeDispatch）
  // 'qzone-runtime'：过渡宿主能力，提供 runtime / maintenance 方法；审批 listener 服务可选，发布后调用
  requiresBase: ['http', 'qzone-runtime', 'state-dir', 'logger'],
});

/**
 * @param {object} context
 * @param {object} context.staging  暂存区
 * @param {object} [context.services] 按 requiresBase 裁剪后的基础服务
 * @param {string} [context.basicRoot] 宿主基础目录，供模块内部路径解析
 * @returns {object} API including createConsoleGateway, start and stop
 *   start 异步校验宿主能力并登记路由/专栏，能力不符会抛错；
 *   stop 异步关闭本模块持有的机会循环及租约，等待在途处理，不关闭共享宿主资源。
 */
export function create(context) {
  const staging = context?.staging;
  const services = context?.services;
  let started = false;
  const opportunity = createQzoneOpportunityLoop({
    basicRoot: context?.basicRoot, stateDir: services?.baseStateDir,
    context: () => facade().opportunityContext(),
    deliver: (text, id) => facade().deliverOpportunity(text, id),
    log: message => services?.logger?.(message),
  });
  let activeNoticePass = null;
  let activeRecoveryPass = null;
  let recoveryAbort = null;
  let lease = null;
  let approvalIpcLease = null;
  let approvalIpcStart = null;
  let approvalIpcEpoch = 0;
  const runAuditExportPass = createQzoneAuditExportPass({
    basicRoot: context?.basicRoot,
    stateDir: services?.baseStateDir,
    log: (message) => {
      if (typeof services?.logger === 'function') services.logger(message);
      else console.error(message);
    },
    isActive: () => started,
  });
  const runOwnerNoticePass = createQzoneOwnerNoticePass({
    basicRoot: context?.basicRoot,
    stateDir: services?.baseStateDir,
    sendOwnerPrivateWithReceipt: (message) => facade().sendOwnerPrivateWithReceipt(message),
    log: (message) => {
      if (typeof services?.logger === 'function') services.logger(message);
      else console.error(message);
    },
    isActive: () => started,
  });

  const runRecoveryPass = createQzoneRecoveryProbePass({
    basicRoot: context?.basicRoot, stateDir: services?.baseStateDir,
    getIdentity: () => facade().recoveryIdentity(),
    isReady: () => facade().recoveryReady(),
    readOwnerSpace: request => facade().readRecoveryOwnerSpace(request),
    isActive: () => started,
    log: message => { if (typeof services?.logger === 'function') services.logger(message); },
  });

  /**
   * qzone-runtime 能力门面（过渡宿主能力）。
   *
   * ⚠ getRuntime / startMaintenance / stopMaintenance 不接受参数 —— 调用方无法覆盖 authorizeConsole / verifyCsrf /
   *   stateDir / pluginStatePath / 身份来源。这些值固定在 bridge 内部，
   *   与本模块接入前的行为逐字节一致。
   *
   * ⚠ 也**不暴露 open(options)**：一旦暴露，调用方就能传自己的 stateDir。
   *   这正是 Codex 明确禁止的「给调用方覆盖安全参数的机会」。
   */
  function facade() {
    const f = services?.qzoneRuntime;
    if (f === null || typeof f !== 'object') {
      throw new Error('qzone: 缺少 qzone-runtime 能力（装配层未注入）');
    }
    if (typeof f.getRuntime !== 'function') throw new Error('qzone: qzoneRuntime.getRuntime 缺失');
    if (typeof f.startMaintenance !== 'function') throw new Error('qzone: qzoneRuntime.startMaintenance 缺失');
    if (typeof f.stopMaintenance !== 'function') throw new Error('qzone: qzoneRuntime.stopMaintenance 缺失');
    for (const key of ['recoveryIdentity', 'recoveryReady', 'readRecoveryOwnerSpace']) {
      if (typeof f[key] !== 'function') throw new Error(`qzone: qzoneRuntime.${key} 缺失`);
    }
    return f;
  }

  /**
   * Approval IPC is started only after this module has been published by the host.
   * The host keeps ownership of the shared console runtime and broker; this module
   * stores only the opaque listener lease returned by the host.
   */
  async function startApprovalIpc() {
    if (!started) return { ok: false, owned: false, reason: 'module-not-started' };
    if (approvalIpcLease !== null) return { ok: true, owned: true, already: true };
    if (approvalIpcStart !== null) {
      if (approvalIpcStart.epoch === approvalIpcEpoch) return approvalIpcStart.promise;
      return { ok: false, owned: false, reason: 'approval-ipc-start-in-progress' };
    }

    const f = services?.qzoneRuntime;
    if (f === null || typeof f !== 'object'
        || typeof f.startApprovalIpc !== 'function'
        || typeof f.stopApprovalIpc !== 'function') {
      return { ok: false, owned: false, reason: 'approval-ipc-service-unavailable' };
    }

    const epoch = approvalIpcEpoch;
    const promise = (async () => {
      try {
        const result = await f.startApprovalIpc();
        if (result === null || typeof result !== 'object') {
          return { ok: false, owned: false, reason: 'approval-ipc-invalid-result' };
        }
        if (result.owned === true) {
          if (result.lease === null || result.lease === undefined) {
            return { ok: false, owned: false, reason: 'approval-ipc-lease-missing' };
          }
          if (!started || approvalIpcEpoch !== epoch) {
            // stop() may have run while the host was creating the listener. Release
            // only the lease returned by this invocation; never touch another owner.
            try { await f.stopApprovalIpc(result.lease); } catch { /* preserve stop cleanup path */ }
            return { ok: false, owned: false, reason: 'module-stopped-during-start' };
          }
          approvalIpcLease = result.lease;
        }
        // Do not expose the opaque lease through the module API.
        return {
          ok: result.ok === true,
          owned: result.owned === true && approvalIpcLease !== null,
          ...(result.already === true ? { already: true } : {}),
          ...(typeof result.port === 'number' ? { port: result.port } : {}),
          ...(typeof result.reason === 'string' ? { reason: result.reason } : {}),
        };
      } catch {
        // Approval IPC is optional; a startup failure must not unpublish the QZone routes.
        return { ok: false, owned: false, reason: 'approval-ipc-start-threw' };
      }
    })();
    const startRecord = { epoch, promise };
    approvalIpcStart = startRecord;
    try {
      return await promise;
    } finally {
      if (approvalIpcStart === startRecord) approvalIpcStart = null;
    }
  }

  /**
   * QZone 专属 HTTP handler。
   *
   * 逐条对齐原 adapter（bridge.js:9000-9017）的四项语义：
   *   1. 非 GET => readBody()
   *   2. headers 只透传 cookie
   *   3. runtime 返回的 set-cookie 写回 res
   *   4. 任何异常统一 503 qqspace-console-unavailable
   *
   * ⚠ 鉴权前置条件不变：本 handler 由 findModuleRoute 在 :9034（早分派）或
   *   :13785（尾部兜底）调用，两者都在全局中间件（控制台令牌 :8800、
   *   agent-call 隔离 :8828）之后。所以这里的 authorizeConsole / verifyCsrf
   *   恒 true 与原实现同义 —— 它们从来不是独立的安全边界。
   */
  async function handleQzoneConsole(req, res, url, handles) {
    const sendJson = handles?.sendJson;
    const readBody = handles?.readBody;

    // ── ★ 独立 403 门禁（原 adapter :9001-9004，**不能省**）────────────────
    //
    // 这是 QZone 专栏自己的 CSRF 纵深头 + agent-call 排除检查，
    // 与全局中间件（控制台令牌 / agent-call 全局验证）是**两层不同的门禁**：
    //   · 全局通过 ≠ 允许进入本专栏
    //   · 普通 agent-call 即使全局验证通过，也必须在此前缀被拒
    //
    // 必须在**触碰 runtime / readBody 之前**判断，拒绝时不产生任何副作用。
    if (String(req.headers['x-column-request'] ?? '') !== '1'
        || req.headers['x-agent-call'] !== undefined) {
      sendJson({ ok: false, error: 'column-request-header-required' }, 403);
      return;
    }

    try {
      const runtime = await facade().getRuntime();
      let body;
      if (req.method !== 'GET') {
        // ★ fail-closed：非 GET 却没有 readBody 句柄时**不能静默跳过** ——
        //   那会让「带 body 的写请求」被当成无体请求处理，语义已不等价。
        if (typeof readBody !== 'function') {
          sendJson({ ok: false, error: 'qqspace-console-unavailable' }, 503);
          return;
        }
        body = await readBody(req);
      }
      const result = await runtime.handle({
        method: req.method,
        pathname: url.pathname,
        headers: { cookie: String(req.headers.cookie ?? '') },
        ...(body === undefined ? {} : { body }),
      });
      if (result.headers?.['set-cookie']) res.setHeader('Set-Cookie', result.headers['set-cookie']);
      sendJson(result.body, result.status);
    } catch {
      sendJson({ ok: false, error: 'qqspace-console-unavailable' }, 503);
    }
  }


  const api = {
    // The host may use this only after this API has been published by the registry.
    // Shared core policy/store/auth functions arrive as a closed dependency bundle from the host.
    createConsoleGateway(options, sharedDependencies) {
      return createQzoneConsoleGateway(options, sharedDependencies);
    },
    async start() {
      if (started) return;
      approvalIpcEpoch += 1;
      recoveryAbort?.abort();
      const pendingRecovery = activeRecoveryPass;
      if (pendingRecovery !== null) { try { await pendingRecovery; } catch {} }

      // ⚠ 所有权模型：**资源租约**，不是布尔（Codex 第 3 条最终补充）
      //
      //   「幂等并不等于取得所有权。」
      //   若 startMaintenance 在「已有 timer」时直接返回、模块仍记 owned=true，
      //   stop() 就会把**原属 bridge 的 timer** 停掉。
      //
      //   所以契约是：
      //     startMaintenance() => { owned: boolean, lease: token|null }
      //       · 已有 timer 在跑 => { owned:false, lease:null }（不拥有）
      //       · 本次新建       => { owned:true,  lease:<token> }
      //     stopMaintenance(lease)
      //       · 只有 lease 非 null、且当前 timer 仍是**同一个资源**时才释放
      //       · 已被替换 / 不是本次创建的 => 不动
      //
      //   新建中途失败由 facade 自行按资源身份回滚并保留原异常。
      try {
        // fail-closed：没有 qzone-runtime 能力就不启动（不登记任何东西）
        const runtimeFacade = facade();
        const onebot = runtimeFacade.onebot;
        if (!onebot || typeof onebot !== 'object') throw new Error('qzone: OneBot 宿主能力缺失');
        // Older hosts can still inject the contract; new hosts load it only when QZone starts.
        // Never infer a root from cwd: assembly supplies the selected absolute Basic root.
        let contract = onebot;
        if (!('isValidWriteId' in onebot) && !('buildQzoneOnebotWriteRequest' in onebot)) {
          if (typeof context?.basicRoot !== 'string' || !path.isAbsolute(context.basicRoot)) {
            throw new TypeError('qzone: basicRoot 必须是绝对路径');
          }
          contract = await import(pathToFileURL(path.join(context.basicRoot, 'src/core/qzone-onebot-write-contract.mjs')).href);
        }
        const endpoint = createQzoneOnebotEndpoint(contract);
        const handleQzoneOnebot = createQzoneOnebotRoute({
          ...onebot,
          authorizeQzoneOnebotRequest,
          validateQzoneOnebotBody: endpoint.validateQzoneOnebotBody,
          buildQzoneOnebotEnvelope,
        });
        staging.routes({ kind: 'local-token', paths: LOCAL_TOKEN_PATHS, handle: handleQzoneOnebot });

        // ① 登记专属 HTTP 路由：prefix 匹配（不设 paths 数组）
        if (staging && typeof staging.routes === 'function') {
          staging.routes({
            kind: 'console',
            prefix: CONSOLE_PREFIX,
            handle: handleQzoneConsole,
          });
        }
        // ② 登记前端资产
        if (staging && typeof staging.console === 'function') {
          staging.console({
            column: CONSOLE_COLUMN,
            sectionId: CONSOLE_COLUMN.sectionId,
            assets: [
              { path: 'section.html', file: path.join(CONSOLE_DIR, 'section.html'), type: 'text/html; charset=utf-8' },
              { path: 'panel.js', file: path.join(CONSOLE_DIR, 'panel.js'), type: 'text/javascript; charset=utf-8' },
            ],
            endpoints: [...CONSOLE_PATHS],
          });
        }
        // ③ 取 maintenance 租约（可能为 null = 已有其它所有者的 timer）
        const got = await facade().startMaintenance();
        lease = (got && typeof got === 'object' && got.owned === true) ? got.lease : null;
        started = true;
      } catch (error) {
        // 只释放**本次拥有**的租约；不误停 bridge 或其它所有者的 timer
        if (lease !== null) {
          try { await facade().stopMaintenance(lease); } catch { /* 不掩盖原始错误 */ }
        }
        throw error;
      }
    },

    startOpportunity() {
      if (!started) return { ok: true, skipped: true, reason: 'module-unavailable' };
      return opportunity.start();
    },
    stopOpportunity() { return opportunity.stop(); },
    runOpportunityOnce() {
      if (!started) return Promise.resolve({ ok: true, skipped: true, reason: 'module-not-running' });
      return opportunity.runOnce();
    },
    // Diagnostics are read-only and cannot start or dispatch work.
    opportunityDiagnostics: Object.freeze({
      timer: opportunity.timer, stopped: opportunity.stopped,
      readInterval: opportunity.inspectInterval, describe: opportunity.describe,
    }),

    // The host calls this after registry publication. Keeping it separate from
    // start() avoids opening a listener while staged routes are still unpublished.
    startApprovalIpc,

    async runAuditExportPass() {
      if (!started) return { skipped: 'module-not-started' };
      return runAuditExportPass();
    },

    async runRecoveryProbePass() {
      if (!started) return { status: 'module-not-started' };
      if (activeRecoveryPass !== null) return activeRecoveryPass;
      const controller = new AbortController();
      recoveryAbort = controller;
      const pending = Promise.resolve(runRecoveryPass(controller.signal));
      activeRecoveryPass = pending;
      try { return await pending; }
      finally { if (activeRecoveryPass === pending) { activeRecoveryPass = null; recoveryAbort = null; } }
    },

    async runOwnerNoticePass() {
      if (!started) return { skipped: 'module-not-started' };
      if (activeNoticePass !== null) return activeNoticePass;
      const pending = Promise.resolve(runOwnerNoticePass());
      activeNoticePass = pending;
      try { return await pending; }
      finally { if (activeNoticePass === pending) activeNoticePass = null; }
    },

    async stop() {
      if (!started) return;   // 幂等：未启动 / 重复调用都不做事
      started = false;
      await opportunity.stop();
      approvalIpcEpoch += 1;
      recoveryAbort?.abort();
      const pendingRecovery = activeRecoveryPass;
      if (pendingRecovery !== null) { try { await pendingRecovery; } catch {} }

      // A claimed notice must finish (including its durable receipt outcome) before
      // module shutdown returns. dispatchNotice's existing timeout maps uncertainty
      // to unknown; this wait never retries an ambiguous send.
      const pendingNoticePass = activeNoticePass;
      if (pendingNoticePass !== null) {
        try { await pendingNoticePass; } catch { /* consumer resolves delivery uncertainty */ }
      }

      // Wait for an in-flight listener creation. Its completion path observes the
      // changed epoch and releases only the lease it created before this stop ends.
      const pendingApprovalStart = approvalIpcStart?.promise;
      if (pendingApprovalStart !== null && pendingApprovalStart !== undefined) {
        try { await pendingApprovalStart; } catch { /* startApprovalIpc normally resolves fail-soft */ }
      }

      // Stop the module-owned listener first. The host service closes only the
      // listener represented by this lease; the shared broker/runtime stays open.
      if (approvalIpcLease !== null) {
        const mine = approvalIpcLease;
        approvalIpcLease = null;
        const f = services?.qzoneRuntime;
        if (f !== null && typeof f === 'object' && typeof f.stopApprovalIpc === 'function') {
          try { await f.stopApprovalIpc(mine); } catch { /* do not block maintenance cleanup */ }
        }
      }

      // lease === null means this module did not create the maintenance timer.
      if (lease !== null) {
        const mine = lease;
        lease = null;
        try { await facade().stopMaintenance(mine); } catch { /* 忽略 */ }
      }
    },
  };
  Object.defineProperty(api, 'createConsoleGateway', { writable: false, configurable: false });
  return api;
}

export default { manifest, create, CONSOLE_COLUMN, CONSOLE_PATHS, CONSOLE_PREFIX };
