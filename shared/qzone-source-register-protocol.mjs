// Shared, behavior-stable protocol vocabulary and configuration reader for QZone source registration.
// Frame decoding stays endpoint-local because the bridge and plugin adapters intentionally preserve
// different object prototype/freeze semantics.

export const QZONE_SOURCE_REGISTER_PATH = '/source/register';
/** Three small fields; this is a generous upper bound with a hard cap for local peers. */
export const QZONE_SOURCE_REGISTER_MAX_FRAME_BYTES = 16 * 1024;
export const QZONE_SOURCE_REGISTER_MAX_RESPONSE_BYTES = 8 * 1024;
export const QZONE_SOURCE_ORIGINS = Object.freeze(['qq-inbound', 'schedule']);
export const QZONE_SOURCE_REGISTER_KEYS = Object.freeze(['token', 'port']);

function isPlainRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Read an own data property; getters, missing properties and throws yield undefined. */
function ownData(target, key) {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

/** Read cfg.qzone.sourceRegister without invoking getters or accepting unknown fields. */
export function readQzoneSourceRegisterConfig(qzone) {
  const section = isPlainRecord(qzone) ? ownData(qzone, 'sourceRegister') ?? null : null;
  if (section === undefined || section === null) return { enabled: false, reason: 'not-configured' };
  if (!isPlainRecord(section)) return { enabled: false, reason: 'invalid-section' };
  for (const key of Reflect.ownKeys(section)) {
    if (typeof key !== 'string' || QZONE_SOURCE_REGISTER_KEYS.includes(key) === false) {
      return { enabled: false, reason: 'unknown-field' };
    }
  }
  const token = ownData(section, 'token');
  if (typeof token !== 'string' || token === '') return { enabled: false, reason: 'token-missing' };
  if (/^[A-Za-z0-9_-]{32,256}$/.test(token) === false) return { enabled: false, reason: 'token-invalid' };
  const rawPort = ownData(section, 'port');
  const port = rawPort === undefined ? 0 : rawPort;
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) return { enabled: false, reason: 'port-invalid' };
  return { enabled: true, token, port };
}
