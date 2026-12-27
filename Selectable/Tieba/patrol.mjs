// Tieba 模块 · 巡逻块
//
// ── 迁移来源 ─────────────────────────────────────────────────────────────
//   src/bridge.js:7860-8131。当前版本共享首次账本加载，按字节核对日志后再回写。
//
// ── 迁移原则 ───────────────────────────────────────────────────────────────
//   · 保持原有时段、计额与直接请求判定。
//   · `markPatrolSpoke` 的内部 `catch {}` **原样保留**（Q5：内部 catch 与 Date.now 语义不得改）；
//   · `lastPatrolVisit` 仍是**单槽**，不是 Map（Q5 + 既有约束：改 Map 会改变日志语义）；
//   · 超时→清空、漂移→不清空、成功→清空、跨会话→保留（四个分支语义相反的两组必须同时保留）。
//
// ── 依赖注入（替代原来对 bridge 闭包的访问）──────────────────────────────────
//   ctx.stateDir               ← 原 `STATE_DIR`
//   ctx.config                 ← 宿主 tieba 窄配置访问器（不暴露 cfg 快照）
//   ctx.normalizePatrolConfig ← 本模块 tiebaLib.normalizePatrolConfig
//   ctx.v2ToolEnabled(name)   ← 宿主运行期工具开关
//   ctx.log(msg)               ← 原 `log()`
//   ctx.ledger { create, createAdapter }  ← 模块内的账本与适配器
//   ctx.hooks { isPatrolActiveTime, hasSharedOwnerPatrolSession, maybeSendTiebaPatrolReport }
//                              ← 这三者**留在基础**（见 readme.md「留基础项」），由宿主注入

import path from 'node:path';
import fs from 'node:fs';

/** 巡逻日志文件名（Q4：文件名与 stateDir 注入保持原样，绝不重命名）。 */
export const PATROL_LOG_FILENAME = 'patrol-log.jsonl';
/** 账本文件名（Q4：保持原样，绝不重命名/搬数据/重置额度）。 */
export const PATROL_LEDGER_FILENAME = 'xiaoheihe-tieba-patrol.json';

/** 「看完之后多久内发言」还算这次巡逻的产物；超过就当成两件不相干的事。（原 bridge.js:7921） */
export const PATROL_SPOKE_WINDOW_MS = 10 * 60 * 1000;

/**
 * 创建巡逻块。
 *
 * @param {object} ctx 宿主注入的上下文（见文件头注释）
 * @returns {{ beginTiebaPatrol: Function, finishTiebaPatrol: Function, markPatrolSpoke: Function,
 *             appendPatrolLog: Function, tiebaPatrolNowMs: Function, patrolConfigNow: Function,
 *             __testHooks: object }}
 */
export function createPatrolBlock(ctx) {
  const {
    stateDir, config, log,
    ledger: ledgerApi, hooks,
    normalizePatrolConfig, v2ToolEnabled, normalizePatrolReason, planPatrolThreadPages,
    buildPatrolLogEntry, formatPatrolLogSummary, createTiebaPatrolGate,
    PATROL_CODE_DAILY_CAP, PATROL_CODE_DISABLED, PATROL_CODE_QUIET_HOURS,
  } = ctx;

  const PATROL_LOG_FILE = path.join(stateDir, PATROL_LOG_FILENAME);

  let tiebaPatrolLegacyGate = null;
  let patrolAdapterPromise = null;

  // ── 原 :7860-7865 ────────────────────────────────────────────────────────
  function legacyTiebaPatrolGate() {
    if (tiebaPatrolLegacyGate === null) {
      tiebaPatrolLegacyGate = createTiebaPatrolGate({ config: () => config.patrolRaw() });
    }
    return tiebaPatrolLegacyGate;
  }

  // ── 原 :7868-7871 ────────────────────────────────────────────────────────
  /** 当前生效的自主访问日上限（0..99，默认 6）：每次调用都从 config 现取，调整后无需重启桥接。 */
  function tiebaPatrolDailyCap() {
    return patrolConfigNow().dailyVisitCap;
  }

  // ── 原 :7872-7882 ────────────────────────────────────────────────────────
  /**
   * 测试接缝：允许 VM 里的测试固定巡逻时钟（`globalThis.backgroundPatrolNow`）。
   * 生产不注入时返回真实 `Date.now()`；时段判定与账本记账共用同一个 now，避免两者错位。
   *
   * ⚠ Q5：`Date.now()` 语义**原样保留**（不要改成参数、不要改成模块级变量）。
   */
  function tiebaPatrolNowMs() {
    if (typeof globalThis === 'object' && typeof globalThis.backgroundPatrolNow === 'function') {
      const injected = Number(globalThis.backgroundPatrolNow());
      if (Number.isFinite(injected)) return injected;
    }
    return Date.now();
  }

  // ── 原 :7883-7908 ────────────────────────────────────────────────────────
  async function loadPatrolAdapter() {
    // limit 仅作初始值。每次访问仍由 limitOf 读取当前上限，不清空已用额度。
    const ledger = ledgerApi.create({
      filePath: path.join(stateDir, PATROL_LEDGER_FILENAME),
      limit: tiebaPatrolDailyCap(),
      clock: { now: tiebaPatrolNowMs }
    });
    await ledger.load();
    return ledgerApi.createAdapter({
      ledger,
      now: tiebaPatrolNowMs,
      limitOf: () => tiebaPatrolDailyCap()
    });
  }

  function ensureTiebaPatrolLedger() {
    // 并发首次访问必须共用同一账本的串行队列。加载失败时本批全部拒绝，下批可重新加载。
    if (patrolAdapterPromise === null) {
      patrolAdapterPromise = loadPatrolAdapter().catch((error) => {
        patrolAdapterPromise = null;
        throw error;
      });
    }
    return patrolAdapterPromise;
  }

  // ── 原 :7909-7916 ────────────────────────────────────────────────────────
  /**
   * **当前生效**的巡逻配置：`socialV2.patrol`（预算/静默时段）+ 工具开关 `tools.patrol`（控制台那一行）。
   * 两者都必须是「没被明确关掉」，任一为 false 都按 `PATROL_DISABLED` 拒绝巡逻访问（用户指定仍可用）。
   */
  function patrolConfigNow() {
    const normalized = normalizePatrolConfig(config.patrolRaw());
    return { ...normalized, enabled: normalized.enabled && v2ToolEnabled('patrol') };
  }

  // ── 原 :7918-7919 ────────────────────────────────────────────────────────
  /** 上一次写进 patrol-log.jsonl 的**成功巡逻访问**（用于事后把 `silent` 升级成 `spoke`）。 */
  let lastPatrolVisit = null;

  // ── 原 :7923-7937 ────────────────────────────────────────────────────────
  /**
   * 追加一行巡逻日志（结构化 jsonl + bridge.log 人类可读摘要）。
   * 写盘失败只吞掉：日志写不进去不该让「看一眼贴吧」变成工具报错。
   */
  function appendPatrolLog(entry, trackVisit = true) {
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      let offset = 0;
      try { offset = fs.statSync(PATROL_LOG_FILE).size; } catch { offset = 0; }
      fs.appendFileSync(PATROL_LOG_FILE, `${JSON.stringify(entry)}\n`, 'utf8');
      // 只有「看完了但还没说话」的访问值得事后升级：被拦/被拒/失败是终态。
      if (trackVisit) {
        lastPatrolVisit = entry.outcome === 'silent' ? { key: entry.key, offset, entry, at: Date.now() } : null;
      }
    } catch {}
    log(`🀄 ${formatPatrolLogSummary(entry)}`);
  }

  // ── 原 :7939-7963 ────────────────────────────────────────────────────────
  /**
   * 同一会话在巡逻访问之后真的发了消息 ⇒ 把那一行的 `outcome` 由 `silent` 改写成 `spoke`。
   *
   * 为什么需要这一步：规则 9 要的「结果」是**说话 or 静默**，而读帖那一刻桥接根本还不知道它会不会
   * 开口（发言是模型在同一轮里稍后的决定）。所以先按 `silent` 落盘（保证「每次访问必有一行」），
   * 等同一会话真的发出消息时**原地改写那一行**——不新增行、不装定时器。
   * 改写前会按字节核对偏移处的完整原行（文件被轮转/截断过就放弃改写，宁可只留
   * `silent` 也不要把别人的行改坏）。
   *
   * ⚠⚠ Q5 基线（**四分支语义，不得统一**）：
   *   ① 跨会话      → return（**保留** lastPatrolVisit）
   *   ② 超时        → 清空 lastPatrolVisit
   *   ③ 漂移        → return（**不清空**）  ← 与 ② 刻意相反
   *   ④ 成功        → 清空 lastPatrolVisit
   *   ⑤ 任何异常    → `catch {}` **原样保留**（不窄化、不重分类、不改写）
   */
  function markPatrolSpoke(key) {
    const visit = lastPatrolVisit;
    if (!visit || visit.key !== key) return;
    if (Date.now() - visit.at > PATROL_SPOKE_WINDOW_MS) { lastPatrolVisit = null; return; }
    try {
      // stat.size 是字节偏移。保留其他行的原始字节，避免中文或表情改变索引。
      const bytes = fs.readFileSync(PATROL_LOG_FILE);
      const expected = Buffer.from(JSON.stringify(visit.entry) + '\n');
      const end = visit.offset + expected.length;
      if (!bytes.subarray(visit.offset, end).equals(expected)) return;
      const updated = Buffer.from(JSON.stringify({ ...visit.entry, outcome: 'spoke' }) + '\n');
      fs.writeFileSync(PATROL_LOG_FILE, Buffer.concat([
        bytes.subarray(0, visit.offset), updated, bytes.subarray(end)
      ]));
      lastPatrolVisit = null;
    } catch {}
  }

  // ── 原 :7973-8074 ────────────────────────────────────────────────────────
  async function beginTiebaPatrol({ reason, key, action, bar, tid, pages, page, trigger, direct = false }) {
    // 模型填写的 reason 不是用户明确请求的可信证明；没有 direct 依据时按自主访问处理。
    // 两种门禁均对 direct 请求计额：旧 gate 使用进程内计数，新账本使用持久化计数。
    const why = direct ? 'user' : 'patrol';
    const nowMs = tiebaPatrolNowMs();
    const topic = String(trigger ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    // 本次巡逻的日上限：从 config 现取（0..99，默认 6）。只用于展示/日志；真正的放行判定由
    // adapter.limitOf 逐次传给账本，所以改上限不会清空当天 used，也不需要重建账本。
    const cap = tiebaPatrolDailyCap();
    let gate;
    if (config.persistentQuota !== true && !config.backgroundPatrolEnabled()) {
      // 兼容尚未提供持久额度契约、且未启用后台巡逻的旧宿主。
      // direct=true 仅跳过自主访问开关和静默时段，仍检查并占用日额度。
      // 旧 gate 的 config 是快照，需每次按「config + 控制台工具开关」重新 configure。
      const legacyGate = legacyTiebaPatrolGate();
      try { legacyGate.configure(patrolConfigNow()); } catch {}
      const legacy = legacyGate.request({ reason: why, at: nowMs, direct });
      gate = legacy.ok
        ? { ok: true, reason: why, capUsed: legacy.capUsed, cap: legacy.cap }
        : { ok: false, code: legacy.code, error: legacy.error, capUsed: legacy.capUsed, cap: legacy.cap };
    } else {
      const current = patrolConfigNow();
      if (!direct && !current.enabled) {
        gate = {
          ok: false,
          code: PATROL_CODE_DISABLED,
          error: '自主逛贴吧已被关闭，本次未发出请求',
          capUsed: 0,
          cap,
        };
      } else if (!direct && !hooks.isPatrolActiveTime(nowMs)) {
        // 用户 m05803 决策：后台自主巡逻统一按北京时间 07:00–23:00（与 scheduler 同一判定），
        // 不再读 legacy `socialV2.patrol.quietHours`（默认 01:00–08:00）。
        gate = {
          ok: false,
          code: PATROL_CODE_QUIET_HOURS,
          error: '现在是静默时段（北京时间 23:00–07:00），不主动逛贴吧，本次未发出请求',
          capUsed: 0,
          cap,
        };
      } else {
        let decision;
        try {
          const adapter = await ensureTiebaPatrolLedger();
          decision = await adapter({ reason: 'patrol' });
        } catch (error) {
          // 账本不可用/损坏/未加载：fail-closed 拒绝，不触碰平台。
          log(`贴吧巡逻账本不可用（fail-closed）：${error?.code ?? error?.message ?? error}`);
          decision = { ok: false, reason: 'ledger-unavailable' };
        }
        if (decision?.ok === true) {
          gate = {
            ok: true,
            reason: why,
            capUsed: Number.isFinite(decision.used) ? decision.used : null,
            cap: Number.isFinite(decision.limit) ? decision.limit : cap,
          };
        } else {
          const deniedReason = typeof decision?.reason === 'string' ? decision.reason : 'ledger-unavailable';
          const deniedCap = Number.isFinite(decision?.limit) ? decision.limit : cap;
          gate = {
            ok: false,
            code: deniedReason === 'daily-cap' ? PATROL_CODE_DAILY_CAP : 'TIEBA_PATROL_REJECTED',
            error: deniedReason === 'daily-cap'
              ? `今日自主访问已达 ${deniedCap} 次上限，本次未发出请求`
              : `贴吧自主访问额度检查未通过（${deniedReason}），本次未发出请求`,
            capUsed: Number.isFinite(decision?.used) ? decision.used : null,
            cap: deniedCap,
          };
        }
      }
    }
    // 巡逻读帖的页数预算：只给前 N 页（第 3 页起没有预算）。用户指定时**不钳制**。
    const plan = (action === 'thread' && gate.ok && why !== 'user')
      ? planPatrolThreadPages(pages, { maxPagesPerThread: patrolConfigNow().maxPagesPerThread, page })
      : null;
    if (!gate.ok) {
      appendPatrolLog(buildPatrolLogEntry({
        key,
        reason: why,
        action,
        bar,
        tid,
        pages: action === 'bar' ? [Number(page) || 1] : [],
        outcome: gate.code === PATROL_CODE_DISABLED ? 'disabled' : 'rejected',
        capUsed: gate.capUsed,
        cap: gate.cap,
        trigger: topic
      }));
      return {
        ok: false,
        code: gate.code,
        error: gate.error,
        status: gate.code === PATROL_CODE_DAILY_CAP ? 429 : 403,
        capUsed: gate.capUsed,
        cap: gate.cap
      };
    }
    return { ok: true, reason: why, plan, capUsed: gate.capUsed, cap: gate.cap, trigger: topic };
  }

  // ── 原 :8076-8109 ────────────────────────────────────────────────────────
  /**
   * 一次贴吧访问的收尾：把「看了什么 / 结果」落成一行日志。
   *
   * `outcome` 判定顺序：抓取失败 → 节流/失败；命中安全验证页 → 被拦；否则 `silent`（看完还没说话，
   * 稍后同一会话发言会被 `markPatrolSpoke` 原地改写成 `spoke`）。
   */
  function finishTiebaPatrol({ reason, key, action, bar, tid, pages, trigger, capUsed, cap, result, current = true }) {
    let outcome = 'silent';
    if (result?.ok === false) outcome = result?.throttled === true ? 'throttled' : 'failed';
    else if (result?.blocked === true || result?.data?.blocked === true) outcome = 'blocked';
    appendPatrolLog(buildPatrolLogEntry({
      key,
      reason,
      action,
      bar,
      tid,
      pages,
      outcome,
      capUsed,
      cap,
      trigger
    }), current);
    // 保留外发访问的实际结果，已失效的请求不参与后续发言归因或汇报。
    if (current && config.backgroundPatrolEnabled()
      && !hooks.hasSharedOwnerPatrolSession()
      && reason === 'patrol'
      && outcome === 'silent'
      && Number.isSafeInteger(capUsed)
      && capUsed >= 1) {
      // F-E：贴吧成功放行后进入可分享候选（不再抽签）；失败不阻塞工具返回。
      hooks.maybeSendTiebaPatrolReport(capUsed).catch((error) => {
        log(`后台巡逻汇报（贴吧）异常（不阻塞）：${error?.message ?? error}`);
      });
    }
  }

  return {
    beginTiebaPatrol,
    finishTiebaPatrol,
    markPatrolSpoke,
    appendPatrolLog,
    tiebaPatrolNowMs,
    patrolConfigNow,
    // 只读暴露给测试：证明单槽语义与窗口常量未被改动（不提供写入口）。
    __testHooks: Object.freeze({
      PATROL_SPOKE_WINDOW_MS,
      PATROL_LOG_FILENAME,
      PATROL_LEDGER_FILENAME,
      peekLastPatrolVisit: () => lastPatrolVisit,
    }),
  };
}

export default { createPatrolBlock, PATROL_SPOKE_WINDOW_MS, PATROL_LOG_FILENAME, PATROL_LEDGER_FILENAME };
