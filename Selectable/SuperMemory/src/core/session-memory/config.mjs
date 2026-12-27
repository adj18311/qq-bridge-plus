export const cfg = Object.freeze({ every: 5, sync: 6, keep: 5, tail: 4, maxBytes: 1_000_000 });

export function config(overrides = {}) {
  if (!overrides || Object.getPrototypeOf(overrides) !== Object.prototype)
    throw TypeError('Expected memory settings');
  const settings = { ...cfg, ...overrides };
  for (const [key, value] of Object.entries(settings)) {
    const minimum = key === 'tail' ? 0 : 1;
    if (!Object.hasOwn(cfg, key) || !Number.isSafeInteger(value) || value < minimum)
      throw TypeError('Invalid memory setting: ' + key);
  }
  if (settings.maxBytes > 100 * 1024 * 1024) throw RangeError('Special.md exceeds the 100 MB limit');
  return Object.freeze(settings);
}

export function assertSid(sid) {
  if (typeof sid !== 'string' || !/^session-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(sid))
    throw TypeError('Invalid session ID');
  return sid;
}

export function assertQQ(qq) {
  if (typeof qq !== 'string' || !/^[1-9][0-9]*$/.test(qq)) throw TypeError('Invalid QQ number');
  return qq;
}

export function normalizeTakeoverLimit(value = 1) {
  if (!Number.isSafeInteger(value)) throw Error('BAD_TAKEOVER_LIMIT');
  return Math.max(0, Math.min(3, value));
}

export function identity({ sid, kind, qq }) {
  if (kind !== 'group' && kind !== 'private') throw TypeError('Invalid chat kind');
  return [assertSid(sid), kind, assertQQ(qq)].join(':');
}
