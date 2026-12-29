import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const FALLBACK_ROOT = path.resolve(MODULE_DIR, '..', '..');

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const MAX_PENDING_PER_KEY = 50;
const MAX_FUTURE_MS = 400 * 24 * 60 * 60 * 1000;
const MIN_FUTURE_MS = 5 * 1000;
const VALID_REPEATS = new Set(['none', 'daily', 'weekly', 'weekdays', 'monthly', 'yearly']);

/**
 * 兼容宿主传入的 hostPaths（projectRoot / basicRoot / configFile / stateDir）或旧式字符串 rootDir。
 */
export function resolveReminderPaths(hostPathsOrRoot) {
  if (typeof hostPathsOrRoot === 'string' && hostPathsOrRoot.trim()) {
    const root = hostPathsOrRoot.trim();
    return {
      rootDir: root,
      configFile: path.join(root, 'config.json'),
      storePath: path.join(root, 'state', 'reminders.json'),
    };
  }
  const hp = (hostPathsOrRoot && typeof hostPathsOrRoot === 'object') ? hostPathsOrRoot : {};
  const rootDir = hp.basicRoot || hp.projectRoot || hp.rootDir || FALLBACK_ROOT;
  const configFile = hp.configFile || path.join(rootDir, 'config.json');
  const storePath = hp.stateDir
    ? path.join(hp.stateDir, 'reminders.json')
    : path.join(rootDir, 'state', 'reminders.json');
  return { rootDir, configFile, storePath };
}

export function getStorePath(hostPathsOrRoot) {
  return resolveReminderPaths(hostPathsOrRoot).storePath;
}

export function loadBridgeConfig(hostPathsOrRoot) {
  const { configFile } = resolveReminderPaths(hostPathsOrRoot);
  try {
    return JSON.parse(fs.readFileSync(configFile, 'utf8'));
  } catch {
    return {};
  }
}

export function isAllowedReminderKey(key, bridgeCfg = {}) {
  const k = String(key || '').trim();
  const m = /^(group|private):(\d+)$/.exec(k);
  if (!m) return { ok: false, error: 'key 格式必须为 group:<群号> 或 private:<QQ号>' };
  const [, kind, id] = m;
  if (kind === 'group') {
    const allowed = Array.isArray(bridgeCfg.allowedGroups)
      ? bridgeCfg.allowedGroups.map((x) => String(x))
      : [];
    if (allowed.length && !allowed.includes(id)) {
      return { ok: false, error: `群 ${id} 不在允许白名单内` };
    }
    return { ok: true, kind, id, key: k };
  }
  const owner = String(bridgeCfg.ownerQQ || '').trim();
  const allowedPriv = Array.isArray(bridgeCfg.allowedPrivateUsers)
    ? bridgeCfg.allowedPrivateUsers.map((x) => String(x))
    : [];
  if (id === owner || allowedPriv.includes(id)) {
    return { ok: true, kind, id, key: k };
  }
  return { ok: false, error: `私聊 ${id} 不在允许白名单内` };
}

export function loadStore(hostPathsOrRoot) {
  const p = getStorePath(hostPathsOrRoot);
  try {
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (raw && Array.isArray(raw.items)) return raw;
  } catch {}
  return { version: 1, items: [] };
}

export function saveStore(hostPathsOrRoot, store) {
  const p = getStorePath(hostPathsOrRoot);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, p);
}

export function getBeijingParts(ms) {
  const d = new Date(Number(ms) + BEIJING_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    dayOfWeek: d.getUTCDay(),
  };
}

export function daysInMonth(year, month1Based) {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

export function beijingToUtcMs(year, month1Based, day, hour = 9, minute = 0, second = 0) {
  const clampedDay = Math.min(day, daysInMonth(year, month1Based));
  return Date.UTC(year, month1Based - 1, clampedDay, hour, minute, second) - BEIJING_OFFSET_MS;
}

export function formatBeijingTime(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return '未知';
  const p = getBeijingParts(n);
  const pad = (v) => String(v).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
}

export function formatRemaining(dueAtMs, nowMs = Date.now()) {
  const diff = Math.max(0, Number(dueAtMs) - nowMs);
  const sec = Math.round(diff / 1000);
  if (sec < 60) return `${sec}秒后`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}分钟后`;
  const hours = Math.floor(min / 60);
  const remMin = min % 60;
  if (hours < 24) return remMin ? `${hours}小时${remMin}分钟后` : `${hours}小时后`;
  const days = Math.floor(hours / 24);
  const remH = hours % 24;
  return remH ? `${days}天${remH}小时后` : `${days}天后`;
}

export function parseDueTime({ delayMinutes, triggerAt }, nowMs = Date.now()) {
  if (delayMinutes !== undefined && delayMinutes !== null && delayMinutes !== '') {
    const num = Number(delayMinutes);
    if (!Number.isFinite(num) || num <= 0) {
      return { ok: false, error: 'delayMinutes 必须是大于 0 的数字' };
    }
    const dueAt = Math.round(nowMs + num * 60 * 1000);
    if (dueAt - nowMs < MIN_FUTURE_MS) return { ok: false, error: '提醒时间至少要在 5 秒后' };
    if (dueAt - nowMs > MAX_FUTURE_MS) return { ok: false, error: '提醒时间不能超过 400 天' };
    return { ok: true, dueAt };
  }

  const raw = String(triggerAt || '').trim();
  if (!raw) {
    return { ok: false, error: '请提供 delayMinutes（相对分钟数）或 triggerAt（北京时间，如 2027-01-01 20:00）' };
  }

  // Case 1: HH:MM or HH:MM:SS (Beijing time; rolls to next day if already passed)
  const hmOnly = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw);
  if (hmOnly) {
    const hh = Number(hmOnly[1]);
    const mm = Number(hmOnly[2]);
    const ss = Number(hmOnly[3] || 0);
    if (hh > 23 || mm > 59 || ss > 59) return { ok: false, error: `无效时间：${raw}` };
    const bjNow = getBeijingParts(nowMs);
    let targetUtc = beijingToUtcMs(bjNow.year, bjNow.month, bjNow.day, hh, mm, ss);
    if (targetUtc <= nowMs + MIN_FUTURE_MS) {
      targetUtc += 24 * 60 * 60 * 1000;
    }
    return { ok: true, dueAt: targetUtc };
  }

  // Case 2: YYYY-MM-DD HH:MM(:SS) or YYYY/MM/DD HH:MM(:SS) without timezone -> Beijing UTC+8
  const fullLocal = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw);
  if (fullLocal) {
    const [, y, mo, d, hh, mm, ss = '0'] = fullLocal;
    const year = Number(y), month = Number(mo), day = Number(d);
    const hour = Number(hh), minute = Number(mm), second = Number(ss);
    if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) || hour > 23 || minute > 59 || second > 59) {
      return { ok: false, error: `无效日期时间：${raw}` };
    }
    const dueAt = Date.UTC(year, month - 1, day, hour, minute, second) - BEIJING_OFFSET_MS;
    if (!Number.isFinite(dueAt)) return { ok: false, error: `无法解析时间：${raw}` };
    if (dueAt - nowMs < MIN_FUTURE_MS) return { ok: false, error: `提醒时间 ${formatBeijingTime(dueAt)} 已过期，请指定未来时间` };
    if (dueAt - nowMs > MAX_FUTURE_MS) return { ok: false, error: '提醒时间不能超过 400 天' };
    return { ok: true, dueAt };
  }

  // Case 3: ISO 8601 with explicit timezone offset / Z
  const parsed = Date.parse(raw);
  if (Number.isFinite(parsed)) {
    if (parsed - nowMs < MIN_FUTURE_MS) return { ok: false, error: `提醒时间 ${formatBeijingTime(parsed)} 已过期，请指定未来时间` };
    if (parsed - nowMs > MAX_FUTURE_MS) return { ok: false, error: '提醒时间不能超过 400 天' };
    return { ok: true, dueAt: parsed };
  }

  return { ok: false, error: `无法解析时间 "${raw}"，请使用 "YYYY-MM-DD HH:MM" 或 "HH:MM"（北京时间）或 delayMinutes` };
}

export function computeNextDueAt(dueAtMs, repeat, nowMs = Date.now(), anchor = {}) {
  if (!repeat || repeat === 'none') return null;
  let next = Number(dueAtMs);
  const stepDay = 24 * 60 * 60 * 1000;
  if (repeat === 'daily') {
    while (next <= nowMs + 1000) next += stepDay;
    return next;
  }
  if (repeat === 'weekly') {
    while (next <= nowMs + 1000) next += 7 * stepDay;
    return next;
  }
  if (repeat === 'weekdays') {
    while (next <= nowMs + 1000) {
      next += stepDay;
      const bjDay = getBeijingParts(next).dayOfWeek;
      if (bjDay === 0) next += stepDay;
      else if (bjDay === 6) next += 2 * stepDay;
    }
    return next;
  }
  if (repeat === 'monthly') {
    const p = getBeijingParts(next);
    let y = p.year;
    let m = p.month;
    const anchorDay = Number(anchor.anchorDay || p.day);
    while (next <= nowMs + 1000) {
      m += 1;
      if (m > 12) {
        m = 1;
        y += 1;
      }
      next = beijingToUtcMs(y, m, anchorDay, p.hour, p.minute, p.second);
    }
    return next;
  }
  if (repeat === 'yearly') {
    const p = getBeijingParts(next);
    let y = p.year;
    const anchorMonth = Number(anchor.anchorMonth || p.month);
    const anchorDay = Number(anchor.anchorDay || p.day);
    while (next <= nowMs + 1000) {
      y += 1;
      next = beijingToUtcMs(y, anchorMonth, anchorDay, p.hour, p.minute, p.second);
    }
    return next;
  }
  return null;
}

export function createReminder(hostPathsOrRoot, params = {}, { nowMs = Date.now() } = {}) {
  const bridgeCfg = loadBridgeConfig(hostPathsOrRoot);
  const keyCheck = isAllowedReminderKey(params.key, bridgeCfg);
  if (!keyCheck.ok) return { ok: false, error: keyCheck.error };

  const content = String(params.content || '').trim();
  if (!content) return { ok: false, error: '提醒内容 content 不能为空' };
  if (content.length > 300) return { ok: false, error: '提醒内容不能超过 300 字' };

  const repeat = String(params.repeat || 'none').trim().toLowerCase();
  if (!VALID_REPEATS.has(repeat)) {
    return { ok: false, error: 'repeat 必须是 none / daily / weekly / weekdays / monthly / yearly 之一' };
  }

  const timeRes = parseDueTime(params, nowMs);
  if (!timeRes.ok) return { ok: false, error: timeRes.error };

  const mentionUserId = String(params.mentionUserId || '').trim();
  if (mentionUserId && !/^\d{5,15}$/.test(mentionUserId)) {
    return { ok: false, error: 'mentionUserId 必须是纯数字 QQ 号' };
  }
  const mentionName = String(params.mentionName || '').trim().slice(0, 40);

  const store = loadStore(hostPathsOrRoot);
  const pendingForKey = store.items.filter((i) => i.key === keyCheck.key && i.status === 'pending');
  if (pendingForKey.length >= MAX_PENDING_PER_KEY) {
    return { ok: false, error: `本会话待触发提醒已达上限（${MAX_PENDING_PER_KEY} 条），请先取消部分旧提醒` };
  }

  const bj = getBeijingParts(timeRes.dueAt);
  const item = {
    id: `rem_${crypto.randomBytes(4).toString('hex')}`,
    key: keyCheck.key,
    kind: keyCheck.kind,
    targetId: keyCheck.id,
    content,
    dueAt: timeRes.dueAt,
    repeat,
    ...(repeat === 'monthly' || repeat === 'yearly' ? { anchorMonth: bj.month, anchorDay: bj.day } : {}),
    mentionUserId: mentionUserId || '',
    mentionName: mentionName || '',
    status: 'pending',
    createdAt: nowMs,
    firedCount: 0,
    lastFiredAt: null,
  };

  store.items.push(item);
  const active = store.items.filter((i) => i.status === 'pending');
  const archived = store.items.filter((i) => i.status !== 'pending').slice(-200);
  store.items = [...archived, ...active];
  saveStore(hostPathsOrRoot, store);

  return {
    ok: true,
    reminder: {
      ...item,
      triggerAtBeijing: formatBeijingTime(item.dueAt),
      remaining: formatRemaining(item.dueAt, nowMs),
    },
  };
}

export function listReminders(hostPathsOrRoot, { key, includeFired = false, nowMs = Date.now() } = {}) {
  const store = loadStore(hostPathsOrRoot);
  const k = String(key || '').trim();
  const list = store.items
    .filter((i) => (!k || i.key === k) && (includeFired ? true : i.status === 'pending'))
    .sort((a, b) => a.dueAt - b.dueAt)
    .map((i) => ({
      id: i.id,
      key: i.key,
      content: i.content,
      status: i.status,
      repeat: i.repeat,
      mentionUserId: i.mentionUserId || undefined,
      mentionName: i.mentionName || undefined,
      triggerAtBeijing: formatBeijingTime(i.dueAt),
      remaining: i.status === 'pending' ? formatRemaining(i.dueAt, nowMs) : undefined,
      firedCount: i.firedCount || 0,
    }));
  return { ok: true, count: list.length, reminders: list };
}

export function cancelReminders(hostPathsOrRoot, { key, id, keyword } = {}) {
  const k = String(key || '').trim();
  const idClean = String(id || '').trim();
  const kwClean = String(keyword || '').trim().toLowerCase();
  if (!idClean && !kwClean) {
    return { ok: false, error: '请提供要取消的提醒 id 或关键词 keyword' };
  }

  const store = loadStore(hostPathsOrRoot);
  const cancelled = [];
  for (const item of store.items) {
    if (item.status !== 'pending') continue;
    if (k && item.key !== k) continue;
    const matchId = idClean && item.id === idClean;
    const matchKw = kwClean && item.content.toLowerCase().includes(kwClean);
    if (matchId || matchKw) {
      item.status = 'cancelled';
      item.cancelledAt = Date.now();
      cancelled.push({ id: item.id, content: item.content, triggerAtBeijing: formatBeijingTime(item.dueAt) });
    }
  }
  if (!cancelled.length) {
    return { ok: false, error: '未找到匹配的待触发提醒' };
  }
  saveStore(hostPathsOrRoot, store);
  return { ok: true, cancelledCount: cancelled.length, cancelled };
}
