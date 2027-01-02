/**
 * 日记 HTTP 路由（模块侧实现）。
 *
 * 这里放的是**业务处理**，不是装配。所有宿主能力由 ctx.services 注入（窄接口）：
 *   sendJson(body, status)           基础的回包
 *   readBody()                       基础的请求体读取（上限由基础中性常量控制）
 *   agentTokenOk(key, token)         会话令牌校验（基础）
 *   v2SessionAllowed(key)            当前模式准入（基础）
 *   v2ToolEnabled(name)              工具开关（基础）
 *   isConsoleAdminRequestV2(req)     控制台管理员判定（基础）
 *   logger(message)                  日志
 *
 * 鉴权次序**刻意保留原有差异**（不得"改对称"）：
 *   · agent 侧 4 个端点：先 readBody 再校验 token —— 校验需要 body.key，结构上依赖 body。
 *   · console 侧 7 个端点：先判 isConsoleAdminRequestV2 再 readBody —— 被拒零副作用。
 */

/** 控制台回显用的相对路径（真实绝对路径只留在服务端），与旧桥接一致。 */
export const CONFIG_RELATIVE_PATH = 'state/diary-config.json';

/** 模块路由的稳定前缀，供基础侧快速短路。 */
export const AGENT_PREFIX = '/api/socialV2/diary/';
export const CONSOLE_PATHS = Object.freeze([
  '/api/diary/status', '/api/diary/config', '/api/diary/reset-usage',
  '/api/diary/backups', '/api/diary/restore', '/api/diary/cleanup', '/api/diary/audit'
]);

export function isDiaryAgentPath(pathname) {
  return typeof pathname === 'string' && pathname.startsWith(AGENT_PREFIX);
}

export function isDiaryConsolePath(pathname) {
  return CONSOLE_PATHS.includes(pathname);
}

/**
 * 创建路由处理器集合。
 * @param {object} deps { service, services, log }
 * @returns {{ handleAgent: Function, handleConsole: Function }}
 */
export function createDiaryRoutes(deps) {
  const { service, services } = deps;
  const log = deps.log ?? (() => {});

  const { agentTokenOk, v2SessionAllowed, v2ToolEnabled, isConsoleAdminRequestV2 } = services;
  // sendJson / readBody 由基础层**逐请求**注入（见 handleAgent/handleConsole 的第四参数），
  // 不在这里捕获全局句柄，避免跨请求串用。

  /** agent 侧鉴权（与既有 v2 工具端点同口径，但**无条件**要求 token）。 */
  function agentGate(gateKey, gateToken, gateOp) {
    if (!gateKey) return { status: 400, body: { ok: false, code: 'bad-key', error: 'key 不能为空' } };
    if (!gateToken) return { status: 401, body: { ok: false, code: 'missing-agent-token', error: 'x-agent-token 不能为空' } };
    if (!agentTokenOk(gateKey, gateToken)) return { status: 403, body: { ok: false, code: 'bad-agent-token', error: 'agent token 无效' } };
    if (!v2SessionAllowed(gateKey)) return { status: 403, body: { ok: false, code: 'not-allowlisted', error: '目标不在当前模式允许范围内' } };
    if (!v2ToolEnabled('diary')) return { status: 403, body: { ok: false, code: 'diary-disabled', error: '工具未启用：qq_diary' } };
    // 配置每次重读：控制台一关，下一次调用立刻 403（既有语义，不是新增）。
    const conf = service.readConfig().config;
    if (conf.enabled === false) {
      return { status: 403, body: { ok: false, code: 'diary-disabled', error: '鱼缸日记已在控制台关闭（state/diary-config.json）' } };
    }
    if (gateOp && conf.tools?.[gateOp] === false) {
      return { status: 403, body: { ok: false, code: 'diary-disabled', error: `日记工具 ${gateOp} 已在控制台关闭` } };
    }
    return null;
  }

  /** 读 body，失败时回稳定 code（413 必须带 body-too-large）。句柄由调用方逐请求传入。 */
  async function readBodyOrReply(handles) {
    const { sendJson, readBody } = handles;
    try {
      return { ok: true, value: await readBody() };
    } catch (error) {
      sendJson({
        ok: false,
        code: typeof error?.code === 'string' ? error.code : 'bad-body',
        error: String(error?.message ?? error)
      }, Number(error?.statusCode) || 400);
      return { ok: false };
    }
  }

  /** agent 侧：POST /api/socialV2/diary/{read,write,edit,delete} */
  async function handleAgent(req, res, url, handles = {}) {
    const { sendJson, readBody } = handles;
    if (req.method !== 'POST') {
      sendJson({ ok: false, code: 'method-not-allowed', error: '日记端点只接受 POST' }, 405);
      return;
    }
    const read = await readBodyOrReply(handles);
    if (!read.ok) return;
    const body = read.value ?? {};

    const diaryKey = String(body.key ?? '').trim();
    const diaryOp = url.pathname.slice(AGENT_PREFIX.length);
    const gate = agentGate(diaryKey, req.headers['x-agent-token'], diaryOp === 'search' ? 'read' : diaryOp);
    if (gate) { sendJson(gate.body, gate.status); return; }

    try {
      const store = service.buildStore();

      if (url.pathname === `${AGENT_PREFIX}search`) {
        const rawQuery = String(body.query ?? '').trim();
        if (!rawQuery) {
          sendJson({ ok: false, code: 'bad-query', error: 'query 不能为空' }, 400);
          return;
        }
        const terms = rawQuery.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
        const matchAll = body.matchAll === true;
        const limit = Math.max(1, Math.min(20, Number.isInteger(Number(body.limit)) ? Number(body.limit) : 8));
        const ctxLines = Math.max(0, Math.min(3, Number.isInteger(Number(body.contextLines)) ? Number(body.contextLines) : 1));
        const whichParam = String(body.which || 'notebook').trim();
        const targets = whichParam === 'both' ? ['notebook', 'privy'] : [service.diaryWhichOf(whichParam)];

        const hits = [];
        let totalChars = 0;
        const MAX_CHARS = 6000;
        for (const targetWhich of targets) {
          let fullText = '';
          let offset = 0;
          for (let pageIdx = 0; pageIdx < 64; pageIdx++) {
            const p = store.read(targetWhich, { offset, maxLines: 500, maxBytes: 65536 });
            if (p.text) fullText += (fullText && !fullText.endsWith('\n') ? '\n' : '') + p.text;
            if (!p.hasMore || !p.nextOffset || p.nextOffset <= offset) break;
            offset = p.nextOffset;
          }
          if (!fullText) continue;
          const lines = fullText.split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            const lower = lines[i].toLowerCase();
            const matched = matchAll
              ? terms.every((t) => lower.includes(t))
              : terms.some((t) => lower.includes(t));
            if (!matched) continue;
            const start = Math.max(0, i - ctxLines);
            const end = Math.min(lines.length - 1, i + ctxLines);
            const snippet = lines.slice(start, end + 1).join('\n').slice(0, 500);
            if (totalChars + snippet.length > MAX_CHARS) break;
            totalChars += snippet.length;
            hits.push({
              which: targetWhich,
              line: i + 1,
              startLine: start + 1,
              endLine: end + 1,
              snippet
            });
            if (hits.length >= limit) break;
          }
          if (hits.length >= limit || totalChars >= MAX_CHARS) break;
        }
        sendJson({
          ok: true,
          query: rawQuery,
          which: whichParam,
          count: hits.length,
          hits
        });
        return;
      }

      const which = service.diaryWhichOf(body.which);

      if (url.pathname === `${AGENT_PREFIX}read`) {
        const pageOptions = {};
        if (body.offset !== undefined) pageOptions.offset = body.offset;
        if (body.maxLines !== undefined) pageOptions.maxLines = body.maxLines;
        if (body.maxBytes !== undefined) pageOptions.maxBytes = body.maxBytes;
        // afterLine 传 undefined/null 都是「没指定」（等价 offset 分页首页）——
        // 这是旧桥接的既有语义，不能因为「不是 undefined」就当成非法行号去 400。
        const page = body.afterLine === undefined || body.afterLine === null
          ? store.read(which, pageOptions)
          : service.diaryReadFromLine(store, which, body.afterLine, pageOptions);
        sendJson({ ok: true, which, ...page });
        return;
      }

      if (url.pathname === `${AGENT_PREFIX}write`) {
        // 与旧桥接逐字同口径：缺 text / 非法 mode 都是显式 400，不静默兜底成空串或覆盖。
        if (typeof body.text !== 'string') throw service.diaryEndpointError('bad-text', 'text 必须是字符串');
        const mode = body.mode === undefined || body.mode === null ? 'overwrite' : String(body.mode);
        const result = store.write(which, body.text, {
          mode,
          ...(typeof body.sha256 === 'string' ? { expectSha256: body.sha256 } : {})
        });
        sendJson({
          ok: true, which, mode,
          bytes: result.bytes, sha256: result.sha256, lineCount: result.lineCount,
          backupId: result.backupId ?? null
        });
        return;
      }

      if (url.pathname === `${AGENT_PREFIX}edit`) {
        const edits = service.diaryCollectEdits(body);
        const result = store.edit(which, {
          edits,
          ...(typeof body.sha256 === 'string' ? { sha256: body.sha256 } : {})
        });
        sendJson({
          ok: true, which,
          bytes: result.bytes, sha256: result.sha256, lineCount: result.lineCount,
          backupId: result.backupId ?? null
        });
        return;
      }

      if (url.pathname === `${AGENT_PREFIX}delete`) {
        // 可选 sha256 乐观锁：给了就必须匹配当前内容，避免删掉别人刚写的东西。
        // 类型错先报 bad-sha256（与旧桥接一致），再比对快照。
        if (body.sha256 !== undefined && body.sha256 !== null) {
          if (typeof body.sha256 !== 'string') throw service.diaryEndpointError('bad-sha256', 'sha256 必须是字符串');
          const snap = store.snapshot(which);
          const actual = String(snap.sha256 ?? '');
          if (actual !== body.sha256) {
            throw service.diaryEndpointError('stale-snapshot',
              `文件已被改动（当前 ${actual.slice(0, 12)}，期望 ${body.sha256.slice(0, 12)}），请重新读取后再删`);
          }
        }
        const result = store.remove(which);
        sendJson({
          ok: true, which,
          removed: result.removed !== false,
          ...(typeof result.reason === 'string' ? { reason: result.reason } : {}),
          bytes: result.bytes, sha256: result.sha256, lineCount: result.lineCount, backupId: result.backupId ?? null
        });
        return;
      }

      sendJson({ ok: false, code: 'unknown-diary-op', error: `未知的日记操作：${url.pathname}` }, 404);
    } catch (error) {
      const mapped = service.diaryErrorBody(error);
      sendJson(mapped.body, mapped.status);
    }
  }

  /** console 侧 7 个端点。先鉴权再读 body（被拒零副作用）。 */
  async function handleConsole(req, res, url, handles = {}) {
    const { sendJson, readBody } = handles;
    if (!isConsoleAdminRequestV2(req)) {
      sendJson({ ok: false, code: 'console-only', error: '日记控制台仅控制台可用' }, 403);
      return;
    }
    const readBodyOrReplyConsole = async () => {
      try {
        return { ok: true, value: await readBody() };
      } catch (error) {
        sendJson({
          ok: false,
          code: typeof error?.code === 'string' ? error.code : 'bad-body',
          error: String(error?.message ?? error)
        }, Number(error?.statusCode) || 400);
        return { ok: false };
      }
    };

    try {
      // ── 响应形状：与旧桥接控制台**逐字段一致**（唯一一套契约）─────────────
      // 控制台面板（Selectable/Diary/console/panel.js）读的就是这一套字段；测试
      // scripts/test-diary-console.mjs 断言的也是这一套。改这里必须同时改面板，
      // 不允许「后端换形状、前端再适配」的双轨。
      // 统一字段：status / config 回 enabled/tools/limits/effectiveLimits/configPath；
      // backups 有 which 时回数组、无 which 时回 { notebook, privy } 两个数组；
      // cleanup 回 removed 对象 + total；reset-usage 回 before/after 计数对象。

      if (req.method === 'GET' && url.pathname === '/api/diary/status') {
        const conf = service.configSnapshot();
        const store = service.buildStore();
        const files = {};
        // store.status() 本身就是「只含元数据」的形状（无正文字段），直接投影。
        for (const which of ['notebook', 'privy']) files[which] = store.status(which);
        const effective = service.effectiveLimits(conf.config, conf.configuredMaxPayloadBytes);
        sendJson({
          ok: true,
          enabled: conf.config.enabled !== false,
          tools: { ...conf.config.tools },
          limits: { ...effective.limits },
          effectiveLimits: {
            maxPayloadBytes: effective.limits.maxPayloadBytes,
            configuredMaxPayloadBytes: effective.configured.maxPayloadBytes,
            capped: effective.capped,
            httpMaxBodyBytes: effective.httpMaxBodyBytes
          },
          configSource: conf.source,
          configCorrupt: conf.corrupt === true,
          configError: conf.corrupt ? String(conf.error ?? '') : null,
          configNotice: conf.notice ? String(conf.notice) : null,
          configPath: CONFIG_RELATIVE_PATH,
          files
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/diary/config') {
        const read = await readBodyOrReplyConsole();
        if (!read.ok) return;
        const body = read.value ?? {};
        try {
          const next = service.mergeConfig(service.configSnapshot().config, body ?? {});
          service.saveConfig(next);
          // 限额可能变了 —— 清空 store 单例，下一次调用按新 limits 重建（同一次请求内生效）。
          service.invalidateStore();
          const effective = service.effectiveLimits(next);
          sendJson({
            ok: true,
            enabled: next.enabled,
            tools: { ...next.tools },
            limits: { ...effective.limits },
            effectiveLimits: {
              maxPayloadBytes: effective.limits.maxPayloadBytes,
              configuredMaxPayloadBytes: effective.configured.maxPayloadBytes,
              capped: effective.capped,
              httpMaxBodyBytes: effective.httpMaxBodyBytes
            },
            configPath: CONFIG_RELATIVE_PATH,
            note: '已写盘并立即生效（不需要重启桥接）。已注册到 DSH 的工具 schema 仍保留，下次启动 DSH 才会刷新。'
          });
        } catch (error) {
          sendJson({
            ok: false,
            code: typeof error?.code === 'string' ? error.code : 'bad-diary-config',
            error: String(error?.message ?? error)
          }, 400);
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/diary/reset-usage') {
        const read = await readBodyOrReplyConsole();
        if (!read.ok) return;
        const body = read.value ?? {};
        try {
          const which = body?.which === undefined || body?.which === null || body?.which === ''
            ? null : service.diaryWhichOf(body.which);
          const targets = which === null ? ['notebook', 'privy'] : [which];
          const current = service.readUsageForReset();
          const day = service.beijingDayKey();
          const before = {};
          const entry = { ...(current.days[day] ?? {}) };
          for (const target of targets) {
            before[target] = Number(entry[target] ?? 0);
            entry[target] = 0;
          }
          const days = {
            ...current.days,
            [day]: { notebook: Number(entry.notebook ?? 0), privy: Number(entry.privy ?? 0) }
          };
          service.writeUsage({ schemaVersion: 1, days });
          service.appendAudit({
            op: 'reset-usage', file: which === null ? 'both' : which, mode: null, bytes: null,
            sha256: null, backup: null, ok: true, day, resetFrom: before
          });
          sendJson({
            ok: true, day, which: which === null ? 'both' : which, before,
            after: { notebook: days[day].notebook, privy: days[day].privy }
          });
        } catch (error) {
          const mapped = service.diaryErrorBody(error);
          sendJson(mapped.body, mapped.status);
        }
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/diary/backups') {
        try {
          const raw = String(url.searchParams.get('which') ?? '').trim();
          const which = raw === '' ? null : service.diaryWhichOf(raw);
          const store = service.buildStore();
          // 只投影白名单字段：id/时间/大小/类型 —— 备份文件内容永远不出服务端。
          const pick = (list) => list.map((b) => ({ id: b.id, at: b.at, bytes: b.bytes, kind: b.kind }));
          if (which !== null) {
            sendJson({ ok: true, which, backups: pick(store.listBackups(which)) });
          } else {
            sendJson({
              ok: true, which: null,
              backups: { notebook: pick(store.listBackups('notebook')), privy: pick(store.listBackups('privy')) }
            });
          }
        } catch (error) {
          const mapped = service.diaryErrorBody(error);
          sendJson(mapped.body, mapped.status);
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/diary/restore') {
        const read = await readBodyOrReplyConsole();
        if (!read.ok) return;
        const body = read.value ?? {};
        try {
          const which = service.diaryWhichOf(body?.which);
          const backupId = body?.backupId ?? body?.id;
          const store = service.buildStore();
          // store 的真实导出是 restoreBackup（不是 restore）：内部校验 id → 读备份（拒链接）
          // → **先备份当前版本** → 原子写回 → 占 1 次当日写入额度 → 记审计。返回值不含正文。
          const result = store.restoreBackup(which, backupId);
          sendJson({
            ok: true, which, restoredFrom: String(backupId),
            bytes: result.bytes, sha256: result.sha256, lineCount: result.lineCount,
            backupId: result.backupId ?? null
          });
        } catch (error) {
          const mapped = service.diaryErrorBody(error);
          sendJson(mapped.body, mapped.status);
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/diary/cleanup') {
        const read = await readBodyOrReplyConsole();
        if (!read.ok) return;
        const body = read.value ?? {};
        try {
          const raw = String(body?.which ?? '').trim();
          const which = raw === '' ? null : service.diaryWhichOf(raw);
          const targets = which === null ? ['notebook', 'privy'] : [which];
          const conf = service.configSnapshot().config;
          const requested = Number(body?.keep ?? conf.limits.backupKeep);
          const keep = Math.max(1, Math.trunc(Number.isFinite(requested) ? requested : conf.limits.backupKeep));
          const store = service.buildStore();
          const removed = {};
          for (const target of targets) removed[target] = service.pruneBackups(store, target, keep);
          const total = Object.values(removed).reduce((sum, n) => sum + n, 0);
          service.appendAudit({
            op: 'cleanup', file: which === null ? 'both' : which, mode: null, bytes: null,
            sha256: null, backup: null, ok: true, keep, removed: total
          });
          sendJson({ ok: true, keep, removed, total });
        } catch (error) {
          const mapped = service.diaryErrorBody(error);
          sendJson(mapped.body, mapped.status);
        }
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/diary/audit') {
        try {
          const limitRaw = Number(url.searchParams.get('limit') ?? 50);
          const store = service.buildStore();
          // 白名单投影：审计文件本身就只有元数据，这里再兜一层，防止将来有人往审计里
          // 塞了正文字段后被控制台原样渲染出去（隐私红线）。
          const entries = store.readAudit(Number.isFinite(limitRaw) ? limitRaw : 50).map((e) => ({
            at: Number(e?.at ?? 0),
            file: typeof e?.file === 'string' ? e.file : null,
            op: typeof e?.op === 'string' ? e.op : null,
            mode: typeof e?.mode === 'string' ? e.mode : null,
            bytes: Number.isFinite(Number(e?.bytes)) ? Number(e.bytes) : null,
            sha256: typeof e?.sha256 === 'string' ? e.sha256 : null,
            backup: typeof e?.backup === 'string' ? e.backup : null,
            ok: e?.ok === true
          }));
          sendJson({ ok: true, count: entries.length, entries });
        } catch (error) {
          const mapped = service.diaryErrorBody(error);
          sendJson(mapped.body, mapped.status);
        }
        return;
      }

      sendJson({ ok: false, code: 'unknown-diary-console-op', error: `未知的日记控制台操作：${req.method} ${url.pathname}` }, 404);
    } catch (error) {
      const mapped = service.diaryErrorBody(error);
      sendJson(mapped.body, mapped.status);
    }
  }

  return { handleAgent, handleConsole, agentGate };
}

export default createDiaryRoutes;
