import path from 'node:path';

/**
 * 小黑盒控制台专栏：8 个端点的 HTTP 处理。
 *
 * 契约来源：src/bridge.js 的 /api/console/xiaoheihe-column/ 前缀块（当前约 9218-9525 行），
 * 逐分支搬运，不改语义。行号会随工作副本变动，**以 grep 锚点为准**：
 *   grep -n "subPath === '/auth/status'"        src/bridge.js
 *   grep -n "subPath === '/auth/setup'"         src/bridge.js
 *   grep -n "subPath === '/auth/verify'"        src/bridge.js
 *   grep -n "subPath === '/auth/logout'"        src/bridge.js
 *   grep -n "subPath === '/auth/forgot-reset'"  src/bridge.js
 *   grep -n "subPath === '/settings'"           src/bridge.js
 *   grep -n "subPath === '/settings/apply'"     src/bridge.js
 *   grep -n "subPath === '/audit'"              src/bridge.js
 *
 * ── 为什么是 8 条 exact 路径，而不是一个 prefix ──────────────────────────
 *   findModuleRoute()（bridge.js 约 296 行）先看 route.paths：
 *     if (Array.isArray(route.paths)) { if (route.paths.includes(target)) return route; }
 *     else if (typeof route.prefix === 'string' && target.startsWith(route.prefix)) { ... }
 *   一旦给了 paths 数组，prefix 分支**永远不会执行**；而 paths: [] + prefix 又永远
 *   includes() 不到东西 ⇒ 永久不匹配。所以只能 8 条 exact。
 *
 * ── 鉴权边界（本模块不实现任何鉴权）────────────────────────────────────
 *   控制台传输令牌 / CSRF / agent-token 隔离三道关全在基础全局中间件里，且**早于**
 *   模块路由分派。本模块只保留原有的 x-column-request: 1 —— 源码注释明确它
 *   「不是鉴权，只是 CSRF 纵深，缺了只是 400」。
 *
 * ── 响应契约（R8 t19 修正，**不得回退**）─────────────────────────────────
 *   `handle()` 一旦被基础分派调用，**必须在返回前写出响应**。
 *   理由：基础有**两条**分派路径，其中早期分派（bridge.js 的 `findModuleRoute` +
 *   `await handle(...); return;`）是**无条件 return** —— handler 不响应就再没有人响应，
 *   请求会挂到客户端超时。晚期分派后面还有 404 兜底，所以这个缺陷只在早期分派下暴露。
 *   因此「交回基础 404」这种写法在本模块**不成立**：
 *     · 路径不在 8 条之内      → 自己发 404 not-found
 *     · 方法不匹配             → 自己发 404 not-found（状态码与基础内联块一致，**刻意不改 405**）
 *     · switch 的 default 兜底 → 自己发 404 not-found（理论上不可达，但兜底也必须发）
 *   `sendJson` 由基础逐请求注入；本模块从不直接 `res.end()`。
 */

/** 专栏前缀（只用于拼路径与文档，**不**用于路由匹配）。 */
export const COLUMN_PREFIX = '/api/console/xiaoheihe-column';

/** 8 条**精确**路径（顺序与源码一致）。 */
export const CONSOLE_PATHS = Object.freeze([
  COLUMN_PREFIX + '/auth/status',
  COLUMN_PREFIX + '/auth/setup',
  COLUMN_PREFIX + '/auth/verify',
  COLUMN_PREFIX + '/auth/logout',
  COLUMN_PREFIX + '/auth/forgot-reset',
  COLUMN_PREFIX + '/settings',
  COLUMN_PREFIX + '/settings/apply',
  COLUMN_PREFIX + '/audit',
]);

/** 路径 → 允许的方法。GET 的三条不读请求体；其余五条读。 */
const METHOD_OF = Object.freeze({
  [COLUMN_PREFIX + '/auth/status']: 'GET',
  [COLUMN_PREFIX + '/auth/setup']: 'POST',
  [COLUMN_PREFIX + '/auth/verify']: 'POST',
  [COLUMN_PREFIX + '/auth/logout']: 'POST',
  [COLUMN_PREFIX + '/auth/forgot-reset']: 'POST',
  [COLUMN_PREFIX + '/settings']: 'GET',
  [COLUMN_PREFIX + '/settings/apply']: 'POST',
  [COLUMN_PREFIX + '/audit']: 'GET',
});

/** 该路径是否属于本模块（诊断用；不参与分派）。 */
export function isConsolePath(pathname) {
  return Object.prototype.hasOwnProperty.call(METHOD_OF, pathname);
}

/** /audit 的字段白名单（7 项，顺序即输出顺序）。 */
export const AUDIT_FIELD_WHITELIST = Object.freeze([
  'at', 'platform', 'action', 'result', 'reason', 'opId', 'operator',
]);

/** limit 合法区间：整数 1..200，否则 50（源码同款）。 */
export const AUDIT_LIMIT_DEFAULT = 50;
export const AUDIT_LIMIT_MAX = 200;

/** 审计日期固定按北京时区取（源码 Asia/Shanghai）。 */
export const AUDIT_TIMEZONE = 'Asia/Shanghai';

/** 与源码同义（不 import 基础实现，避免反向依赖）。 */
function isPlainObjectLike(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const AUDIT_FILE_PREFIX = 'background-patrol-audit-';

/**
 * 构造 8 个端点的处理器。
 *
 * @param {object} p
 * @param {object} p.columnSession  ctx.services.columnSession（会话读侧 6 件，基础注入）
 * @param {object} p.columnAuth     src/core/console-column-auth.mjs 的**同一实例**
 * @param {object} p.columnSettings src/core/xiaoheihe-console-settings.mjs 的**同一实例**
 * @param {object} p.host           宿主闭包侧能力（见 index.mjs 的 REQUIRED_HOST_SERVICES）
 * @param {string} p.stateDir       基础状态根（绝对路径）
 * @param {object} p.fs             需要 readFileSync / writeFileSync / renameSync / unlinkSync / mkdirSync
 * @param {(m: string) => void} [p.log]
 * @returns {{ handle: (req, res, url, handles) => Promise<void> }}
 */
export function createColumnRoutes({ columnSession, columnAuth, columnSettings, host, stateDir, fs, log = () => {} }) {
  // ── 依赖逐项校验：缺什么报什么，不兜底（兜底会让模块假 ready）──────────
  const groups = {
    columnSession: { v: columnSession, names: ['sessionFromRequest', 'sessionTokenFromRequest', 'sessionCookie', 'clearSessionCookie', 'operatorCode', 'audit'] },
    columnAuth: { v: columnAuth, names: ['getAuthStatus', 'setPassword', 'verifyPassword', 'forgotResetPassword', 'revokeSession'] },
    columnSettings: { v: columnSettings, names: ['normalizeSettings', 'saveSettings'] },
    host: { v: host, names: ['agentPaused', 'consoleToken', 'ensureSettings', 'replaceSettingsSnapshot', 'recordAudit', 'getAuditDir', 'patrol'] },
    fs: { v: fs, names: ['readFileSync', 'writeFileSync', 'renameSync', 'unlinkSync', 'mkdirSync'] },
  };
  const problems = [];
  for (const [label, g] of Object.entries(groups)) {
    if (g.v === null || typeof g.v !== 'object') { problems.push(label + '（缺失）'); continue; }
    for (const n of g.names) {
      // patrol 是**子对象**（内嵌 6 个方法），其余全是函数。
      if (n === 'patrol') {
        if (g.v.patrol === null || typeof g.v.patrol !== 'object') problems.push(label + '.patrol（缺失）');
        continue;
      }
      if (typeof g.v[n] !== 'function') problems.push(label + '.' + n + '（期望 function，实际 ' + typeof g.v[n] + '）');
    }
  }
  if (typeof stateDir !== 'string' || stateDir === '') problems.push('stateDir（缺失）');
  if (problems.length > 0) {
    throw new Error('xiaoheihe: createColumnRoutes 依赖不完整（' + problems.length + ' 项）：' + problems.join('; '));
  }

  const settingsPath = path.join(stateDir, columnSettings.XHH_CONSOLE_SETTINGS_RELATIVE_PATH.replace(/^state[\\/]/, ''));
  const quotaMax = columnSettings.XHH_CONSOLE_QUOTA_MAX;

  /** 与源码同款：readBody() 抛的 error 带 statusCode，原样映射成 invalid-body + 该状态码。 */
  async function readColumnBody(readBody) {
    try {
      return { ok: true, value: await readBody() };
    } catch (error) {
      return { ok: false, status: error?.statusCode ?? 400 };
    }
  }

  /** 密码字段只认字符串（源码 columnPasswordOf 同款）。 */
  const passwordOf = (body) => (typeof body?.password === 'string' ? body.password : null);

  /** Only called after session authorization; the host owns the writer directory. */
  const auditPathOf = (day) => path.join(host.getAuditDir(), AUDIT_FILE_PREFIX + day + '.jsonl');

  return {
    auditPathOf,

    /**
     * 统一入口。
     *
     * @param {object} req 真实 IncomingMessage（只读 method / headers）
     * @param {object} res 真实 ServerResponse（**只有这里能 setHeader**）
     * @param {URL} url
     * @param {{ sendJson: Function, readBody: Function }} handles 基础逐请求注入
     */
    async handle(req, res, url, handles) {
      const sendJson = handles?.sendJson;
      const readBody = handles?.readBody;
      if (typeof sendJson !== 'function' || typeof readBody !== 'function') {
        throw new Error('xiaoheihe: 基础未注入 sendJson / readBody（路由分派协议不完整）');
      }

      // ① CSRF 纵深头（源码同款，缺了 400，**不是**鉴权）。
      if (String(req.headers['x-column-request'] ?? '') !== '1') {
        sendJson({ ok: false, error: 'column-request-header-required' }, 400);
        return;
      }

      // ② 一次请求只取一次 now。
      const now = Date.now();

      const pathname = url.pathname;
      const expectedMethod = METHOD_OF[pathname];
      // ⚠️ 这两条**必须自己发响应**，不能像早期版本那样静默 `return`。
      //
      // 旧写法（R8 t14 审计 R-2 实证）写的是「交回基础 404」——那句话只在**晚期分派**下成立：
      //   晚期分派：bridge.js 尾部 `await moduleRoute.handle(...); return;` 之后还有
      //            `sendJson 404` 兜底，所以 handler 不响应时基础会补一个 404。
      //   早期分派：bridge.js:9320-9324 `const earlyRoute = findModuleRoute(...);
      //            if (earlyRoute !== null) { await earlyRoute.handle(...); return; }`
      //            —— **无条件 return**，后面不会再有人写响应。
      // 于是「方法写错的请求」会一直挂到客户端超时（实测：POST 打 GET-only 的 /auth/status
      // → 2 秒内无任何响应）。这是 t38 引入早期分派后的**真实回归**，不是理论风险。
      //
      // 现在两种分派下的行为统一：本模块认领的路径永远自己给出确定响应。
      //   · 路径不在 8 条之内：404 not-found（与基础「未认领 ⇒ 404」同文案）
      //   · 方法不匹配：404 not-found（与基础内联块 bridge.js:9634 **同状态码同文案**）
      // 状态码刻意不变：本次只修「挂起」，不夹带语义变更。
      if (expectedMethod === undefined) {
        sendJson({ ok: false, error: 'not-found' }, 404);
        return;
      }
      if (req.method !== expectedMethod) {
        // ⚠️ 这里刻意用 **404 而不是 405**，理由不是"404 更对"，是**保持可观测行为不变**：
        //   · 基础内联块（bridge.js:9634）对同一条路径的方法不匹配就回
        //     `{ ok:false, error:'not-found' }` 404；
        //   · 同级模块 Tieba（routes.mjs:42）也是 `{ ok:false, error:'not found' }` 404。
        // 本任务的目标只有「消除挂起」，不该顺手改状态码 —— 那会让 t17 删内联块之后
        // 出现一次与模块化无关的语义漂移。405 是更准确的语义，但应当作为**独立议题**
        // 决定（见报告 §4.3「被否决的 405 方案」），不夹带在这次修复里。
        sendJson({ ok: false, error: 'not-found' }, 404);
        return;
      }

      // ③ 门槛：两处暂停**分开上报**，但准入只看 socialV2（用户 m30623 口径）。
      //    服务端现算，绝不读请求体。
      const agentPaused = host.agentPaused();

      switch (pathname) {
        // ── GET /auth/status ── 无专栏会话门禁（纯读）────────────────────
        case COLUMN_PREFIX + '/auth/status': {
          const auth = columnAuth.getAuthStatus({ stateDir, now });
          const session = columnSession.sessionFromRequest(req, now);
          sendJson({
            ok: true,
            state: auth.state,
            lockedSeconds: auth.lockedSeconds,
            failedAttempts: auth.failedAttempts,
            agentPaused,
            session: {
              valid: session.ok === true,
              // 有效会话回报有限的到期时刻；无效给 null。
              expiresAt: session.ok === true && Number.isFinite(session.expiresAt) ? session.expiresAt : null,
            },
          });
          return;
        }

        // ── POST /auth/setup ── 首设密码 + 立即签发会话 ──────────────────
        case COLUMN_PREFIX + '/auth/setup': {
          const body = await readColumnBody(readBody);
          if (!body.ok) { sendJson({ ok: false, error: 'invalid-body' }, body.status); return; }
          const password = passwordOf(body.value);
          // 缺 password / 非字符串 ⇒ 400，且不计入失败次数（防灌水锁死）。
          if (password === null) { sendJson({ ok: false, error: 'password-required' }, 400); return; }
          const result = columnAuth.setPassword({
            stateDir,
            password,
            consoleToken: host.consoleToken(),
            agentPaused: agentPaused.socialV2,
            now,
          });
          if (result.ok === true) {
            columnSession.audit('column.password.set');
            // 首设成功后立即用同一密码签发会话（用户已在本请求里证明知道密码）。
            const issued = columnAuth.verifyPassword({ stateDir, password, now });
            if (issued.ok === true) res.setHeader('Set-Cookie', columnSession.sessionCookie(issued.sessionToken));
            sendJson({ ok: true });
            return;
          }
          if (result.reason === 'agent-not-paused') {
            sendJson({ ok: false, reason: 'agent-not-paused', agentPaused }, 409);
            return;
          }
          if (result.reason === 'persist-failed') {
            sendJson({ ok: false, reason: 'persist-failed' }, 500);
            return;
          }
          sendJson(
            { ok: false, reason: result.reason ?? 'setup-failed' },
            result.reason === 'already-set' || result.reason === 'state-untrusted' ? 409 : 400,
          );
          return;
        }

        // ── POST /auth/verify ── locked(423) / wrong-password(400) ────────
        case COLUMN_PREFIX + '/auth/verify': {
          const body = await readColumnBody(readBody);
          if (!body.ok) { sendJson({ ok: false, error: 'invalid-body' }, body.status); return; }
          const password = passwordOf(body.value);
          if (password === null) { sendJson({ ok: false, error: 'password-required' }, 400); return; }
          const result = columnAuth.verifyPassword({ stateDir, password, now });
          if (result.ok === true) {
            columnSession.audit('column.password.verify');
            res.setHeader('Set-Cookie', columnSession.sessionCookie(result.sessionToken));
            sendJson({ ok: true, expiresAt: result.expiresAt ?? null });
            return;
          }
          if (result.reason === 'locked') {
            sendJson({ ok: false, reason: 'locked', lockedSeconds: result.lockedSeconds ?? 0, failedAttempts: result.failedAttempts ?? 0 }, 423);
            return;
          }
          if (result.reason === 'wrong-password') {
            columnSession.audit('column.password.verify-failed');
            sendJson({ ok: false, reason: 'wrong-password', failedAttempts: result.failedAttempts ?? 0, lockedSeconds: result.lockedSeconds ?? 0 }, 400);
            return;
          }
          if (result.reason === 'persist-failed') {
            sendJson({ ok: false, reason: 'persist-failed' }, 500);
            return;
          }
          sendJson({ ok: false, reason: result.reason ?? 'verify-failed' }, result.reason === 'unset' || result.reason === 'untrusted' ? 409 : 400);
          return;
        }

        // ── POST /auth/logout ── **不读请求体**；有 token 才 revoke ───────
        case COLUMN_PREFIX + '/auth/logout': {
          const token = columnSession.sessionTokenFromRequest(req);
          if (token !== '') columnAuth.revokeSession(token);
          columnSession.audit('column.session-revoked');
          res.setHeader('Set-Cookie', columnSession.clearSessionCookie());
          sendJson({ ok: true });
          return;
        }

        // ── POST /auth/forgot-reset ── 门槛同 setup；成功废全部会话 ───────
        case COLUMN_PREFIX + '/auth/forgot-reset': {
          const body = await readColumnBody(readBody);
          if (!body.ok) { sendJson({ ok: false, error: 'invalid-body' }, body.status); return; }
          const password = passwordOf(body.value);
          if (password === null) { sendJson({ ok: false, error: 'password-required' }, 400); return; }
          const result = columnAuth.forgotResetPassword({
            stateDir,
            password,
            consoleToken: host.consoleToken(),
            agentPaused: agentPaused.socialV2,
            now,
          });
          if (result.ok === true) {
            columnSession.audit('column.password.forgot-reset');
            res.setHeader('Set-Cookie', columnSession.clearSessionCookie());
            sendJson({ ok: true });
            return;
          }
          if (result.reason === 'agent-not-paused') {
            sendJson({ ok: false, reason: 'agent-not-paused', agentPaused }, 409);
            return;
          }
          if (result.reason === 'persist-failed') {
            sendJson({ ok: false, reason: 'persist-failed' }, 500);
            return;
          }
          sendJson({ ok: false, reason: result.reason ?? 'forgot-reset-failed' }, 400);
          return;
        }

        // ── GET /settings ── 先过会话门禁再读配置 ────────────────────────
        case COLUMN_PREFIX + '/settings': {
          const session = columnSession.sessionFromRequest(req, now);
          if (session.ok !== true) {
            sendJson({ ok: false, error: 'column-session-required' }, 403);
            return;
          }
          const settings = host.ensureSettings();
          let controllerStatus = null;
          try {
            controllerStatus = await host.patrol.controllerStatus();
          } catch {
            controllerStatus = null;
          }
          const degradeView = host.patrol.degradeView();
          sendJson({
            ok: true,
            settings,
            quotaMax,
            patrol: host.patrol.statusView(),
            controller: controllerStatus,
            degrade: degradeView === null ? null : {
              level: degradeView.level ?? null,
              trigger: degradeView.trigger ?? null,
              failClosed: degradeView.failClosed === true,
            },
          });
          return;
        }

        // ── POST /settings/apply ─────────────────────────────────────────
        // 顺序**固定**：保存配置 → 下发额度 → 逐条重置/恢复。
        // 一步失败立即停止（**不重试、不回滚**），把已完成步骤逐步返回。
        case COLUMN_PREFIX + '/settings/apply': {
          const session = columnSession.sessionFromRequest(req, now);
          if (session.ok !== true) {
            sendJson({ ok: false, error: 'column-session-required' }, 403);
            return;
          }
          const body = await readColumnBody(readBody);
          if (!body.ok) { sendJson({ ok: false, error: 'invalid-body' }, body.status); return; }
          const payload = isPlainObjectLike(body.value) === true ? body.value : {};
          const normalized = columnSettings.normalizeSettings(payload.settings);
          if (normalized.ok !== true) {
            sendJson({ ok: false, step: 'validate', error: normalized.reason ?? 'invalid-settings', field: normalized.field ?? null }, 400);
            return;
          }
          const operator = columnSession.operatorCode(session.sessionId);
          const saved = columnSettings.saveSettings({ filePath: settingsPath, fs }, normalized.settings);
          if (saved.ok !== true) {
            sendJson({ ok: false, step: 'save-settings', error: saved.reason ?? 'settings-persist-failed' }, 500);
            return;
          }
          // 内存快照必须与磁盘一致：先整体替换，再下发额度（api 门禁读的就是这个快照）。
          // 这一步只能由宿主完成 —— 快照是 bridge 的闭包变量。
          host.replaceSettingsSnapshot(normalized.settings);
          const steps = [{ type: 'save-settings', ok: true, reason: null }];
          let failed = null;
          let quotaResult;
          try {
            quotaResult = await host.patrol.applyConsoleSettings();
          } catch (error) {
            quotaResult = { ok: false, reason: 'apply-threw:' + (error?.message ?? 'unknown') };
          }
          steps.push({ type: 'apply-quota', ok: quotaResult?.ok === true, reason: quotaResult?.reason ?? null });
          if (quotaResult?.ok !== true) failed = 'apply-quota';
          const actions = Array.isArray(payload.actions) ? payload.actions : [];
          if (failed === null) {
            for (const action of actions) {
              const type = isPlainObjectLike(action) === true ? action.type : null;
              const scope = isPlainObjectLike(action) === true ? action.scope : null;
              let result;
              if (type === 'reset') {
                result = await host.patrol.resetDailyCounts(typeof scope === 'string' ? scope : 'all');
              } else if (type === 'recover') {
                result = await host.patrol.recoverColumnScope(typeof scope === 'string' ? scope : 'access');
              } else {
                result = { ok: false, reason: 'invalid-action' };
              }
              const step = { type: type ?? 'unknown', scope: scope ?? null, ok: result?.ok === true, reason: result?.reason ?? null };
              if (type === 'recover') step.wasPaused = result?.wasPaused === true;
              steps.push(step);
              if (result?.ok !== true) { failed = (type ?? 'unknown') + ':' + (result?.reason ?? 'failed'); break; }
            }
          }
          columnSession.audit(failed === null ? 'column.settings.apply' : 'column.settings.apply-failed');
          // 逐步骤各记一行（能看出「哪一步失败」），最后再记一行总结果。
          for (const step of steps) {
            host.recordAudit(
              'console-step-' + (typeof step.type === 'string' ? step.type.replace(/[^a-z0-9-]/gu, '-') : 'unknown'),
              'write',
              step.ok === true ? 'success' : 'failure',
              operator === null ? null : { operator },
              'console',
            );
          }
          host.recordAudit(
            failed === null ? 'console-settings-apply' : 'console-settings-apply-failed',
            'write',
            failed === null ? 'success' : 'failure',
            operator === null ? null : { operator },
            'console',
          );
          let controllerStatus = null;
          try {
            controllerStatus = await host.patrol.controllerStatus();
          } catch {
            controllerStatus = null;
          }
          sendJson({
            ok: failed === null,
            steps,
            failed,
            settings: normalized.settings,
            controller: controllerStatus,
          }, failed === null ? 200 : 500);
          return;
        }

        // ── GET /audit ──────────────────────────────────────────────────
        // 6 条硬行为必须原样保留：
        //   ① 会话门禁先于读文件    ② 北京日期 Asia/Shanghai
        //   ③ limit 整数 1..200 否则 50   ④ 只输出 7 字段白名单
        //   ⑤ 文件不可读 ⇒ entries=[] 且 ok:true   ⑥ 只读最后 limit 行
        case COLUMN_PREFIX + '/audit': {
          // ① 门禁必须在**任何**文件访问之前：被拒时不得泄漏任何审计内容。
          const session = columnSession.sessionFromRequest(req, now);
          if (session.ok !== true) {
            sendJson({ ok: false, error: 'column-session-required' }, 403);
            return;
          }
          // ③ Number(null) === 0 ⇒ 落回默认；NaN / 越界同样回落。
          const rawLimit = Number(url.searchParams.get('limit'));
          const limit = Number.isInteger(rawLimit) && rawLimit > 0 && rawLimit <= AUDIT_LIMIT_MAX
            ? rawLimit
            : AUDIT_LIMIT_DEFAULT;
          // ② 日期一律按北京时间取（sv-SE 的 yyyy-MM-dd 形态）。
          const day = new Date().toLocaleDateString('sv-SE', { timeZone: AUDIT_TIMEZONE });
          let entries = [];
          try {
            // ⑤⑥ 读失败 ⇒ entries 保持 []，最后仍回 ok:true。
            const lines = fs.readFileSync(auditPathOf(day), 'utf8')
              .trim()
              .split(String.fromCharCode(10))
              .filter((line) => line !== '');
            // ⑥ 只取**最后** limit 行。
            entries = lines.slice(-limit).map((line) => {
              try {
                const row = JSON.parse(line);
                // ④ 白名单：只输出 7 个字段，缺失或类型不符一律 null。
                return {
                  at: typeof row.at === 'number' ? row.at : null,
                  platform: typeof row.platform === 'string' ? row.platform : null,
                  action: typeof row.action === 'string' ? row.action : null,
                  result: typeof row.result === 'string' ? row.result : null,
                  reason: typeof row.reason === 'string' ? row.reason : null,
                  opId: typeof row.opId === 'string' ? row.opId : null,
                  operator: typeof row.operator === 'string' ? row.operator : null,
                };
              } catch {
                return null;
              }
            }).filter((row) => row !== null);
          } catch {
            entries = [];
          }
          sendJson({ ok: true, day, entries });
          return;
        }

        default:
          // 理论上不可达：METHOD_OF 有键 ⇒ 上面的校验已保证 method 正确，
          // 而 switch 的 case 与 METHOD_OF 的键一一对应（见 ROUTE_TABLE）。
          // 但只要它「可能不响应」，在早期分派下就是挂起 —— 所以兜底也必须发响应。
          sendJson({ ok: false, error: 'not-found' }, 404);
          return;
      }
    },
  };
}

/** 诊断用：8 条路径与各自允许的方法。 */
export const ROUTE_TABLE = Object.freeze(
  CONSOLE_PATHS.map((p) => Object.freeze({ path: p, method: METHOD_OF[p] })),
);
