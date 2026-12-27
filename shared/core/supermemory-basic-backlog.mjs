// Native Basic inbox bookkeeping. The transfer cursor and archive metadata
// live alongside the Basic queue, never in the model-facing message objects.
const platformId = id => /^-?[1-9]\d*$/.test(id);

export function stageBasicBacklog(state, key, batch, { project, ignored, recentLimit }) {
  const { origin, rows } = batch;
  const saved = state.memoryBacklog;
  const unread = [...state.unread];
  const entries = Object.fromEntries(unread.filter(m => saved?.entries?.[m.seq]).map(m => [m.seq, saved.entries[m.seq]]));
  const recent = [...state.recentMessages];
  const pending = new Map(unread.filter(m => m.messageId != null && !m.isSelf).map(m => [String(m.messageId), m]));
  const historical = new Set(recent.filter(m => m.messageId != null && !m.isSelf).map(m => String(m.messageId)));
  const transferred = new Map(Object.entries(entries).map(([seq, entry]) => [entry.id, Number(seq)]));
  const tracked = new Set();
  const prefix = key + ':';
  const cursor = saved?.origin === origin ? saved.through : 0;
  let lastUnreadSeq = state.lastUnreadSeq || 0, lastIncomingAt = state.lastIncomingAt || 0;
  for (const { message, directed } of rows) {
    if (!message.id.startsWith(prefix)) throw Error('BAD_BASIC_BACKLOG');
    if (transferred.has(message.id)) {
      tracked.add(message.id);
      continue;
    }
    if (message.seq <= cursor) continue;
    const rawId = message.id.slice(prefix.length);
    const messageId = platformId(rawId) ? rawId : null;
    if (ignored(messageId, message)) continue;
    let native = messageId === null ? null : pending.get(messageId);
    if (!native) {
      if (messageId !== null && historical.has(messageId)) continue;
      native = project(message, messageId, ++lastUnreadSeq, directed);
      unread.push(native);
      recent.push(native);
      if (messageId !== null) pending.set(messageId, native);
      lastIncomingAt = Math.max(lastIncomingAt, message.at);
    }
    if (entries[native.seq] && entries[native.seq].id !== message.id) throw Error('BAD_BASIC_BACKLOG');
    entries[native.seq] = { id: message.id, text: message.text, uid: message.uid, at: message.at };
    transferred.set(message.id, native.seq);
    tracked.add(message.id);
  }
  return { tracked, state: {
    unread, recentMessages: recent.slice(-recentLimit), lastUnreadSeq, lastIncomingAt,
    memoryBacklog: { origin, through: Math.max(cursor, rows.at(-1).message.seq), entries }
  } };
}

export function pendingBasicBacklog(state) {
  const entries = state.memoryBacklog?.entries;
  return !!entries && state.unread.some(m => Object.hasOwn(entries, m.seq));
}
