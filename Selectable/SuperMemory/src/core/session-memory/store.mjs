import {
  closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { config, identity } from './config.mjs';
import { checkStagePair, ownership } from './continuity/super-files.mjs';
import { validateRound } from './round.mjs';
import { archiveName, checkRows, decodeArchive, encodeArchive, sha256 } from './archive.mjs';

export const faultStages = Object.freeze(['pending', 'archive', 'index', 'commit', 'eviction']);
const auxiliary = new Set([
  'ADVICE.json', 'DSH_INDEX.json', 'CROSS_READ.json',
  'Special.md', 'SPECIAL_TX.json', 'READ_STATE.json', 'READ_TX.json', 'JOBS.json', 'HANDOFF.json', 'SYNC.json', 'HOST_STATE.json', 'HOST_TX.json', 'PERSON_SCOPE.json', 'MODEL_SCOPE.json'
]);
const protectedKeys = new Set(['schema', 'key', 'version', 'archives', 'checksum', '__proto__', 'constructor', 'prototype']);
const workLimit = 32;
const messageLimit = 128;
const hash = value => sha256(JSON.stringify(value));
const digest = /^[0-9a-f]{64}$/;
const natural = n => Number.isSafeInteger(n) && n >= 0;
const stat = path => lstatSync(path, { throwIfNoEntry: false, bigint: true });
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function directory(path) {
  const s = stat(path);
  if (!s?.isDirectory() || s.isSymbolicLink() || relative(path, realpathSync.native(path)))
    throw Error('Untrusted memory directory: ' + path);
  return [s.dev, s.ino, s.birthtimeNs].join(':');
}

function regular(path) {
  const s = stat(path);
  if (s && (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1n)) throw Error('Unsafe memory file: ' + path);
  return s;
}

function read(path) {
  return regular(path) ? utf8.decode(readFileSync(path)) : null;
}

function syncParent(path) {
  // Node cannot open a directory for fsync on Windows.
  if (process.platform === 'win32') return;
  const fd = openSync(dirname(path), 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function atomic(path, text) {
  regular(path);
  const temp = path + '.' + randomUUID() + '.tmp';
  const fd = openSync(temp, 'wx', 0o600);
  let renamed = false;
  try {
    try {
      writeFileSync(fd, text, 'utf8');
      fsyncSync(fd);
    } finally { closeSync(fd); }
    if (read(temp) !== text) throw Error('Memory write verification failed');
    // Windows may briefly deny replacement while a reader is closing the old file.
    // Retry the rename only. Never unlink the destination to force a replacement.
    for (let delay = 2; ; delay *= 2) {
      regular(path);
      try { renameSync(temp, path); break; }
      catch (error) {
        if (process.platform !== 'win32' || delay > 64 ||
            !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
      }
    }
    renamed = true;
    syncParent(path);
  } finally {
    if (!renamed && regular(temp)) unlinkSync(temp);
  }
}

function save(path, data) {
  atomic(path, JSON.stringify({ ...data, checksum: hash(data) }, null, 2) + '\n');
}

function load(path, key) {
  const raw = read(path);
  if (raw === null) throw Error('Missing memory metadata: ' + path);
  const { checksum, ...data } = JSON.parse(raw);
  if (data.schema !== 1 || data.key !== key || checksum !== hash(data))
    throw Error('Memory binding or checksum mismatch: ' + path);
  return data;
}


// Dedicated host checkpoints use the same verified atomic replacement as
// the store. Their names are fixed and cannot be chosen by a chat message.
export function superCheckpoint(dir, key, history = false) {
  const id = directory(dir);
  const file = join(dir, history ? 'HISTORY.json' : 'TRANSITION.json');
  function guard() {
    if (directory(dir) !== id) throw Error('SUPER_DIRECTORY_CHANGED');
  }
  return Object.freeze({
    read() {
      guard();
      return regular(file) ? load(file, key).value : null;
    },
    write(value) {
      guard();
      save(file, { schema: 1, key, value });
    }
  });
}

// Only the simple scalars in the original OWNER.md front matter establish ownership.
function claim(path, { sid, owner }) {
  const raw = read(path);
  if (raw === null && owner === undefined) return null;
  if (raw === null || typeof owner !== 'string' || !owner.trim()) throw Error('Missing OWNER.md or trusted owner');
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/);
  const end = lines.indexOf('---', 1);
  if (lines[0] !== '---' || end < 1) throw Error('Invalid OWNER.md header');
  const fields = Object.create(null);
  for (const line of lines.slice(1, end)) {
    if (!line.trim()) continue;
    const match = /^([a-z_]+):\s*(.*)$/.exec(line);
    if (!match || Object.hasOwn(fields, match[1])) throw Error('Invalid OWNER.md field');
    const [, key, value] = match;
    fields[key] = value.startsWith('"') ? JSON.parse(value) : value.trim();
  }
  if (![sid.slice(8), sid].includes(fields.session_id) || fields.folder !== sid || fields.status !== 'claimed' ||
      fields.owner !== owner ||
      (fields.type !== undefined && fields.type !== 'folder-ownership') ||
      (fields.read_only !== undefined && fields.read_only !== 'true')) throw Error('OWNER.md mismatch');
  return fields.owner;
}

function validateArchives(entries, batch, { every, keep }) {
  if (!Array.isArray(entries) || entries.length !== Math.min(batch, keep)) throw Error('Archive count mismatch');
  for (const [i, entry] of entries.entries()) {
    const n = batch - entries.length + i + 1;
    if (entry.batch !== n || entry.start !== (n - 1) * every + 1 || entry.end !== n * every ||
        entry.file !== archiveName(n) || !digest.test(entry.sha256)) throw Error('Archive range or name mismatch');
  }
}

function priorLayout({total, pending, every, keep}) {
  const batch = (total - pending.length) / every;
  return {batch, count:Math.min(batch, keep), every, keep};
}

export function validateLayout(entries, layout, end) {
  if (!layout || typeof layout !== 'object' || Array.isArray(layout)) throw Error('Archive layout mismatch');
  const { batch, count, every, keep } = layout;
  if (![batch, count, every, keep, end].every(natural) || !every || !keep ||
      !Array.isArray(entries) || entries.length !== count || count > Math.min(batch, keep) ||
      (batch > 0) !== (count > 0) || (entries.at(-1)?.end ?? 0) !== end)
    throw Error('Archive layout mismatch');
  for (const [i, e] of entries.entries()) {
    const n = batch - count + i + 1;
    if (e.batch !== n || e.file !== archiveName(n) || !digest.test(e.sha256) ||
        !natural(e.start) || !natural(e.end) || !e.start || e.end < e.start ||
        (n === 1 && e.start !== 1) || (i > 0 && e.start !== entries[i-1].end + 1))
      throw Error('Archive range or name mismatch');
  }
}

function checkedHistory(list, limit) {
  return Array.isArray(list) && list.length <= limit &&
    list.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(d => digest.test(d)));
}

function fingerprint(item) {
  return [sha256(item.id), hash(item)];
}

function busy() {
  throw Object.assign(Error('MEMORY_BUSY'), { code: 'MEMORY_BUSY' });
}

const lockRace = new Set(['ENOENT', 'ENOTEMPTY', 'EEXIST', 'EBUSY', 'EACCES', 'EPERM', 'EBADF']);

function removeEmpty(path) {
  try { rmdirSync(path); }
  catch (e) {
    // Once the unique marker is gone, a contender may already have removed or claimed this directory.
    if (!lockRace.has(e.code)) throw e;
  }
}

function reapDeadLock(path) {
  const observed = stat(path);
  if (!observed) return;
  if (!observed.isDirectory() || observed.isSymbolicLink()) throw Error('Unsafe memory lock directory');
  // On Windows lstat can describe a junction's target. Check its physical
  // location before listing or removing anything in the lock directory.
  if (relative(path, realpathSync.native(path))) {
    // A concurrent release may have moved the open handle into $Deleted.
    // Only a stable redirect is an error. A vanished or replaced lock is busy.
    const current = stat(path);
    if (!current || current.nlink === 0n || current.dev !== observed.dev ||
        current.ino !== observed.ino || current.birthtimeNs !== observed.birthtimeNs) busy();
    throw Error('Unsafe memory lock directory');
  }
  const names = readdirSync(path);
  if (!names.length) return removeEmpty(path);
  const match = /^([1-9]\d{0,9})-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.exec(names[0]);
  if (names.length !== 1 || !match) throw Error('Invalid memory lock');
  const marker = join(path, names[0]);
  const info = stat(marker);
  if (!info || info.nlink === 0n) busy();
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n || info.size !== 0n)
    throw Error('Invalid memory lock marker');
  let dead = false;
  try { process.kill(Number(match[1]), 0); }
  catch (e) { dead = e.code === 'ESRCH'; }
  if (!dead) busy();
  // A second reaper can never delete a successor's unique marker or nonempty directory.
  try { unlinkSync(marker); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  removeEmpty(path);
}

// Publish a nonempty directory in a single rename. A crash during staging leaves no visible lock.
// A live PID never loses the lock to a timer, even during a large synchronous transaction.
function acquire(dir) {
  const path = join(dir, '.memory-lock');
  try { reapDeadLock(path); }
  catch (e) {
    // Windows can invalidate a directory handle between lstat and readdir during release.
    if (lockRace.has(e.code)) busy();
    throw e;
  }
  const name = process.pid + '-' + randomUUID();
  const temp = path + '.' + name + '.tmp';
  mkdirSync(temp);
  try {
    writeFileSync(join(temp, name), '', { flag: 'wx' });
    // An indexer can still hold a handle on the just-removed directory.
    // Retry only the publication of our own marker, never a writer operation.
    // If a contender exists, fail immediately without reaping or replacing it.
    for (let delay = 2; ; delay *= 2) {
      try { renameSync(temp, path); break; }
      catch (error) {
        if (process.platform !== 'win32' || delay > 64 ||
            !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || stat(path)) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
        if (stat(path) || regular(join(temp, name))?.size !== 0n) throw error;
      }
    }
  } catch (e) {
    if (regular(join(temp, name))) unlinkSync(join(temp, name));
    removeEmpty(temp);
    if (lockRace.has(e.code)) busy();
    throw e;
  }
  const lockId = directory(path);
  return () => {
    const marker = join(path, name);
    if (directory(path) !== lockId || regular(marker)?.size !== 0n) throw Error('Memory lock identity changed');
    unlinkSync(marker);
    removeEmpty(path);
  };
}


// A fresh stage is disposable until the outer handoff journal publishes it.
// Preserve the batch watermark even after old archives have rotated out.
// Never replay old sends or copy the predecessor's own controls and leases.
export function stageArchives(source, target) {
  checkStagePair(source, target);
  return source.withLock(() => target.withLock(() => {
    const old = source.snapshot();
    const fresh = target.snapshot();
    if (fresh.total || fresh.index.version || !isDeepStrictEqual(source.settings, target.settings))
      throw Error('SUPER_STAGE_NOT_EMPTY');
    const state = load(join(source.dir, 'PENDING.json'), source.key);
    const path = join(target.dir, 'PENDING.json');
    const next = load(path, target.key);
    const replace = row => ({ ...row, target: target.key });
    const index = old.index.archives.map(({ batch }, i) => {
      const { entry, text } = encodeArchive(target.key, batch, old.files[i].map(replace));
      const file = join(target.dir, 'memories', entry.file);
      if (regular(file)) throw Error('SUPER_STAGE_NOT_EMPTY');
      atomic(file, text);
      return entry;
    });
    const seen = new Map(state.seen);
    for (const { no, ...work } of [...old.files.flat(), ...old.pending]) {
      const [id, value] = fingerprint(validateRound(replace(work)));
      if (seen.has(id)) seen.set(id, value);
    }
    save(path, {
      ...next, total: old.total, seq: old.seq, pending: old.pending.map(replace),
      ...(state.layout || state.every !== next.every || state.keep !== next.keep
        ? {layout: state.layout ?? priorLayout(state)} : {}),
      seen: [...seen], messages: state.messages, archivesHash: hash(index)
    });
    save(join(target.dir, 'MEMORY_INDEX.json'), {
      schema: 1, key: target.key, version: index.at(-1)?.batch ?? 0, archives: index
    });
    const after = target.snapshot();
    if (!isDeepStrictEqual([...after.files.flat(), ...after.pending], [...old.files.flat(), ...old.pending].map(replace)))
      throw Error('SUPER_STAGE_MISMATCH');
  }));
}

// The caller supplies a registered binding, never a user-provided directory name.
export function openStore(root, binding, options = {}) {
  const key = identity(binding);
  const { sid, owner } = binding;
  let settings = config(options.settings);
  // Registration describes the original file format, not the live writer's
  // preferred interval. Keep it intact for existing owners and pending WALs.
  let { every, keep } = settings;
  const { fault = () => {} } = options;
  if (typeof fault !== 'function') throw TypeError('Invalid fault hook');
  if (typeof root !== 'string' || !root.trim()) throw TypeError('Expected an existing memory root');
  const base = resolve(root);
  const managed = options.superBot === undefined ? null : ownership(binding, options.superBot);
  const dir = join(base, managed?.folder ?? sid);
  const folder = join(dir, 'memories');
  const ownerPath = join(dir, 'OWNER.md');
  const bindingPath = join(dir, 'MEMORY_BINDING.json');
  const statePath = join(dir, 'PENDING.json');
  const indexPath = join(dir, 'MEMORY_INDEX.json');
  const baseId = directory(base);
  if (!stat(dir) && owner === undefined && !options.existingOnly) {
    mkdirSync(dir, { mode: 0o700 });
    if (managed) {
      directory(dir);
      atomic(ownerPath, managed.text);
    }
  }
  const dirId = directory(dir);
  function ownerOfDirectory() {
    if (!managed) return claim(ownerPath, { sid, owner });
    if (read(ownerPath) !== managed.text || (owner !== undefined && owner !== managed.owner))
      throw Error('SUPER_OWNER_MISMATCH');
    return managed.owner;
  }
  const claimed = ownerOfDirectory();
  const registration = { schema: 1, key, claimed, every, keep, ready: true };
  let folderId;
  let held = false;

  function guard() {
    if (baseId !== directory(base) || dirId !== directory(dir) ||
        (folderId !== undefined && folderId !== directory(folder)) ||
        claimed !== ownerOfDirectory()) throw Error('Memory directory or ownership changed');
  }

  function withLock(fn) {
    if (typeof fn !== 'function' || fn.constructor?.name === 'AsyncFunction')
      throw TypeError('Expected a synchronous memory operation');
    const outer = !held;
    if (outer) guard();
    const release = outer ? acquire(dir) : null;
    held = true;
    try {
      const result = fn();
      if (typeof result?.then === 'function') throw TypeError('Asynchronous memory operation');
      return result;
    } finally {
      if (outer) { held = false; release(); }
    }
  }

  function initialize() {
    const marker = regular(bindingPath) ? load(bindingPath, key) : null;
    if (managed && marker?.ready === true) {
      ({every, keep} = config({every:marker.every, keep:marker.keep}));
      Object.assign(registration, {every, keep});
    }
    if (isDeepStrictEqual(marker, registration)) {
      folderId = directory(folder);
      return;
    }
    if (options.existingOnly) throw Error('SUPER_BINDING_MISSING');
    // Only resume an interrupted first registration. A ready store must never recreate lost state.
    const starting = { ...registration, ready: false };
    if (marker && !isDeepStrictEqual(marker, starting)) throw Error('Memory settings or ownership mismatch');
    const hasState = Boolean(regular(statePath));
    const hasIndex = Boolean(regular(indexPath));
    if ((!marker && (hasState || hasIndex)) || (hasIndex && !hasState) ||
        [...auxiliary].some(name => name !== 'Special.md' && regular(join(dir, name))))
      throw Error('Orphaned memory metadata or journal');
    if (stat(folder)) {
      directory(folder);
      if (readdirSync(folder).some(name => /^memory_\d{6,}\.md$/i.test(name)))
        throw Error('Missing metadata for existing archives');
    } else if (hasState) throw Error('Missing memory archive directory');

    if (!marker) save(bindingPath, starting);
    if (!stat(folder)) mkdirSync(folder);
    folderId = directory(folder);
    const initialState = {
      schema: 1, key, claimed, every, keep, total: 0, seq: 0, pending: [], seen: [], messages: [],
      archivesHash: hash([]), evict: null
    };
    const initialIndex = { schema: 1, key, version: 0, archives: [] };
    if (!hasState) save(statePath, initialState);
    if (!isDeepStrictEqual(load(statePath, key), initialState)) throw Error('Unexpected initial memory state');
    if (!hasIndex) save(indexPath, initialIndex);
    if (!isDeepStrictEqual(load(indexPath, key), initialIndex)) throw Error('Unexpected initial memory index');
    save(bindingPath, registration);
  }

  // Reuse verified immutable archives only while their file identity and timestamps still match.
  const cache = new Map();
  function archive(entry) {
    const path = join(folder, entry.file);
    const s = regular(path);
    if (!s) throw Error('Missing archive: ' + entry.file);
    const stamp = [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs, hash(entry)].join(':');
    const prior = cache.get(entry.file);
    if (prior?.stamp === stamp) return prior.rows;
    const rows = decodeArchive(key, entry, utf8.decode(readFileSync(path)));
    cache.set(entry.file, { stamp, rows });
    return rows;
  }

  function publish(index, patch) {
    if (!natural(index.version + 1)) throw RangeError('Memory version overflow');
    const next = { ...index, ...patch, version: index.version + 1 };
    save(indexPath, next);
    return next;
  }

  function retire(state, batch) {
    if (state.evict === null) return;
    const old = state.evict;
    validateArchives([old], batch - keep, { every, keep: 1 });
    const path = join(folder, old.file);
    if (regular(path)) {
      // Never infer ownership from a filename or its age. Check the recorded digest again before removal.
      decodeArchive(key, old, read(path));
      unlinkSync(path);
      syncParent(path);
      fault('eviction');
    }
    cache.delete(old.file);
    state.evict = null;
    save(statePath, state);
  }

  // Existing archives are immutable. A new interval partitions only the
  // unarchived suffix. Monotonic batch IDs keep reader receipts meaningful.
  function mixed(state, index) {
    const {layout, rotation, total, pending} = state;
    const before = rotation ? rotation.before : index.archives;
    validateLayout(before, layout, total - pending.length);
    if (hash(before) !== state.archivesHash || index.version < layout.batch ||
        pending.length >= layout.every + (rotation ? 1 : 0)) throw Error('Inconsistent archive checkpoint');
    if (rotation) {
      const {every:interval, keep:limit, version} = rotation;
      config({every:interval,keep:limit});
      const count = Math.floor(pending.length / interval);
      const after = {every:interval, keep:limit, batch:layout.batch + count,
        count:Math.min(before.length + count,limit)};
      const writes = [];
      for (let i = Math.max(0,count-limit); i < count; i++) {
        writes.push(encodeArchive(key,layout.batch+i+1,pending.slice(i*interval,(i+1)*interval)));
      }
      const retained = before.slice(Math.max(0,before.length+count-limit));
      const published = [...retained, ...writes.map(w=>w.entry)];
      const obsolete = before.slice(0,before.length-retained.length);
      const nextVersion = version + (count || (obsolete.length ? 1 : 0));
      if (!natural(version) || version < layout.batch || !natural(nextVersion) || !pending.length)
        throw Error('Invalid archive checkpoint');
      const tail = pending.slice(count*interval);
      validateLayout(published, after, total-tail.length);
      if (index.version === version && isDeepStrictEqual(index.archives,before)) {
        const rows = [...before.flatMap(archive),...pending];
        checkRows(key,rows);
        if (rows.at(-1)?.no !== total || rows.at(-1)?.input.at(-1).seq !== state.seq)
          throw Error('Memory sequence watermark mismatch');
        for (const {entry,text} of writes) {
          const path = join(folder,entry.file);
          if (!regular(path)) atomic(path,text);
          if (read(path) !== text) throw Error('Conflicting archive destination');
          fault('archive');
        }
        if (nextVersion !== version) {
          index = {...index,version:nextVersion,archives:published};
          save(indexPath,index);
          fault('index');
        }
      } else if (index.version !== nextVersion || !isDeepStrictEqual(index.archives,published)) {
        throw Error('Published archive does not match pending batch');
      }
      // Verify retained files before retiring anything. The intent survives
      // until all old, digest-verified entries have been retired.
      const rows = [...published.flatMap(archive),...tail];
      checkRows(key,rows);
      if (rows.at(-1)?.no !== total || rows.at(-1)?.input.at(-1).seq !== state.seq)
        throw Error('Memory sequence watermark mismatch');
      for (const old of obsolete) {
        const path = join(folder,old.file);
        if (regular(path)) {
          decodeArchive(key,old,read(path));
          unlinkSync(path);
          syncParent(path);
          fault('eviction');
        }
        cache.delete(old.file);
      }
      state.layout = after;
      state.pending = tail;
      state.archivesHash = hash(published);
      delete state.rotation;
      save(statePath,state);
      fault('commit');
    }
    const files = index.archives.map(archive);
    const rows = [...files.flat(),...state.pending];
    checkRows(key,rows);
    if ((rows.at(-1)?.no ?? 0) !== total || (rows.at(-1)?.input.at(-1).seq ?? 0) !== state.seq)
      throw Error('Memory sequence watermark mismatch');
    return {state,index,files};
  }

  function current() {
    guard();
    if (!isDeepStrictEqual(load(bindingPath, key), registration)) throw Error('Memory registration mismatch');
    const state = load(statePath, key);
    let index = load(indexPath, key);
    const { total, seq, pending, seen, messages, evict } = state;
    if (state.every !== every || state.keep !== keep || state.claimed !== claimed ||
        !natural(total) || !natural(seq) || !natural(index.version) || !Array.isArray(pending) ||
        (!state.layout && pending.length > every) || !checkedHistory(seen, workLimit) || !checkedHistory(messages, messageLimit) ||
        seen.length !== Math.min(total, workLimit)) throw Error('Invalid pending memory state');

    if (state.rotation !== undefined && (!state.layout || !Array.isArray(state.rotation?.before)))
      throw Error('Invalid archive checkpoint');
    if (state.layout !== undefined) {
      if (!managed || evict !== null) throw Error('Invalid managed memory layout');
      return mixed(state, index);
    }
    const batch = (total - pending.length) / every;
    const full = pending.length === every;
    const published = full && index.archives.at(-1)?.batch === batch + 1;
    const latest = published ? batch + 1 : batch;
    if (!natural(batch) || index.version < latest) throw Error('Invalid archive checkpoint');
    validateArchives(index.archives, latest, { every, keep });
    // The only valid split transaction is a published index with the complete durable batch still pending.
    const before = published ? [...(evict ? [evict] : []), ...index.archives.slice(0, -1)] : index.archives;
    validateArchives(before, batch, { every, keep });
    if (state.archivesHash !== hash(before) || (full && !isDeepStrictEqual(evict, batch >= keep ? before[0] : null)))
      throw Error('Inconsistent archive checkpoint');

    let files = before.map(archive);
    const rows = [...files.flat(), ...pending];
    checkRows(key, rows);
    if ((rows.at(-1)?.no ?? 0) !== total || (rows.at(-1)?.input.at(-1).seq ?? 0) !== seq)
      throw Error('Memory sequence watermark mismatch');

    if (full) {
      const { entry, text } = encodeArchive(key, batch + 1, pending);
      const path = join(folder, entry.file);
      if (!published) {
        if (!regular(path)) atomic(path, text);
        if (read(path) !== text) throw Error('Conflicting archive destination');
        fault('archive');
        index = publish(index, { archives: [...before, entry].slice(-keep) });
        fault('index');
      } else if (!isDeepStrictEqual(index.archives.at(-1), entry)) {
        throw Error('Published archive does not match pending batch');
      }
      files = index.archives.map(archive);
      state.pending = [];
      state.archivesHash = hash(index.archives);
      save(statePath, state);
      fault('commit');
    }
    retire(state, full ? batch + 1 : batch);
    // Another handle may have rotated out files since this handle last read the index.
    if (cache.size > index.archives.length) {
      const keepFiles = new Set(index.archives.map(a => a.file));
      for (const name of cache.keys()) if (!keepFiles.has(name)) cache.delete(name);
    }
    return { state, index, files };
  }

  function prepareAppend(input) {
    const round = validateRound(input);
    if (round.target !== key) throw Error('Memory target mismatch');
    const { state, index, files } = current();
    const seen = new Map(state.seen);
    const messages = new Map(state.messages);
    // For larger custom retention windows, also check IDs still present outside the digest ring.
    if (files.flat().length + state.pending.length > workLimit ||
        state.messages.length === messageLimit) {
      for (const { no, ...prior } of [...files.flat(), ...state.pending]) {
        const normalized = validateRound(prior);
        seen.set(...fingerprint(normalized));
        for (const message of [...normalized.input, ...normalized.sent]) messages.set(...fingerprint(message));
      }
    }
    const work = fingerprint(round);
    if (seen.has(work[0])) {
      if (seen.get(work[0]) !== work[1]) throw Error('Conflicting work ID');
      return false;
    }
    const incoming = round.input;
    const added = [...incoming, ...round.sent].map(fingerprint);
    for (const [id, value] of added) {
      if (messages.has(id) && messages.get(id) !== value) throw Error('Conflicting QQ message ID');
    }
    const seq = incoming.at(-1).seq;
    if (seq <= state.seq) return false;
    if (incoming[0].seq <= state.seq || added.some(([id]) => messages.has(id)))
      throw Error('Overlapping or repeated QQ input or receipt');
    if (!natural(state.total + 1)) throw RangeError('Memory count overflow');
    return { round, state, index, seq, work, added };
  }

  function append(input) {
    const prepared = prepareAppend(input);
    if (!prepared) return false;
    const { round, state, index, seq, work, added } = prepared;
    state.total++;
    state.seq = seq;
    state.pending.push({ ...round, no: state.total });
    state.seen = [...state.seen, work].slice(-workLimit);
    state.messages = [...state.messages, ...added].slice(-messageLimit);
    const adaptive = managed && (state.layout || settings.every !== every || settings.keep !== keep);
    if (adaptive) {
      // One durable intent includes the selected policy and old index. Recovery
      // never uses newer UI settings to re-interpret an interrupted rotation.
      state.layout ??= priorLayout(state);
      state.rotation = { before:index.archives, version:index.version, every:settings.every, keep:settings.keep };
    }
    const full = !adaptive && state.pending.length === every;
    if (full && index.archives.length === keep) state.evict = index.archives[0];
    save(statePath, state);
    fault('pending');
    if (full || adaptive) current();
    return true;
  }

  function snapshot() {
    const { state: { total, seq, pending }, files, index } = current();
    return { total, seq, pending, files: structuredClone(files), index };
  }

  // Check the same binding, journal, archives and pending sequence as a full
  // snapshot. Page acknowledgement does not need copies of retained content.
  function position() {
    const { state: { total, seq }, index } = current();
    return { total, seq, index };
  }

  // Always verify the complete published index. Clone only the batches a
  // reader needs to project, keeping verified cached rows private to the store.
  function selectArchives(batches) {
    const { files, index } = current();
    return structuredClone(files.filter((_, i) => batches.has(index.archives[i].batch)).flat());
  }

  function updateIndex(patch) {
    if (!patch || Object.getPrototypeOf(patch) !== Object.prototype ||
        Object.keys(patch).some(k => protectedKeys.has(k)) ||
        !isDeepStrictEqual(patch, JSON.parse(JSON.stringify(patch)))) throw TypeError('Invalid index metadata');
    const { index } = current();
    return publish(index, patch);
  }

  function auxiliaryPath(name) {
    if (!auxiliary.has(name)) throw TypeError('Unsupported memory filename');
    current();
    return join(dir, name);
  }

  function writeText(name, text) {
    if (typeof text !== 'string') throw TypeError('Expected UTF-8 memory text');
    if (name === 'Special.md' && Buffer.byteLength(text) > settings.maxBytes)
      throw RangeError('Special.md exceeds maxBytes');
    atomic(auxiliaryPath(name), text);
  }

  withLock(() => { initialize(); current(); });
  const protectedCall = fn => (...args) => withLock(() => fn(...args));
  return Object.freeze({
    dir, key, get settings() { return settings; }, withLock,
    ...(managed ? {
      superBot: options.superBot, useSettings(next) { settings = config(next); },
      // Seeding the mandatory header or inheriting a verified predecessor is
      // not an append. A reduced quota must never truncate the existing book.
      reduceSpecial: protectedCall((before,text) => {
        const path = auxiliaryPath('Special.md');
        const old = read(path);
        if (typeof old !== 'string' || typeof text !== 'string' || sha256(old) !== before ||
            current().index.special?.hash !== before || Buffer.byteLength(text) >= Buffer.byteLength(old))
          throw Error('SPECIAL_INTEGRITY');
        atomic(path,text);
      }),
      initializeSpecial: protectedCall(text => {
        const path = auxiliaryPath('Special.md');
        if (typeof text !== 'string' || regular(path) || current().index.special) throw Error('SPECIAL_EXISTS');
        atomic(path,text);
      })
    } : {}),
    recentIds: protectedCall(() => new Set(current().state.messages.map(([digest]) => digest))),
    validateAppend: protectedCall(input => Boolean(prepareAppend(input))),
    append: protectedCall(append), snapshot: protectedCall(snapshot), recover: protectedCall(snapshot),
    selectArchives: protectedCall(selectArchives), position: protectedCall(position),
    manifest: protectedCall(() => current().index), updateIndex: protectedCall(updateIndex),
    readText: protectedCall(name => read(auxiliaryPath(name))), writeText: protectedCall(writeText)
  });
}
