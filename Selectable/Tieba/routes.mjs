// Tieba 模块 · 两条路由
//
// ── 迁移来源 ──────────────────────────────────────────────────────────────
//   src/bridge.js:11479-11552  GET /api/socialV2/tieba/bar
//   src/bridge.js:11553-11659  GET /api/socialV2/tieba/thread
//
// ── v2 修的 P1 阻塞 ────────────────────────────────────────────────────────
//   P1-1 每条 route **只声明自己的** exact path（v1 两条都写 TIEBA_ROUTE_PATHS，
//        而 findModuleRoute:297 返回第一个匹配 ⇒ thread 请求会进 handleBar）；
//   P1-3 补齐 v1 漏掉的功能：cookieFile、失败/429/error 字段、巡逻说明**插入 r.text**。
//
// ── Q2：exact-only 认领 ────────────────────────────────────────────────────
//   不导出 AGENT_PREFIX；不用 /api/socialV2/tieba/ 前缀（前缀会让 startsWith 命中
//   任何子路径，把 404 变 503）。
//

/** bar 路由的精确路径。 */
export const TIEBA_BAR_PATH = '/api/socialV2/tieba/bar';
/** read（thread）路由的精确路径。 */
export const TIEBA_THREAD_PATH = '/api/socialV2/tieba/thread';
/** 两条精确路径（**仅用于 CONSOLE_PATHS 声明**，不得传给单条 route 的 paths）。 */
export const TIEBA_ROUTE_PATHS = Object.freeze([TIEBA_BAR_PATH, TIEBA_THREAD_PATH]);

/**
 * 创建两条路由。
 *
 * @param {object} ctx
 *   ctx.services  来自 assemble 注入（见 index.mjs create）；含
 *     agentTokenOk / v2SessionAllowed / v2ToolEnabled / logger / stateDir
 *   ctx.tieba     贴吧实现（随模块迁入的 tieba-lib）：fetchBarPage / fetchThreadPage / fetchThreadPages
 *   ctx.patrol    { beginTiebaPatrol, finishTiebaPatrol }
 *   ctx.hooks     { backgroundTiebaReadTokenOk, tiebaAllowFakeIp, tiebaCookieFile }
 */
export function createTiebaRoutes(ctx) {
  const { services, tieba, patrol, hooks } = ctx;
  const { agentTokenOk, v2SessionAllowed, v2ToolEnabled } = services;

  // 计额和抓取都可能跨过撤权。保持调用开始时的令牌种类，不转换成另一条授权路径。
  function requestCurrent(key, token, bounded, req, url, tool, direct) {
    if (!v2ToolEnabled(tool)) return false;
    if (direct) return direct();
    if (!token) return true; // 控制台由外层鉴权
    return v2SessionAllowed(key) && (bounded
      ? hooks.backgroundTiebaReadTokenOk(key, req.method, url.pathname, token)
      : agentTokenOk(key, token));
  }

  // 同一条原始消息的多个等待者只共享一次抓取。缓存命中也要重新检查原绑定。
  async function sendDirect(run, invalidPage, tool, sendJson) {
    let output;
    try {
      output = await run;
      if (!invalidPage && (!output.isStillValid() || !v2ToolEnabled(tool))) output = null;
    } catch {
      output = null;
    }
    if (invalidPage) sendJson({ ok: false, error: '直接请求只支持第一页' }, 403);
    else if (!output) sendJson({ ok: false, error: '直接请求已失效或执行失败' }, 403);
    else sendJson(output.body, output.status);
  }

  // ── 原 :11479-11552 ──────────────────────────────────────────────────────
  async function handleBar(req, res, url, handles, direct = false) {
    const sendJson = handles.sendJson;
    if (req.method !== 'GET') { sendJson({ ok: false, error: 'not found' }, 404); return; }
    const key = String(url.searchParams.get('key') ?? '').trim();
    const token = req.headers['x-agent-token'];
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-call'] !== undefined && !token) { sendJson({ ok: false, error: '智能体调用必须携带会话令牌' }, 403); return; }
    // m33778 方案 2：后台巡逻受限令牌只在这两条只读路由被认可。
    const barBoundedOk = hooks.backgroundTiebaReadTokenOk(key, req.method, url.pathname, token);
    if (token && !barBoundedOk && !agentTokenOk(key, token)) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (token && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    // 这两个端点只有 MCP 工具在用 ⇒ 工具开关对**任何**调用方即刻生效（原注释见 bridge :11487-11494）。
    if (!v2ToolEnabled('tiebaList')) { sendJson({ ok: false, error: '工具未启用：qq_tieba_list' }, 403); return; }
    // ── 巡逻闸门（原 :11500-11513）────────────────────────────────────────
    const barName = url.searchParams.get('bar');
    const barPage = url.searchParams.get('page');
    if (!direct && url.searchParams.get('reason') === 'user' && !token && req.headers['x-agent-call'] === undefined) direct = () => true;
    if (!direct && url.searchParams.get('reason') === 'user' && token && !barBoundedOk) {
      if (!agentTokenOk(key, token)) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
      const run = typeof services.runTiebaDirect === 'function' && services.runTiebaDirect(key, token, 'bar', barName, async (isStillValid) => {
        if (barPage && barPage !== '1') return { body: { ok: false, error: '直接请求只支持第一页' }, status: 403, retryableInvalidPage: true };
        let output;
        await handleBar(req, res, url, { sendJson: (body, status = 200) => { output = { body, status }; } }, isStillValid);
        return { ...output, isStillValid };
      });
      if (run) return sendDirect(run, barPage && barPage !== '1', 'tiebaList', sendJson);
    }
    const unverifiedUser = !direct && url.searchParams.get('reason') === 'user';
    const barPatrol = await patrol.beginTiebaPatrol({
      reason: 'patrol', direct: !!direct,
      key,
      action: 'bar',
      bar: barName,
      page: barPage,
      trigger: url.searchParams.get('trigger')
    });
    if (!barPatrol.ok) {
      sendJson({ ok: false, code: barPatrol.code, error: unverifiedUser ? `未验证直接请求，已按自主访问规则处理；请先读取未读消息。${barPatrol.error}` : barPatrol.error, capUsed: barPatrol.capUsed, cap: barPatrol.cap }, barPatrol.status);
      return;
    }
    const current = () => requestCurrent(key, token, barBoundedOk, req, url, 'tiebaList', direct);
    if (!current()) {
      sendJson({ ok: false, error: direct ? '直接请求已失效' : '贴吧请求已失效' }, 403); return;
    }
    // 吧页**需要登录态**（2026-10-08 实测）：只传路径，cookie 值由 tieba-lib 读成请求头。
    // allowFakeIp 与 web_fetch 同一开关，只认严格 true。
    const r = await tieba.fetchBarPage(barName, barPage, {
      cookieFile: hooks.tiebaCookieFile(),
      allowFakeIp: hooks.tiebaAllowFakeIp()
    });
    const accepted = current();
    patrol.finishTiebaPatrol({
      current: accepted,
      reason: barPatrol.reason,
      key,
      action: 'bar',
      bar: barName,
      pages: [Number(barPage) || 1],
      trigger: barPatrol.trigger,
      capUsed: barPatrol.capUsed,
      cap: barPatrol.cap,
      result: r
    });
    if (!accepted) { sendJson({ ok: false, error: '贴吧请求已失效' }, 403); return; }
    // fallback/sources 透传给 MCP；节流仍是 429（冷却不因多搜索结果而取消）。
    const extra = { ...(r.fallback ? { fallback: r.fallback } : {}), ...(Array.isArray(r.sources) ? { sources: r.sources } : {}) };
    if (!r.ok) { sendJson({ ok: false, error: r.error, throttled: r.throttled === true, ...extra }, r.throttled ? 429 : 400); return; }
    sendJson({
      ok: true,
      key,
      url: r.url,
      blocked: r.data?.blocked === true,
      patrol: { reason: barPatrol.reason, capUsed: barPatrol.capUsed, cap: barPatrol.cap },
      ...(unverifiedUser ? { sourceNotice: '本次已按自主访问规则完成并计额，无需重试；后续直接请求请先读取未读消息。' } : {}),
      ...extra,
      text: unverifiedUser ? `本次已按自主访问规则完成并计额，无需重试；后续直接请求请先读取未读消息。\n${r.text ?? ''}` : r.text
    });
  }

  // ── 原 :11553-11659 ──────────────────────────────────────────────────────
  async function handleThread(req, res, url, handles, direct = false) {
    const sendJson = handles.sendJson;
    if (req.method !== 'GET') { sendJson({ ok: false, error: 'not found' }, 404); return; }
    const key = String(url.searchParams.get('key') ?? '').trim();
    const token = req.headers['x-agent-token'];
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-call'] !== undefined && !token) { sendJson({ ok: false, error: '智能体调用必须携带会话令牌' }, 403); return; }
    const threadBoundedOk = hooks.backgroundTiebaReadTokenOk(key, req.method, url.pathname, token);
    if (token && !threadBoundedOk && !agentTokenOk(key, token)) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (token && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (!v2ToolEnabled('tiebaRead')) { sendJson({ ok: false, error: '工具未启用：qq_tieba_read' }, 403); return; }
    const pagesParam = String(url.searchParams.get('pages') ?? '').trim();
    const pageParam = url.searchParams.get('page');
    const tidParam = url.searchParams.get('tid');
    if (!direct && url.searchParams.get('reason') === 'user' && !token && req.headers['x-agent-call'] === undefined) direct = () => true;
    if (!direct && url.searchParams.get('reason') === 'user' && token && !threadBoundedOk) {
      if (!agentTokenOk(key, token)) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
      const run = typeof services.runTiebaDirect === 'function' && services.runTiebaDirect(key, token, 'thread', tidParam, async (isStillValid) => {
        if ((pageParam && pageParam !== '1') || (pagesParam && pagesParam !== '1')) return { body: { ok: false, error: '直接请求只支持第一页' }, status: 403, retryableInvalidPage: true };
        let output;
        await handleThread(req, res, url, { sendJson: (body, status = 200) => { output = { body, status }; } }, isStillValid);
        return { ...output, isStillValid };
      });
      if (run) return sendDirect(run, (pageParam && pageParam !== '1') || (pagesParam && pagesParam !== '1'), 'tiebaRead', sendJson);
    }
    // ── 巡逻闸门（原 :11578-11590）────────────────────────────────────────
    const unverifiedUser = !direct && url.searchParams.get('reason') === 'user';
    const threadPatrol = await patrol.beginTiebaPatrol({
      reason: 'patrol', direct: !!direct,
      key,
      action: 'thread',
      tid: tidParam,
      pages: pagesParam,
      page: pageParam,
      trigger: url.searchParams.get('trigger')
    });
    if (!threadPatrol.ok) {
      sendJson({ ok: false, code: threadPatrol.code, error: unverifiedUser ? `未验证直接请求，已按自主访问规则处理；请先读取未读消息。${threadPatrol.error}` : threadPatrol.error, capUsed: threadPatrol.capUsed, cap: threadPatrol.cap }, threadPatrol.status);
      return;
    }
    const current = () => requestCurrent(key, token, threadBoundedOk, req, url, 'tiebaRead', direct);
    if (!current()) {
      sendJson({ ok: false, error: direct ? '直接请求已失效' : '贴吧请求已失效' }, 403); return;
    }
    // 巡逻**真的需要钳制**时才改走多页入口（plan.truncated）；否则与改动前逐字节一致。
    const patrolPlan = threadPatrol.plan?.truncated === true ? threadPatrol.plan : null;
    const cookieFile = hooks.tiebaCookieFile();
    const allowFakeIp = hooks.tiebaAllowFakeIp();
    const r = patrolPlan
      ? await tieba.fetchThreadPages(tidParam, { pages: patrolPlan.pages, page: pageParam, cookieFile, allowFakeIp })
      : pagesParam
        ? await tieba.fetchThreadPages(tidParam, { pages: pagesParam, page: pageParam, cookieFile, allowFakeIp })
        : await tieba.fetchThreadPage(tidParam, pageParam, { cookieFile, allowFakeIp });
    const accepted = current();
    patrol.finishTiebaPatrol({
      current: accepted,
      reason: threadPatrol.reason,
      key,
      action: 'thread',
      tid: tidParam,
      pages: patrolPlan ? patrolPlan.pages : (pagesParam ? String(pagesParam).split(',').map((s) => Number(s.trim())).filter(Number.isFinite) : [Number(pageParam) || 1]),
      trigger: threadPatrol.trigger,
      capUsed: threadPatrol.capUsed,
      cap: threadPatrol.cap,
      result: r
    });
    if (!accepted) { sendJson({ ok: false, error: '贴吧请求已失效' }, 403); return; }
    // 巡逻钳制的**如实说明**：插在正文第一行（表头）之后（原 :11625-11628）。
    if (patrolPlan?.note && typeof r.text === 'string' && r.text) {
      const firstBreak = r.text.indexOf('\n');
      r.text = firstBreak < 0 ? `${r.text}\n${patrolPlan.note}` : `${r.text.slice(0, firstBreak)}\n${patrolPlan.note}${r.text.slice(firstBreak)}`;
    }
    // fallback/sources/pages/fetchedPages/truncated/failures/images/imagesFound（原 :11636-11647）。
    const extra = {
      ...(r.fallback ? { fallback: r.fallback } : {}),
      ...(Array.isArray(r.sources) ? { sources: r.sources } : {}),
      ...(Array.isArray(r.pages) ? { pages: r.pages } : {}),
      ...(Array.isArray(r.fetchedPages) ? { fetchedPages: r.fetchedPages } : {}),
      ...(r.truncated === true || patrolPlan ? { truncated: true } : {}),
      ...(Array.isArray(r.failures) && r.failures.length ? { failures: r.failures } : {}),
      ...(Array.isArray(r.images) ? { images: r.images } : {}),
      ...(Number(r.imagesFound) > (Array.isArray(r.images) ? r.images.length : 0) ? { imagesFound: Number(r.imagesFound) } : {})
    };
    if (!r.ok) { sendJson({ ok: false, error: r.error, throttled: r.throttled === true, ...extra }, r.throttled ? 429 : 400); return; }
    sendJson({
      ok: true,
      key,
      url: r.url,
      blocked: r.data?.blocked === true || r.blocked === true,
      patrol: { reason: threadPatrol.reason, capUsed: threadPatrol.capUsed, cap: threadPatrol.cap, ...(patrolPlan ? { clampedPages: patrolPlan.pages } : {}) },
      ...(unverifiedUser ? { sourceNotice: '本次已按自主访问规则完成并计额，无需重试；后续直接请求请先读取未读消息。' } : {}),
      ...extra,
      text: unverifiedUser ? `本次已按自主访问规则完成并计额，无需重试；后续直接请求请先读取未读消息。\n${r.text ?? ''}` : r.text
    });
  }

  // ── P1-1 修复：每条 route **只声明自己的** exact path ───────────────────────
  // findModuleRoute(bridge.js:296-305) 按顺序返回**第一个** paths.includes(target) 的 route。
  // v1 两条都写 TIEBA_ROUTE_PATHS ⇒ thread 请求先命中第一条 ⇒ 进 handleBar。
  return {
    routes: [
      { kind: 'agent', paths: [TIEBA_BAR_PATH], handle: handleBar },
      { kind: 'agent', paths: [TIEBA_THREAD_PATH], handle: handleThread }
    ],
    handleBar,
    handleThread
  };
}

export default { createTiebaRoutes, TIEBA_BAR_PATH, TIEBA_THREAD_PATH, TIEBA_ROUTE_PATHS };
