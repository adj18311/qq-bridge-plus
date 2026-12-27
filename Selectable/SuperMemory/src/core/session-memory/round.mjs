import { isDeepStrictEqual } from 'node:util';
import { assertQQ, assertSid, identity } from './config.mjs';

function checkId(id) {
  if (typeof id !== 'string' || !id.trim()) throw TypeError('Expected a non-empty ID');
}

// Project trusted QQ envelopes onto a fixed schema. No prompt, tool or control fields survive.
function project({ id, target, actor, input, sent }) {
  checkId(id);
  const [sid, kind, qq] = target.split(':');
  if (identity({ sid, kind, qq }) !== target) throw TypeError('Invalid memory target');
  assertSid(actor);
  const seen = new Map();
  function messages(source, incoming) {
    if (!Array.isArray(source)) throw TypeError('Expected a message list');
    const result = [];
    for (const { id, at, uid, name, text, seq, unlinked } of source) {
      checkId(id);
      if (!(incoming && uid === null && unlinked === true)) assertQQ(uid);
      if (unlinked !== undefined && (uid !== null || !incoming)) throw Error('Conflicting sender');
      if (!Number.isSafeInteger(at) || at <= 0 || at > 8_640_000_000_000_000 ||
          typeof name !== 'string' || typeof text !== 'string') throw TypeError('Invalid QQ message');
      const message = { id, at, uid, name, text };
      if (uid === null) message.unlinked = true;
      if (incoming) message.seq = seq;
      if (seen.has(id)) {
        if (!isDeepStrictEqual(message, seen.get(id))) throw Error('Conflicting QQ message ID');
        continue;
      }
      if (incoming && (!Number.isSafeInteger(seq) || seq <= (result.at(-1)?.seq ?? 0)))
        throw Error('Input sequence must be positive and increasing');
      seen.set(id, message);
      result.push(message);
    }
    return result;
  }
  const received = messages(input, true);
  if (!received.length) throw TypeError('Expected QQ input');
  return { id, target, actor, input: received, sent: messages(sent, false) };
}

function fromQQ({ source, origin }) {
  return (source === undefined || source === 'qq') && (origin === undefined || origin === 'qq');
}

export function finish({ done, input = [], receipts = [], ...work }) {
  if (done === false || done === undefined || !fromQQ(work)) return null;
  if (done !== true || !Array.isArray(input) || !Array.isArray(receipts))
    throw TypeError('Invalid work envelope');
  const received = input.filter(fromQQ);
  if (!received.length) return null;
  return project({ ...work, input: received, sent: receipts.filter(r => r.ok === true && fromQQ(r)) });
}

export function validateRound(round) {
  const checked = project(round);
  if (!isDeepStrictEqual(checked, round)) throw TypeError('Unexpected round fields or duplicate messages');
  return checked;
}
