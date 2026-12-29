// Bind before connecting. The emitter must be the actual SnowLuma client;
// connecting after an already emitted open remains safely unavailable.
export function bindQzoneConnectionEpoch(bot) {
  if (!bot || typeof bot.on !== 'function' ||
      (typeof bot.off !== 'function' && typeof bot.removeListener !== 'function')) {
    throw new TypeError('invalid connection event source');
  }
  let epoch = 0;
  let connected = false, socketOpen = false;
  let closed = false;
  let lifetime = null;
  const open = () => {
    if (closed) return;
    if (epoch >= Number.MAX_SAFE_INTEGER) { connected = false; closed = true; return; }
    socketOpen = true;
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
  const closeSocket = () => { socketOpen = false; disconnect(); };
  bot.on('open', open);
  bot.on('close', closeSocket);
  bot.on('error', disconnect);
  const remove = typeof bot.off === 'function' ? bot.off.bind(bot) : bot.removeListener.bind(bot);
  return Object.freeze({
    current: () => !closed && connected ? epoch : -1,
    // A failed SDK frame or an account logout revokes every outstanding
    // request. Only a new verified login on the same still-open transport
    // may start a fresh generation, never a late response after close.
    suspend: disconnect,
    verifyOpen() {
      if (closed || !socketOpen || bot.isConnected !== true) return -1;
      if (!connected) open();
      return !closed && connected ? epoch : -1;
    },
    signalFor: (expected) => !closed && connected && expected === epoch ? lifetime?.signal ?? null : null,
    close() {
      closed = true;
      disconnect();
      remove('open', open);
      remove('close', closeSocket);
      remove('error', disconnect);
    }
  });
}
