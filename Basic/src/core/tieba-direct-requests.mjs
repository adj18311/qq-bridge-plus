const LIFETIME_MS = 10 * 60 * 1000;
const MAX_REQUESTS = 32;

export function parseTiebaDirectRequest(text) {
  if (typeof text !== 'string') return null;
  const s = text.trim();
  let m = /^(?:请|麻烦)?(?:查看|看看|看一下)([\p{L}\p{N}_·-]{1,30})吧[。！!]?$/u.exec(s);
  if (m && !/[和及与]/u.test(m[1])) return { action: 'bar', target: m[1] };
  m = /^(?:请|麻烦)?(?:读取|查看|读一下)贴吧帖子\s*(\d{1,20})[。！!]?$/u.exec(s);
  return m ? { action: 'thread', target: m[1] } : null;
}

export function createTiebaDirectRequests({ now = Date.now } = {}) {
  const records = new Map();
  const clean = key => {
    const list = (records.get(key) ?? []).filter(item => now() - item.at <= LIFETIME_MS && now() >= item.at);
    if (list.length) records.set(key,list); else records.delete(key);
    return list;
  };
  return {
    record(key, token, seq, text) {
      const parsed = parseTiebaDirectRequest(text);
      if (!parsed || !token || !Number.isSafeInteger(seq) || seq <= 0) return false;
      const list = clean(key);
      if (list.some(item => item.token === token && item.seq === seq)) return false;
      list.push({ ...parsed, token, seq, at: now(), visible: false, promise: null });
      records.set(key, list.slice(-MAX_REQUESTS));
      return true;
    },
    visible(key, token, messages) {
      const seqs = new Set((Array.isArray(messages) ? messages : []).map(m => m?.seq));
      for (const item of clean(key)) if (item.token === token && seqs.has(item.seq)) item.visible = true;
    },
    run(key, token, action, target, operation) {
      const item = [...clean(key)].reverse().find(v => v.visible && v.token === token && v.action === action && v.target === target);
      if (!item) return null;
      if (!item.promise) item.promise = Promise.resolve().then(operation);
      return item.promise;
    },
    clear(key) { records.delete(key); },
  };
}

// Pending entries follow the host message buffer. Only a response carrying a
// matching seq may activate one for the current session and local generation.
export function createTiebaDirectDeliveryTracker() {
  const records = new Map();
  const generations = new Map();
  const generation = key => generations.get(key) ?? 0;
  return {
    generation,
    pending(key, seq, text) {
      const parsed = parseTiebaDirectRequest(text);
      if (typeof key !== 'string' || !key || !Number.isSafeInteger(seq) || seq <= 0 || !parsed) return false;
      const list = records.get(key) ?? [];
      if (list.some(item => item.seq === seq)) return false;
      list.push({ ...parsed, seq, binding: null, promise: null });
      records.set(key, list);
      return true;
    },
    retain(key, messages) {
      const seqs = new Set((Array.isArray(messages) ? messages : []).map(message => message?.seq));
      const list = (records.get(key) ?? []).filter(item => item.binding || seqs.has(item.seq));
      if (list.length) records.set(key, list); else records.delete(key);
    },
    activate(key, sessionId, token, capturedGeneration, messages) {
      if (!sessionId || !token || capturedGeneration !== generation(key) || !Array.isArray(messages)) return;
      const seqs = new Set(messages.map(message => message?.seq));
      for (const item of records.get(key) ?? []) {
        if (!item.binding && seqs.has(item.seq)) item.binding = { sessionId, token, generation: capturedGeneration };
      }
    },
    run(key, sessionId, token, action, target, operation) {
      if (!sessionId || !token || typeof operation !== 'function') return null;
      const current = generation(key);
      const item = [...(records.get(key) ?? [])].reverse().find(entry => entry.binding?.sessionId === sessionId
        && entry.binding.token === token && entry.binding.generation === current && entry.action === action && entry.target === target);
      if (!item) return null;
      const isStillValid = () => generation(key) === current && (records.get(key) ?? []).includes(item)
        && item.binding?.sessionId === sessionId && item.binding?.token === token
        && item.binding?.generation === current;
      if (!item.promise) {
        const pending = Promise.resolve().then(() => {
          if (!isStillValid()) throw new Error('direct request expired');
          return operation(isStillValid);
        }).then(result => {
          if (result?.retryableInvalidPage === true && item.promise === pending) item.promise = null;
          return result;
        });
        item.promise = pending;
      }
      return item.promise;
    },
    matches(key, sessionId, token, action, target) {
      return !!sessionId && !!token && (records.get(key) ?? []).some(entry =>
        entry.binding?.sessionId === sessionId && entry.binding.token === token
        && entry.binding.generation === generation(key) && entry.action === action && entry.target === target);
    },
    has(key, action, target) {
      return (records.get(key) ?? []).some(entry => entry.action === action && entry.target === target);
    },
    invalidate(key) {
      generations.set(key, generation(key) + 1);
      const list = (records.get(key) ?? []).filter(item => !item.binding);
      if (list.length) records.set(key, list); else records.delete(key);
    },
    clear(key) { records.delete(key); generations.set(key, generation(key) + 1); },
  };
}
