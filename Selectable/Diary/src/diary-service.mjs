/**
 * 鱼缸日记（Fish Diary）服务层。
 *
 * 职责：把原本写死在 `src/bridge.js` 里的日记逻辑收拢成一个**路径可注入**的服务。
 * 这里只做业务，不做注册；注册（工具/路由/控制台）由 `index.mjs` 通过暂存区完成。
 *
 * ── 路径契约（Codex R2 裁决，唯一来源）─────────────────────────────────────
 * 全部由宿主显式提供，**不接受任何来自 HTTP 请求的路径参数**：
 *   diaryRoot   必填。正文位置 = `<diaryRoot>/Fish Diary/`（由 diary-store 内部拼）。
 *   stateDir    必填。派生：usageFile、backups、audit、config 全部落在它下面。
 *     · usageFile = `<stateDir>/diary-usage.json`
 *     · backup    = `{ dir: <stateDir>/diary-backups }`（**必须**用 store 认识的 backup.dir）
 *     · audit     = `dirname(usageFile)/diary-audit.jsonl`（store 的 auditTarget() 派生，
 *                   不是可单独注入的字段；这里如实按同一规则算，保证两侧同一份文件）
 *     · config    = `<stateDir>/diary-config.json`（热重读）
 *
 * 为什么 audit 不能自己挑路径：`diary-store.mjs` 的 `auditTarget()` 写死为
 * `dirname(usageTarget())/diary-audit.jsonl`。控制台审计、备份清理与 store 必须
 * **同一套映射**，否则会出现"控制台看到一行、store 又写一行到别处"的分叉。
 * 因此本模块把 usageFile 锚在 stateDir，audit 由它派生。
 *
 * ── 行为保留（不得改变）──────────────────────────────────────────────────
 *   · 配置热关闭：`diary-config.json` **每次调用重读**，控制台一关，下一次工具调用
 *     立刻 403，不需要重启（既有语义，不是新增）。
 *   · 隐私：**控制台 / 状态 / 审计** 的对外投影只含元数据，永不返回正文。
 *     注意这条**不**适用于日记读取工具本身 —— `qq_diary_read` 的合法正文返回是
 *     既有功能，不能被"永不返回正文"这句话误删。
 *   · 错误码/HTTP 状态映射、快照冲突、备份与额度语义原样。
 *   · store 的并发保护只有进程内 inFlight（同文件串行）——**要求单实例**。
 */
import fs from 'node:fs';
import path from 'node:path';

import { createDiaryStore, DIARY_FILES } from './core/diary-store.mjs';
import {
  loadDiaryConfig, saveDiaryConfig, mergeDiaryConfig, diaryEffectiveLimits
} from './core/diary-config.mjs';
// 中性 HTTP 上限属**基础**（机制层），从包根 shared/ 导入，不在模块目录内复制一份。
import { HTTP_MAX_BODY_BYTES } from '../../../shared/core/http-limits.mjs';

/** store 的稳定错误码 → HTTP 状态码。端点层只映射，不改文案、不吞成成功。 */
export const DIARY_HTTP_STATUS = Object.freeze({
  'bad-which': 400, 'bad-text': 400, 'bad-mode': 400, 'bad-sha256': 400,
  'bad-edit': 400, 'bad-edit-op': 400, 'bad-edit-range': 400, 'line-out-of-range': 400,
  'overlap': 400, 'mixed-edit-kinds': 400, 'bad-backup-id': 400, 'bad-path': 400, 'bad-root': 400,
  'not-found': 404,
  'ambiguous-match': 409, 'stale-snapshot': 409, 'busy': 409,
  'write-too-large': 413, 'file-too-large': 413,
  'daily-write-limit': 429,
  'path-escape': 403,
  'usage-unreadable': 503,
  'backup-failed': 500
});

/** 读一页的上限（store 只认字节 offset，行号换算靠翻页，64 页兜底防死循环）。 */
export const DIARY_READ_PAGE_CAP = 64;

/** which 只接受两个固定值，先于 store 校验，给出稳定错误码。 */
export function diaryWhichOf(raw) {
  const which = typeof raw === 'string' ? raw.trim() : '';
  if (which === 'notebook' || which === 'privy') return which;
  const error = new Error(`which 只能是 notebook/privy，收到：${String(raw)}`);
  error.code = 'bad-which';
  throw error;
}

/** 端点层自造错误走同一通道，保证 4 个端点只有一套错误体。 */
export function diaryEndpointError(code, message, extra) {
  const error = new Error(message);
  error.code = code;
  if (extra && typeof extra === 'object') Object.assign(error, extra);
  return error;
}

export function diaryHttpStatus(code) {
  return DIARY_HTTP_STATUS[code] ?? 500;
}

/** 稳定错误体：code 永远存在，error 用 store 原文。 */
export function diaryErrorBody(error) {
  const code = typeof error?.code === 'string' && error.code ? error.code : 'internal-error';
  const body = { ok: false, code, error: error?.message ?? String(error) };
  if (error?.usageCorrupt === true) body.usageCorrupt = true;
  if (typeof error?.ioCode === 'string') body.ioCode = error.ioCode;
  if (typeof error?.path === 'string') body.path = error.path;
  return { body, status: diaryHttpStatus(code) };
}

const DIARY_LINE_EDIT_OPS = Object.freeze(['replaceLines', 'insertBefore', 'insertAfter', 'deleteLines']);
const DIARY_TEXT_EDIT_OPS = Object.freeze(['replaceText']);

/** edit 请求体归一：edits 数组直通；扁平单次编辑归一成数组。 */
export function diaryCollectEdits(body) {
  if (Array.isArray(body.edits)) {
    if (body.edits.length === 0) throw diaryEndpointError('bad-edit', 'edits 必须是非空数组');
    return body.edits;
  }
  if (typeof body.oldText === 'string' && typeof body.op !== 'string') {
    return [{ op: 'replaceText', oldText: body.oldText, newText: body.newText, replaceAll: body.replaceAll }];
  }
  const op = typeof body.op === 'string' ? body.op : '';
  if (DIARY_LINE_EDIT_OPS.includes(op)) {
    const item = { op };
    if (op === 'replaceLines' || op === 'deleteLines') { item.start = body.start; item.end = body.end; }
    else { item.line = body.line; }
    if (op !== 'deleteLines') item.text = body.text;
    return [item];
  }
  if (DIARY_TEXT_EDIT_OPS.includes(op)) {
    return [{ op, oldText: body.oldText, newText: body.newText, replaceAll: body.replaceAll }];
  }
  throw diaryEndpointError('bad-edit',
    'edit 需要 edits 数组，或带合法 op 的单次编辑（replaceLines/insertBefore/insertAfter/deleteLines/replaceText）');
}

/** afterLine 超出总行数时的空页（**不**回落到第一页，否则调用方会误判并重复追加）。 */
export function diaryBeyondEndPage(page, target, totalLines) {
  return {
    ...page, text: '', lineCount: 0,
    startLine: totalLines + 1, endLine: totalLines, totalLines,
    offset: Number.isFinite(Number(page.nextOffset)) ? page.nextOffset : 0,
    hasMore: false, overlongLine: false, afterLine: target, afterLineBeyondEnd: true,
    note: totalLines === 0
      ? `afterLine=${target} 超出文件总行数 0（日记本还是空的）：本页为空，不是「读到了第 ${target} 行」。`
      : `afterLine=${target} 超出文件总行数 ${totalLines}：本页为空。要读最后一段请把 afterLine 调到 1~${totalLines}，或改用 offset 分页。`
  };
}

/** 按 1-based 行号读：翻页找到覆盖行号的页，再把该行之前的裁掉。 */
export function diaryReadFromLine(store, which, afterLineRaw, pageOptions) {
  const afterLine = Number(afterLineRaw);
  if (!Number.isFinite(afterLine) || afterLine < 1) {
    throw diaryEndpointError('bad-edit-range', `afterLine 必须是 >=1 的整数（1-based 行号），收到：${String(afterLineRaw)}`);
  }
  const target = Math.trunc(afterLine);
  let offset = 0;
  for (let page = 0; page < DIARY_READ_PAGE_CAP; page += 1) {
    const cur = store.read(which, { ...pageOptions, offset });
    const totalLines = Number.isFinite(Number(cur.totalLines)) ? Number(cur.totalLines) : 0;
    if (target > totalLines) {
      let last = cur;
      for (let rest = 0; rest < DIARY_READ_PAGE_CAP && last.hasMore; rest += 1) {
        const next = store.read(which, { ...pageOptions, offset: last.nextOffset });
        if (next.startLine === 0) break;
        last = next;
      }
      return diaryBeyondEndPage(last, target, totalLines);
    }
    if (cur.startLine === 0) return cur;
    if (target >= cur.startLine && target <= cur.endLine) {
      const skip = target - cur.startLine;
      if (skip === 0) return cur;
      const pieces = cur.text.split('\n');
      const kept = pieces.slice(skip);
      const trailingBlank = kept.length > 0 && kept[kept.length - 1] === '';
      return { ...cur, text: kept.join('\n'), lineCount: kept.length - (trailingBlank ? 1 : 0), startLine: target };
    }
    if (!cur.hasMore) return cur;
    offset = cur.nextOffset;
  }
  return store.read(which, { ...pageOptions, offset });
}

/**
 * 创建日记服务。
 *
 * @param {object} options
 * @param {string} options.diaryRoot  必填，正文根（正文落在 `<diaryRoot>/Fish Diary/`）
 * @param {string} options.stateDir   必填，派生 usage/backup/audit/config 的宿主目录
 * @param {object} [options.fs]       fs 替身（测试用）
 * @param {Function} [options.logger]
 * @returns {object} 服务实例
 */
export function createDiaryService(options = {}) {
  const fsLike = options.fs ?? fs;
  const log = typeof options.logger === 'function' ? options.logger : () => {};

  if (typeof options.diaryRoot !== 'string' || options.diaryRoot === '') {
    throw new Error('createDiaryService: diaryRoot 必填（宿主必须显式提供数据根）');
  }
  if (typeof options.stateDir !== 'string' || options.stateDir === '') {
    throw new Error('createDiaryService: stateDir 必填（宿主必须显式提供状态目录）');
  }

  // 路径必须由宿主**显式**提供且为绝对路径：不做 cwd 兜底、不接受请求提供。
  // 相对路径会让"当前工作目录"悄悄决定数据位置，等于一次启动就换一个账本。
  if (!path.isAbsolute(options.diaryRoot)) {
    throw new Error(`createDiaryService: diaryRoot 必须是绝对路径，收到：${options.diaryRoot}`);
  }
  if (!path.isAbsolute(options.stateDir)) {
    throw new Error(`createDiaryService: stateDir 必须是绝对路径，收到：${options.stateDir}`);
  }
  const diaryRoot = path.resolve(options.diaryRoot);
  const stateDir = path.resolve(options.stateDir);
  const configPath = path.join(stateDir, 'diary-config.json');
  const usagePath = path.join(stateDir, 'diary-usage.json');
  const backupDir = path.join(stateDir, 'diary-backups');
  // 与 store 的 auditTarget() 同一条派生规则，保证两侧写同一份文件。
  const auditPath = path.join(path.dirname(usagePath), 'diary-audit.jsonl');

  let storeSingleton = null;
  let storeLimitsKey = '';

  /**
   * 读配置（热重读）。
   *
   * loadDiaryConfig 在「手改配置把 maxPayloadBytes 写到 HTTP 上限之上」时会降级返回，
   * 并带上 configuredMaxPayloadBytes / notice —— 这两个字段必须原样传到端点层，
   * 否则控制台无法回显「你配的是 X，实际按 Y 生效」。
   */
  function readConfig() {
    try {
      return loadDiaryConfig({ file: configPath, fs: fsLike });
    } catch (error) {
      return {
        config: {
          enabled: true, tools: { read: true, edit: true, write: true, delete: true },
          limits: { maxPayloadBytes: HTTP_MAX_BODY_BYTES }
        },
        source: 'default', corrupt: true, error: String(error?.message ?? error)
      };
    }
  }

  function limitsOf(config) {
    const limits = config?.limits ?? {};
    const pick = (v) => (Number.isFinite(Number(v)) ? Number(v) : undefined);
    return {
      ...(pick(limits.maxFileBytes) !== undefined ? { maxFileBytes: pick(limits.maxFileBytes) } : {}),
      ...(pick(limits.maxPayloadBytes) !== undefined ? { maxPayloadBytes: pick(limits.maxPayloadBytes) } : {}),
      ...(pick(limits.dailyWrites) !== undefined ? { dailyWrites: pick(limits.dailyWrites) } : {}),
      ...(pick(limits.backupKeep) !== undefined ? { backupKeep: pick(limits.backupKeep) } : {})
    };
  }

  /** 单例：store 的并发保护是进程内 inFlight，每次新建会让 busy 失效。 */
  function buildStore() {
    const { config } = readConfig();
    const limits = limitsOf(config);
    const key = JSON.stringify(limits);
    if (!storeSingleton || key !== storeLimitsKey) {
      storeSingleton = createDiaryStore({
        root: diaryRoot,
        limits,
        usageFile: usagePath,
        backup: { dir: backupDir }
      });
      storeLimitsKey = key;
    }
    return storeSingleton;
  }

  /** 配置改动后清空单例，下次调用按新限额重建（同一次请求内生效）。 */
  function invalidateStore() {
    storeSingleton = null;
    storeLimitsKey = '';
  }

  /** 追加一行审计（只有元数据，绝不含正文）。best-effort。 */
  function appendAudit(entry) {
    try {
      fsLike.mkdirSync(path.dirname(auditPath), { recursive: true });
      const line = `${JSON.stringify({ at: Date.now(), ...entry })}\n`;
      const flags = fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_WRONLY;
      const fd = fsLike.openSync(auditPath, flags, 0o644);
      try {
        fsLike.writeSync(fd, Buffer.from(line, 'utf8'), 0, Buffer.byteLength(line), null);
      } finally {
        try { fsLike.closeSync(fd); } catch { /* best-effort */ }
      }
    } catch { /* 审计失败不该让已成功的操作变失败 */ }
  }

  /**
   * 原子写 usage 计数文件（reset-usage 用）。
   *
   * store 没有 resetUsage（它的分配是只增的 allocateUsage），而「重置今日计数」是控制台
   * 既有功能。这里按 store 的**同一份文件格式**写回（schemaVersion 1 + days），
   * 保证 store 下一次 readUsage 读到的是同一套语义。
   *
   * @param {object} usageSchema { schemaVersion: 1, days: { [day]: { notebook, privy } } }
   */
  function writeUsage(usageSchema) {
    fsLike.mkdirSync(path.dirname(usagePath), { recursive: true });
    const tmp = `${usagePath}.${process.pid}.${Date.now()}.tmp`;
    fsLike.writeFileSync(tmp, `${JSON.stringify(usageSchema)}\n`, { encoding: 'utf8', mode: 0o600 });
    fsLike.renameSync(tmp, usagePath);
  }

  /**
   * 读 usage 计数（reset-usage 用）：损坏时按空表处理（重置正是从损坏里恢复的手段），
   * 真正的 IO 错误照实抛出，不伪装成「没有计数」。
   */
  function readUsageForReset() {
    try {
      const raw = fsLike.readFileSync(usagePath, 'utf8');
      const parsed = JSON.parse(String(raw).replace(/^\uFEFF/, ''));
      if (parsed && parsed.schemaVersion === 1 && parsed.days
        && typeof parsed.days === 'object' && !Array.isArray(parsed.days)) {
        return { schemaVersion: 1, days: { ...parsed.days } };
      }
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return { schemaVersion: 1, days: {} };
      if (!(error instanceof SyntaxError)) throw error;
    }
    return { schemaVersion: 1, days: {} };
  }

  /** 北京自然日键（与 diary-store 的 beijingDayKey 同义）。 */
  function beijingDayKey(nowMs = Date.now()) {
    return new Date(Number(nowMs) + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }

  /** 清理某个 which 的备份，只保留最近 keep 份。best-effort。 */
  function pruneBackups(store, which, keep) {
    const limit = Math.max(1, Math.trunc(Number(keep) || 1));
    const dir = path.join(backupDir, which);
    let removed = 0;
    for (const entry of store.listBackups(which).slice(limit)) {
      try { fsLike.unlinkSync(path.join(dir, entry.id)); removed += 1; } catch { /* best-effort */ }
    }
    return removed;
  }

  return {
    /** 只读路径投影，便于诊断与测试断言。 */
    paths: Object.freeze({
      diaryRoot, stateDir, configPath, usagePath, backupDir, auditPath,
      // 文件名事实来源是 diary-store 的 DIARY_FILES，不在这里另造一套名字。
      notebook: path.join(diaryRoot, 'Fish Diary', DIARY_FILES.notebook),
      privy: path.join(diaryRoot, 'Fish Diary', DIARY_FILES.privy)
    }),
    readConfig,
    configSnapshot: () => readConfig(),
    buildStore,
    invalidateStore,
    appendAudit,
    pruneBackups,
    writeUsage,
    readUsageForReset,
    beijingDayKey,
    /** 供端点层直接复用的纯函数。 */
    diaryWhichOf,
    diaryCollectEdits,
    diaryReadFromLine,
    diaryErrorBody,
    diaryEndpointError,
    diaryHttpStatus,
    mergeConfig: (current, patch) => mergeDiaryConfig(current, patch),
    saveConfig: (config) => saveDiaryConfig({ file: configPath, config, fs: fsLike }),
    // 第二参数必须透传：手改配置把 maxPayloadBytes 写到 HTTP 上限之上时，
    // loadDiaryConfig 只把这个「用户原本写进文件的值」放在 configuredMaxPayloadBytes 里，
    // 丢掉它就无法回显「你配的是 X，实际按 Y 生效」，capped 也永远算不出来。
    effectiveLimits: (config, configuredMaxPayload) => diaryEffectiveLimits(config, configuredMaxPayload),
    HTTP_MAX_BODY_BYTES
  };
}

export default createDiaryService;
