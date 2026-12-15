// Bind before connecting. The emitter must be the actual SnowLuma client;
// connecting after an already emitted open remains safely unavailable.
export function bindQzoneConnectionEpoch(bot) {
  if (!bot || typeof bot.on !== 'function' ||
      (typeof bot.off !== 'function' && typeof bot.removeListener !== 'function')) {
    throw new TypeError('invalid connection event source');
  }
  let epoch = 0;
  let connected = false;
  let closed = false;
  let lifetime = null;
  const open = () => {
    if (closed) return;
    if (epoch >= Number.MAX_SAFE_INTEGER) { connected = false; closed = true; return; }
    lifetime?.abort();
    lifetime = new AbortController();
    epoch++;
    connected = true;
  };
  const disconnect = () => {
    connected = false;
    lifetime?.abort();
    lifetime = null;
  };
  bot.on('open', open);
  bot.on('close', disconnect);
  bot.on('error', disconnect);
  const remove = typeof bot.off === 'function' ? bot.off.bind(bot) : bot.removeListener.bind(bot);
  return Object.freeze({
    current: () => !closed && connected ? epoch : -1,
    signalFor: (expected) => !closed && connected && expected === epoch ? lifetime?.signal ?? null : null,
    close() {
      closed = true;
      disconnect();
      remove('open', open);
      remove('close', disconnect);
      remove('error', disconnect);
    }
  });
}
