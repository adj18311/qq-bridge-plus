import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validateRound } from './round.mjs';

export const sha256 = data => createHash('sha256').update(data).digest('hex');

export function archiveName(batch) {
  if (!Number.isSafeInteger(batch) || batch < 1) throw RangeError('Invalid archive batch');
  return 'memory_' + String(batch).padStart(6, '0') + '.md';
}

export function checkRows(key, rows) {
  let previous = 0;
  let seq = 0;
  const works = new Set();
  const messages = new Set();
  for (const { no, ...round } of rows) {
    validateRound(round);
    if (round.target !== key || !Number.isSafeInteger(no) || no < 1 || (previous && no !== previous + 1) ||
        round.input[0].seq <= seq || works.has(round.id)) throw Error('Invalid round order or source');
    for (const { id } of [...round.input, ...round.sent]) {
      if (messages.has(id)) throw Error('Repeated QQ message ID');
      messages.add(id);
    }
    works.add(round.id);
    previous = no;
    seq = round.input.at(-1).seq;
  }
}

// All variable text is inside indented code blocks. Quoting each line separately
// preserves empty lines, trailing spaces, CRLF, control characters and literal Markdown.
export function encodeArchive(key, batch, rows) {
  const file = archiveName(batch);
  if (!rows.length) throw Error('Empty archive');
  checkRows(key, rows);
  const lines = ['# QQ 会话记忆 · 第 ' + batch + ' 批', '', '    来源 ' + key];
  function write(direction, { id, at, uid, name, text, seq }) {
    const metadata = { id, name };
    if (seq !== undefined) metadata.seq = seq;
    lines.push('    ' + direction + ' ' + new Date(at).toISOString() + ' QQ ' + (uid ?? '未关联') + ' ' + JSON.stringify(metadata));
    for (const line of text.split('\n')) lines.push('    | ' + JSON.stringify(line));
  }
  for (const { no, id, actor, input, sent } of rows) {
    lines.push('', '## 第 ' + no + ' 轮', '', '    处理会话 ' + actor, '    工作编号 ' + JSON.stringify(id));
    for (const message of input) write('收到', message);
    for (const message of sent) write('发送', message);
    if (!sent.length) lines.push('    本轮未回复');
  }
  const text = lines.join('\n') + '\n';
  const entry = { batch, start: rows[0].no, end: rows.at(-1).no, file, sha256: sha256(text) };
  return { text, entry };
}

export function decodeArchive(key, entry, text) {
  if (sha256(text) !== entry.sha256) throw Error('Archive SHA-256 mismatch');
  const lines = text.split('\n');
  let i = 0;
  function take(prefix) {
    if (!lines[i]?.startsWith(prefix)) throw Error('Invalid archive structure or source');
    return lines[i++].slice(prefix.length);
  }
  take('# QQ 会话记忆 · 第 ' + entry.batch + ' 批');
  take('');
  take('    来源 ' + key);
  const rows = [];
  while (i < lines.length - 1) {
    take('');
    const no = Number(take('## 第 ').split(' ')[0]);
    take('');
    const actor = take('    处理会话 ');
    const id = JSON.parse(take('    工作编号 '));
    const row = { id, target: key, actor, input: [], sent: [], no };
    while (lines[i]?.startsWith('    ')) {
      const header = take('    ');
      if (header === '本轮未回复') break;
      const match = /^(收到|发送) (\S+) QQ (\d+|未关联) (.+)$/s.exec(header);
      if (!match) throw Error('Invalid archive message header');
      const [, direction, timestamp, uid, metadata] = match;
      const content = [];
      while (lines[i]?.startsWith('    | ')) content.push(JSON.parse(take('    | ')));
      const { id, name, seq } = JSON.parse(metadata);
      const message = { id, at: Date.parse(timestamp), uid, name, text: content.join('\n') };
      if (uid === '未关联') Object.assign(message, {uid:null,unlinked:true});
      if (direction === '收到') row.input.push({ ...message, seq });
      else row.sent.push(message);
    }
    rows.push(row);
  }
  // Enforce the entire grammar, including separators, sender direction and round ranges.
  const expected = encodeArchive(key, entry.batch, rows);
  if (expected.text !== text || !isDeepStrictEqual(expected.entry, entry)) throw Error('Invalid archive manifest');
  return rows;
}
