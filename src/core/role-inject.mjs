/**
 * 人格卡注入节奏（纯策略）。
 *
 * 问题：每次唤醒都拼完整角色卡（常见 3~6k 字符 ≈ 2~4k token 输入）成本很高。
 * 策略：
 *   ① 生效人格变化 → 立刻全量注入并重置计数；
 *   ② 之后每 injectEveryNWakes 次**被接受**的唤醒注入一次全卡；
 *   ③ 其余唤醒只给一行提醒（模型在本会话前面已看过卡，随时可 qq_get_prompt 复查）。
 *
 * 五条最容易漏掉的硬约束（9ebcb04 之后的复审结论，实现按此为准）：
 *   · 签名必须带**当前 DSH 会话 id**：/reset、换模式、换 preset 都会重建会话，
 *     新会话的上下文是空的。只按角色卡文件签名的话，计数器会跨会话延续，
 *     重置后前几轮只有一行提醒 —— 人格等于没注入。
 *   · 签名还必须带**最终注入文本的指纹**：preset/模式会改变取用结果（role-card.js
 *     的 〔一代〕/〔二代〕小节筛选 + 注入上限截断），却不换会话；只签角色名 +
 *     mtime/size 抓不到这种变化。
 *   · 去重按 **wakeId**，不是固定时间窗：同一 wake 重试超过 8 秒仍是一次，
 *     两个合法 wake 相隔不足 8 秒仍应各算一次。时间窗只作为「调用方给不出
 *     wakeId」时的兜底（injectDedupeWindowMs，默认 8000）。
 *   · 计数按**被接受**的唤醒推进，不按构建次数推进：构建完但投递失败/被跳过/未投递
 *     的唤醒不得消耗计数；首次全量若在真正接受之前失败，下次仍必须是全量。
 *   · 不新增持久层，也不把 qq_get_prompt 当唯一补救：机制上必须每 N 轮全量兜底，
 *     一行提醒只是省 token，不是替代品。
 *
 * 生命周期（peek / commit 两段）：
 *   const a = roleForWake({ ...input });                        // 纯判定（peek）
 *   const b = roleForWake({ ...input, counters: a.counters });   // 同一 wakeId → 同判定
 *   counters = commitRoleInject(a.counters, a.record, { accepted: result.ok !== false });
 *   // 只有 accepted:true 才把 wakes 推进；commit 对同一次唤醒幂等。
 *
 * 去重有两条证据链，任一命中都算「同一次唤醒」：
 *   ① 待提交的 pending（构建后、投递前，调用方已持有 a.counters）；
 *   ② 上一次**已被接受**的唤醒身份（commit 之后，投递 + 复核的第二个构建命中）。
 * 所以「投递后又复核一次」不会把「每 4 轮」消耗成「每 2 轮」，与调用方是否在中途
 * 保存过 counters 无关。
 *
 * 计数记录形状（调用方持有；本模块只算不写）：
 *   {
 *     "version": 1,
 *     "sessions": {
 *       "group:123456": {
 *         "sig": "角色名:mtime:size@DSH会话id#文本指纹", // 上一次被接受的唤醒用的签名
 *         "wakes": 3,          // 该签名下已被接受的唤醒计数（从 1 开始）
 *         "lastFull": false,   // 上一次被接受的唤醒是否全量
 *         "lastWakeId": "42",  // 上一次被接受的唤醒 id（无则 null）
 *         "lastToken": "…",    // 幂等提交用
 *         "lastAt": 1700000000000,
 *         "pending": {…}|null  // 只活在「同一次唤醒」内；重启丢失无害
 *       }
 *     }
 *   }
 * 该格式**可选**：默认不落盘，重启后所有 key 从空记录开始 ⇒ 下一次唤醒自然全量
 * （安全方向）。只有调用方本来就持久化投递状态时才复用它。
 *
 * 本模块是纯策略：import 时不读写磁盘，运行期也不做任何 I/O、不注册定时器、
 * 不读配置。所有外部状态（角色名、卡签名、DSH 会话 id、计数记录、时钟、全卡文本）
 * 都由调用方传入。
 */
import crypto from 'node:crypto';

/** 默认节奏：每 4 次被接受的唤醒注入一次全卡；无 wakeId 时的兜底去重窗口 8 秒。 */
export const ROLE_INJECT_DEFAULTS = Object.freeze({
  injectEveryNWakes: 4,
  injectDedupeWindowMs: 8000,
});

/** 计数记录格式版本（形状变化时递增，调用方据此决定是否重置）。 */
export const ROLE_INJECT_COUNTERS_VERSION = 1;

const NUMBERLESS = (value) => value === undefined || value === null || value === '';

/**
 * 最终注入文本的指纹（16 位十六进制）。空文本返回空串：
 * 「卡片内容为空」与「卡片内容恰好哈希成某个值」必须能区分开。
 */
export function fingerprintRoleText(text) {
  const source = String(text ?? '').trim() === '' ? '' : String(text);
  if (!source) return '';
  return crypto.createHash('sha1').update(source, 'utf8').digest('hex').slice(0, 16);
}

/**
 * 角色卡文件签名：**必须**带 mtime + size，不能只按角色名。
 *  · 只按名字：同名文件原地重写（改人格）会被判成「没变」，接着注入旧人格；
 *  · mtime 单独不可靠：部分文件系统只有秒级粒度，或时钟回拨，同一 tick 内两次
 *    重写 mtime 相同 —— 但绝大多数编辑都会改变长度，签上 size 就能击穿。
 *
 * @param {{ name?: string, mtimeMs?: number, size?: number, missing?: boolean }} input
 * @returns {string} `${name}:${mtime}:${size}`、`${name}:missing` 或空串
 */
export function roleCardSignature({ name, mtimeMs, size, missing = false } = {}) {
  const safeName = String(name ?? '').trim();
  if (!safeName) return '';
  if (missing) return `${safeName}:missing`;
  const mtime = Number(mtimeMs);
  const bytes = Number(size);
  // 拿不到 stat 时给 :unknown 而不是空串：从 unknown 变成真实值同样会触发全量。
  if (!Number.isFinite(mtime) || !Number.isFinite(bytes)) return `${safeName}:unknown`;
  return `${safeName}:${Math.round(mtime)}:${Math.round(bytes)}`;
}

/**
 * 组合签名：角色卡文件签名 @ 当前 DSH 会话 id # 最终注入文本指纹。
 * 三段任一变化都视为「人格上下文已变」，下一次唤醒立刻全量。
 */
export function roleInjectSignature({ cardSignature, sessionId, textFingerprint } = {}) {
  const card = String(cardSignature ?? '');
  const session = sessionId === undefined || sessionId === null ? '' : String(sessionId);
  const fp = String(textFingerprint ?? '');
  return `${card}@${session}#${fp}`;
}

/**
 * 归一化节奏配置。0 与 1 都表示「每次都全量」（旧行为），负数按 1 处理，
 * 非法/缺省回落默认值 4；显式 0 不会被误当成缺省。
 */
export function normalizeRoleInjectConfig(config) {
  const src = config && typeof config === 'object' ? config : {};
  const rawEvery = NUMBERLESS(src.injectEveryNWakes) ? NaN : Number(src.injectEveryNWakes);
  const every = Number.isFinite(rawEvery)
    ? Math.max(1, Math.floor(rawEvery))
    : ROLE_INJECT_DEFAULTS.injectEveryNWakes;
  const rawDedupe = NUMBERLESS(src.injectDedupeWindowMs) ? NaN : Number(src.injectDedupeWindowMs);
  const dedupeMs = Number.isFinite(rawDedupe)
    ? Math.max(0, Math.floor(rawDedupe))
    : ROLE_INJECT_DEFAULTS.injectDedupeWindowMs;
  return {
    injectEveryNWakes: every,
    injectDedupeWindowMs: dedupeMs,
    // allowStub:false ⇒ 每个唤醒都全量（应急开关，等价 every=1）。
    allowStub: src.allowStub !== false,
  };
}

/** 非全量唤醒给的那一行提醒。保留 qq_get_prompt 指引，同时写明机制性兜底周期。 */
export function roleStubLine(roleName, every) {
  const name = String(roleName ?? '').trim();
  const n = Math.max(1, Math.floor(Number(every) || 0) || 1);
  return `【当前角色】${name}（本轮不重复整张角色卡：它已在本会话前面完整给过，继续按它说话；`
    + `需要立即回顾可调用 qq_get_prompt。每 ${n} 次唤醒会自动重发一次完整角色卡）`;
}

/** 空计数记录。 */
export function createRoleInjectCounters() {
  return { version: ROLE_INJECT_COUNTERS_VERSION, sessions: {} };
}

/**
 * 容错读取计数记录：兼容「裸表（key → 记录）」与缺字段/脏字段的历史数据。
 * 不抛错 —— 状态损坏时按空记录处理（⇒ 下一次全量，安全方向）。
 */
export function normalizeRoleInjectCounters(counters) {
  if (!counters || typeof counters !== 'object' || Array.isArray(counters)) {
    return createRoleInjectCounters();
  }
  const sessions = counters.sessions;
  if (sessions && typeof sessions === 'object' && !Array.isArray(sessions)) {
    return { version: ROLE_INJECT_COUNTERS_VERSION, sessions: { ...sessions } };
  }
  return { version: ROLE_INJECT_COUNTERS_VERSION, sessions: { ...counters } };
}

function toCount(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
}

function toText(value) {
  return value === undefined || value === null ? null : String(value);
}

function normalizePending(pending) {
  if (!pending || typeof pending !== 'object') return null;
  if (typeof pending.token !== 'string' || pending.token === '') return null;
  return {
    token: pending.token,
    wakeId: toText(pending.wakeId),
    at: Number.isFinite(Number(pending.at)) ? Number(pending.at) : 0,
    signature: String(pending.signature ?? ''),
    full: pending.full === true,
    wakes: toCount(pending.wakes),
  };
}

function normalizeRecord(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    sig: String(src.sig ?? ''),
    wakes: toCount(src.wakes),
    lastFull: src.lastFull === true,
    lastWakeId: toText(src.lastWakeId),
    lastToken: toText(src.lastToken),
    lastAt: Number.isFinite(Number(src.lastAt)) ? Number(src.lastAt) : 0,
    pending: normalizePending(src.pending),
  };
}

/**
 * 同一个唤醒身份？有 wakeId 就只认 id（重试多久都算一次）；没有才退回时间窗。
 * 时钟回拨（now < at）时差值为负，同样算「窗口内」——宁可少消耗一次计数，
 * 也不要把「每 4 轮」消耗成「每 2 轮」。
 */
function sameWakeIdentity(identity, wakeId, atMs, dedupeMs) {
  if (!identity) return false;
  if (wakeId !== null) return identity.wakeId !== null && identity.wakeId === wakeId;
  if (!(dedupeMs > 0)) return false;
  return atMs - identity.at < dedupeMs;
}

/** 在 pending 与「上次被接受的唤醒」两条证据链里找同一次唤醒。 */
function matchWake(rec, wakeId, atMs, dedupeMs, signature) {
  const pending = rec.pending;
  if (pending && pending.signature === signature
    && sameWakeIdentity({ wakeId: pending.wakeId, at: pending.at }, wakeId, atMs, dedupeMs)) {
    return { full: pending.full, wakes: pending.wakes, at: pending.at, token: pending.token };
  }
  if (rec.sig === signature
    && sameWakeIdentity({ wakeId: rec.lastWakeId, at: rec.lastAt }, wakeId, atMs, dedupeMs)) {
    return { full: rec.lastFull, wakes: rec.wakes, at: rec.lastAt, token: rec.lastToken };
  }
  return null;
}

/**
 * 决定这次唤醒注入「全卡」还是「一行提醒」——只读判定（peek），不写任何外部状态。
 *
 * @param {object} input
 * @param {string|null} [input.role] 生效角色名（空 ⇒ 没有角色，返回空文本）
 * @param {object} [input.roleState] 兼容上游 readRoleState() 的 { role, … } 形状
 * @param {string} [input.cardSignature] 角色卡签名（roleCardSignature 的结果，含 mtime+size）
 * @param {string|null} [input.sessionId] 当前 DSH 会话 id（/reset、换模式/preset 会变）
 * @param {string|null} [input.key] 会话 key（group:…/private:…）；null ⇒ 不计数，直接全量
 * @param {string|number|null} [input.wakeId] 本次唤醒标识（优先用现成的 wakeSeq，别另造）
 * @param {object} [input.counters] 调用方持有的计数记录（上一次调用返回的 counters）
 * @param {object} [input.config] `cfg.role`（injectEveryNWakes / injectDedupeWindowMs / allowStub）
 * @param {string} [input.fullText] 全量注入文本（角色卡按模式取用 + 截断后的结果）
 * @param {string} [input.textFingerprint] 预先算好的文本指纹（缺省按 fullText 现算）
 * @param {boolean} [input.forceFull] 强制本次全量（如控制台点了「重新注入人格」）
 * @param {number} [input.now] 假时钟（ms）；缺省 Date.now()
 * @returns {{ text: string, full: boolean, reason: string, key: string|null,
 *   signature: string, wakeId: string|null, record: object|null, counters: object }}
 *   `record` 是待提交的判定：调用方在**投递被接受**后交给 commitRoleInject；
 *   `counters` 带上本次的 pending，第二次构建请把它传回去以命中同一次唤醒。
 */
export function roleForWake(input = {}) {
  const {
    role: roleArg,
    roleState,
    cardSignature,
    sessionId = null,
    key = null,
    wakeId = null,
    counters,
    config,
    fullText = '',
    forceFull = false,
    now,
  } = input;

  const cfg = normalizeRoleInjectConfig(config);
  const store = normalizeRoleInjectCounters(counters);
  // roleState 兼容上游 readRoleState() 的返回形状，免得调用点为了传一个名字再包一层。
  const roleName = String(
    roleArg ?? (roleState && typeof roleState === 'object' ? roleState.role ?? '' : roleState ?? '')
  ).trim();
  const atMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const session = sessionId === undefined || sessionId === null ? null : String(sessionId);
  const normalizedWakeId = toText(wakeId);

  const base = {
    text: '',
    full: false,
    reason: '',
    key: key === undefined || key === null || key === '' ? null : String(key),
    signature: '',
    wakeId: normalizedWakeId,
    record: null,
    counters: store,
  };

  // ① 角色不存在：没有可注入的人格，返回空文本（且不消耗计数）。
  if (!roleName) return { ...base, reason: 'no-role' };

  const signature = roleInjectSignature({
    cardSignature,
    sessionId: session,
    textFingerprint: NUMBERLESS(input.textFingerprint)
      ? fingerprintRoleText(fullText)
      : String(input.textFingerprint),
  });
  base.signature = signature;

  // ② 卡片内容为空（文件缺失 / 该模式下无适用小节）：同样不该假装注入成功。
  const text = String(fullText ?? '');
  if (!text.trim()) return { ...base, reason: 'empty-card' };

  // ③ 不计数：没有会话 key（一次性投递、后台任务等）。
  if (!base.key) return { ...base, text, full: true, reason: 'no-key' };
  // ④ allowStub:false ⇒ 每次全量（等价 injectEveryNWakes=1），也直接跳过计数。
  if (!cfg.allowStub) return { ...base, text, full: true, reason: 'stub-disabled' };

  const every = cfg.injectEveryNWakes;
  const rec = normalizeRecord(store.sessions[base.key]);

  // ⑤ 同一次唤醒内的重复构建（投递 + 复核）：沿用上次判定，不重复消耗计数。
  const matched = matchWake(rec, normalizedWakeId, atMs, cfg.injectDedupeWindowMs, signature);
  if (matched) {
    const full = matched.full;
    return {
      ...base,
      text: full ? text : roleStubLine(roleName, every),
      full,
      reason: 'dedupe',
      // 复用判定 token：提交时按幂等处理，wakes 不会被推第二次。
      record: {
        token: matched.token,
        key: base.key,
        signature,
        wakeId: normalizedWakeId,
        wakes: matched.wakes,
        full,
        at: matched.at,
        dedupe: true,
      },
      // 计数记录原样返回：pending / 上次接受的身份都不能被这次重复构建改动。
      counters: store,
    };
  }

  const signatureChanged = rec.sig !== signature;
  const wakes = signatureChanged ? 1 : rec.wakes + 1;
  // 每 N 次唤醒一次全量：wakes = 1、1+N、1+2N… 全量，其余提醒。
  const dueFull = (wakes - 1) % every === 0;
  const full = signatureChanged || forceFull || every <= 1 || dueFull;
  const reason = signatureChanged
    ? (rec.sig === '' ? 'first' : 'signature-changed')
    : forceFull ? 'force-full'
      : every <= 1 ? 'always-full'
        : dueFull ? 'every-n' : 'stub';

  const token = `${atMs}:${wakes}:${normalizedWakeId ?? ''}:${every}:${signature}`;
  const record = {
    token,
    key: base.key,
    signature,
    wakeId: normalizedWakeId,
    wakes,
    full,
    at: atMs,
    dedupe: false,
  };
  // 只写 pending：已提交的 sig/wakes 必须等 commit(accepted) 才动，
  // 否则「构建了但没送出去」会被误记成已注入。
  const sessions = {
    ...store.sessions,
    [base.key]: {
      sig: rec.sig,
      wakes: rec.wakes,
      lastFull: rec.lastFull,
      lastWakeId: rec.lastWakeId,
      lastToken: rec.lastToken,
      lastAt: rec.lastAt,
      pending: {
        token,
        wakeId: normalizedWakeId,
        at: atMs,
        signature,
        full,
        wakes,
      },
    },
  };

  return {
    ...base,
    text: full ? text : roleStubLine(roleName, every),
    full,
    reason,
    record,
    counters: { version: ROLE_INJECT_COUNTERS_VERSION, sessions },
  };
}

/**
 * 推进计数——只在唤醒**被接受**后调用（commit）。纯函数：返回新的计数记录。
 *
 *  · accepted=false（投递被拒 / 被跳过 / 入队但未真正投递 / 抛错）：已提交计数原样保留，
 *    只丢掉这次的 pending ⇒ 下一次重算仍得出「该全量就全量」。首次全量失败不会被
 *    误记成「已经注入过」。
 *  · accepted=true：推进 wakes / lastFull / lastWakeId；同一 token 重复提交幂等
 *    （dedupe 命中的 record 也带同一个 token），所以「投递 + 复核」两次 commit
 *    也只消耗一次计数。
 *
 * @param {object} counters 当前计数记录
 * @param {object} record roleForWake 返回的 record（也接受整个判定对象）
 * @param {{ accepted?: boolean }} [options]
 */
export function commitRoleInject(counters, record, options = {}) {
  const store = normalizeRoleInjectCounters(counters);
  const accepted = options.accepted !== false;
  const target = record && typeof record === 'object' && record.record ? record.record : record;
  if (!target || typeof target !== 'object' || !target.key) return store;
  const key = String(target.key);
  const rec = normalizeRecord(store.sessions[key]);
  const sessions = { ...store.sessions };

  if (!accepted) {
    sessions[key] = { ...rec, pending: null };
    return { version: ROLE_INJECT_COUNTERS_VERSION, sessions };
  }

  // 幂等：同一次唤醒（dedupe 复用的 token，或同一 token 被提交两次）只推一次。
  if (rec.lastToken !== null && rec.lastToken === String(target.token ?? '')) {
    sessions[key] = { ...rec, pending: null };
    return { version: ROLE_INJECT_COUNTERS_VERSION, sessions };
  }

  sessions[key] = {
    sig: String(target.signature ?? ''),
    wakes: toCount(target.wakes),
    lastFull: target.full === true,
    lastWakeId: toText(target.wakeId),
    lastToken: String(target.token ?? ''),
    lastAt: Number.isFinite(Number(target.at)) ? Number(target.at) : 0,
    pending: null,
  };
  return { version: ROLE_INJECT_COUNTERS_VERSION, sessions };
}

/** 只读诊断：某会话当前已接受的唤醒计数（没有则 0）。 */
export function roleInjectWakeCount(counters, key) {
  const store = normalizeRoleInjectCounters(counters);
  if (key === undefined || key === null) return 0;
  return normalizeRecord(store.sessions[String(key)]).wakes;
}

/**
 * 便利封装：把 peek/commit 两步套在同一个可持有对象上，方便调用点接线。
 * 仍然不做 I/O；`counters` 由调用方取走自己决定是否持久化（默认不必）。
 */
export function createRoleInjector({ counters, config, now } = {}) {
  let state = normalizeRoleInjectCounters(counters);
  const clock = typeof now === 'function' ? now : () => Date.now();
  return {
    get counters() { return state; },
    peek(input = {}) {
      const decision = roleForWake({
        ...input,
        counters: state,
        config: input.config === undefined ? config : input.config,
        now: input.now === undefined ? clock() : input.now,
      });
      state = decision.counters;
      return decision;
    },
    commit(decision, opts = {}) {
      state = commitRoleInject(state, decision, { accepted: opts.accepted !== false });
      return state;
    },
    snapshot() {
      return JSON.parse(JSON.stringify(state));
    },
  };
}
