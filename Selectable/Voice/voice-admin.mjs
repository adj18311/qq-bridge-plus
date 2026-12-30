import fs from 'node:fs';
import path from 'node:path';

export function beijingDay(ts = Date.now()) {
  return new Date(ts + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

export function maskSecret(value) {
  const s = String(value ?? '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}****`;
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

function escapeTomlString(value) {
  return String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r|\n/g, '');
}

function readTomlStringField(text, key) {
  const re = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, 'm');
  const m = re.exec(text);
  return m ? m[1] : '';
}

function upsertTomlStringField(text, key, value) {
  const line = `${key} = "${escapeTomlString(value)}"`;
  const re = new RegExp(`^(\\s*)${key}\\s*=\\s*"[^"]*"(.*)$`, 'm');
  if (re.test(text)) {
    return text.replace(re, `$1${line}$2`);
  }
  const engineRe = /^\[engine\]\s*$/m;
  if (engineRe.test(text)) {
    return text.replace(engineRe, `[engine]\n${line}`);
  }
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  return `${text.replace(/\s*$/, '')}${nl}${line}${nl}`;
}

export function readVolcanoConfig(serviceDir) {
  const dir = String(serviceDir || '').trim();
  if (!dir) {
    return { configured: false, exists: false, configPath: '', appId: '', accessKeyMasked: '', hasAccessKey: false, resource: 'seed-icl-2.0' };
  }
  const configPath = path.join(dir, 'config.toml');
  if (!fs.existsSync(configPath)) {
    return { configured: true, exists: false, configPath, appId: '', accessKeyMasked: '', hasAccessKey: false, resource: 'seed-icl-2.0' };
  }
  const text = fs.readFileSync(configPath, 'utf8');
  const appId = readTomlStringField(text, 'cloud_app_id');
  const accessKey = readTomlStringField(text, 'cloud_access_key');
  const resource = readTomlStringField(text, 'cloud_resource') || 'seed-icl-2.0';
  return {
    configured: true,
    exists: true,
    configPath,
    appId,
    accessKeyMasked: maskSecret(accessKey),
    hasAccessKey: accessKey.length > 0,
    resource
  };
}

export function updateVolcanoConfig(serviceDir, { appId, accessKey, resource } = {}) {
  const dir = String(serviceDir || '').trim();
  if (!dir) throw new Error('未配置云端语音服务目录（serviceDir）');
  const configPath = path.join(dir, 'config.toml');
  if (!fs.existsSync(configPath)) throw new Error(`未找到 config.toml：${configPath}`);
  let text = fs.readFileSync(configPath, 'utf8');
  if (typeof appId === 'string') text = upsertTomlStringField(text, 'cloud_app_id', appId.trim());
  if (typeof accessKey === 'string' && accessKey.trim() !== '') {
    text = upsertTomlStringField(text, 'cloud_access_key', accessKey.trim());
  }
  if (typeof resource === 'string' && resource.trim() !== '') {
    text = upsertTomlStringField(text, 'cloud_resource', resource.trim());
  }
  const tmp = `${configPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, configPath);
  return readVolcanoConfig(dir);
}

function emptyBucket(day = '') {
  return {
    ...(day ? { day } : {}),
    calls: 0,
    cachedCalls: 0,
    billedCalls: 0,
    chars: 0,
    billedChars: 0,
    estimatedCostCNY: 0
  };
}

function round4(n) {
  return Math.round((Number(n) || 0) * 10000) / 10000;
}

export function createVoiceUsageStore(stateDir) {
  const filePath = path.join(stateDir, 'voice-tts-usage.json');

  function loadRaw() {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (raw && typeof raw === 'object') return raw;
    } catch {}
    return { version: 1, today: emptyBucket(beijingDay()), total: emptyBucket() };
  }

  function saveRaw(doc) {
    fs.mkdirSync(stateDir, { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, filePath);
  }

  function ensureToday(doc, now = Date.now()) {
    const day = beijingDay(now);
    if (!doc.today || doc.today.day !== day) {
      doc.today = emptyBucket(day);
    }
    if (!doc.total || typeof doc.total !== 'object') {
      doc.total = emptyBucket();
    }
    return doc;
  }

  return {
    read(pricePerKChar = 0) {
      const doc = ensureToday(loadRaw());
      const price = Number.isFinite(Number(pricePerKChar)) && Number(pricePerKChar) >= 0 ? Number(pricePerKChar) : 0;
      return {
        day: doc.today.day,
        pricePerKChar: price,
        today: {
          ...doc.today,
          estimatedCostCNY: round4((doc.today.billedChars / 1000) * price)
        },
        total: {
          ...doc.total,
          estimatedCostCNY: round4((doc.total.billedChars / 1000) * price)
        }
      };
    },
    record({ text = '', cached = false, route = 'cloud', pricePerKChar = 0 } = {}) {
      const doc = ensureToday(loadRaw());
      const chars = Array.from(String(text || '').trim()).length;
      const isCloudBilled = route === 'cloud' && !cached && chars > 0;
      const price = Number.isFinite(Number(pricePerKChar)) && Number(pricePerKChar) >= 0 ? Number(pricePerKChar) : 0;
      const deltaCost = isCloudBilled ? (chars / 1000) * price : 0;

      for (const b of [doc.today, doc.total]) {
        b.calls = (Number(b.calls) || 0) + 1;
        b.chars = (Number(b.chars) || 0) + chars;
        if (cached) {
          b.cachedCalls = (Number(b.cachedCalls) || 0) + 1;
        } else if (isCloudBilled) {
          b.billedCalls = (Number(b.billedCalls) || 0) + 1;
          b.billedChars = (Number(b.billedChars) || 0) + chars;
          b.estimatedCostCNY = round4((Number(b.estimatedCostCNY) || 0) + deltaCost);
        }
      }
      saveRaw(doc);
      return this.read(price);
    },
    resetToday() {
      const doc = ensureToday(loadRaw());
      doc.today = emptyBucket(beijingDay());
      saveRaw(doc);
      return doc.today;
    }
  };
}

function normalizeIdList(input) {
  if (Array.isArray(input)) {
    return Array.from(new Set(input.map((x) => String(x ?? '').trim()).filter((x) => /^\d+$/.test(x))));
  }
  if (typeof input === 'string') {
    return Array.from(new Set(input.split(/[\s,，;；]+/).map((x) => x.trim()).filter((x) => /^\d+$/.test(x))));
  }
  return [];
}

export function normalizeVoiceTrigger(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const who = ['anyone', 'owner', 'allowlist'].includes(String(src.who)) ? String(src.who) : 'anyone';
  return {
    who,
    groups: normalizeIdList(src.groups),
    members: normalizeIdList(src.members)
  };
}

export function checkVoiceTriggerAllowed({ key, trigger, ownerQQ } = {}) {
  const t = normalizeVoiceTrigger(trigger);
  if (t.who === 'anyone') return { ok: true };
  const m = /^(group|private):(\d+)$/.exec(String(key || '').trim());
  if (!m) return { ok: false, reason: '无效的会话 key' };
  const [, kind, id] = m;
  const owner = String(ownerQQ ?? '').trim();

  if (t.who === 'owner') {
    if (kind === 'private' && owner && id === owner) return { ok: true };
    return { ok: false, reason: '当前语音策略仅允许管理员私聊触发（可在控制台「语音」专栏调整）' };
  }
  if (t.who === 'allowlist') {
    if (kind === 'group' && t.groups.includes(id)) return { ok: true };
    if (kind === 'private' && t.members.includes(id)) return { ok: true };
    return { ok: false, reason: `当前会话 ${key} 不在语音触发白名单内（可在控制台「语音」专栏添加）` };
  }
  return { ok: true };
}

export function listCloudVoices(serviceDir) {
  const dir = String(serviceDir || '').trim();
  if (!dir) return [];
  const voicesRoot = path.join(dir, 'voices');
  if (!fs.existsSync(voicesRoot)) return [];
  const out = [];
  for (const ent of fs.readdirSync(voicesRoot, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const vFile = path.join(voicesRoot, ent.name, 'voice.json');
    let speaker = '';
    if (fs.existsSync(vFile)) {
      try {
        const j = JSON.parse(fs.readFileSync(vFile, 'utf8'));
        speaker = String(j.speaker || j.preset || j.id || '');
      } catch {}
    }
    out.push({ id: ent.name, speaker });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export function upsertCloudVoice(serviceDir, { id, speaker } = {}) {
  const dir = String(serviceDir || '').trim();
  if (!dir) throw new Error('未配置云端语音服务目录（serviceDir）');
  const voiceId = String(id || '').trim();
  const spk = String(speaker || '').trim();
  if (!/^[a-zA-Z0-9._-]{1,48}$/.test(voiceId)) {
    throw new Error('音色名只允许字母、数字、点、下划线和连字符（1~48 字符）');
  }
  if (!spk || spk.length > 128) throw new Error('speaker ID 不能为空');
  const targetDir = path.join(dir, 'voices', voiceId);
  fs.mkdirSync(targetDir, { recursive: true });
  const vFile = path.join(targetDir, 'voice.json');
  fs.writeFileSync(vFile, JSON.stringify({ speaker: spk }, null, 2) + '\n', 'utf8');
  return listCloudVoices(dir);
}

export function normalizeVoiceProfiles(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const [k, v] of Object.entries(src)) {
    if (!/^[a-zA-Z0-9._-]{1,48}$/.test(k) || !v || typeof v !== 'object') continue;
    const rateNum = Number(v.rate);
    const rate = Number.isFinite(rateNum) ? Math.max(0.5, Math.min(2.0, Math.round(rateNum * 100) / 100)) : 1.0;
    out[k] = { rate };
  }
  return out;
}
