import { randomUUID } from 'node:crypto';

function normalizeAccount(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  return typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) ? value : null;
}

/**
 * Owned by one bridge process. Call matches immediately before dispatch.
 * readEpoch and readAccount must be bound to the actual bridge connection, never request data.
 * A disconnected bridge, different account, reconnect or process restart cannot satisfy an old stamp.
 */
export function createQzoneConnectionAuthority({ readEpoch, readAccount } = {}) {
  if (typeof readEpoch !== 'function' || typeof readAccount !== 'function') {
    throw new TypeError('trusted QZone connection readers are required');
  }
  const instanceId = randomUUID();
  function snapshot() {
    const epoch = readEpoch();
    if (!Number.isSafeInteger(epoch) || epoch < 1) return null;
    const account = normalizeAccount(readAccount());
    if (account === null || readEpoch() !== epoch) return null;
    return Object.freeze({ instanceId, epoch, account });
  }
  function matches(stamp) {
    if (!stamp || typeof stamp !== 'object' || Array.isArray(stamp)) return false;
    if (Object.keys(stamp).sort().join(',') !== 'account,epoch,instanceId') return false;
    const current = snapshot();
    return current !== null && stamp.instanceId === current.instanceId &&
      stamp.epoch === current.epoch && stamp.account === current.account;
  }
  return Object.freeze({ snapshot, matches });
}
