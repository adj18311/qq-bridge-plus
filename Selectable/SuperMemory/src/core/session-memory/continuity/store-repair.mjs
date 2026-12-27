import {
  lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { config, identity } from '../config.mjs'
import { archiveName, checkRows, decodeArchive, sha256 } from '../archive.mjs'

const digest = /^[0-9a-f]{64}$/
const hash = value => sha256(JSON.stringify(value))
const json = value => JSON.stringify(value, null, 2) + '\n'
const envelope = value => json({ ...value, checksum: hash(value) })

function regular(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false, bigint: true })
  if (!stat) return false
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n)
    throw Error('Unsafe recovery file: ' + path)
  return true
}

function read(path) {
  if (!regular(path)) return null
  return readFileSync(path, 'utf8')
}

function parseEnvelope(path, key) {
  const raw = read(path)
  if (raw === null) return { ok: false, reason: 'MISSING', raw: null, data: null }
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      return { ok: false, reason: 'NOT_OBJECT', raw, data: null }
    const { checksum, ...data } = parsed
    if (data.schema !== 1 || data.key !== key || checksum !== hash(data))
      return { ok: false, reason: 'CHECKSUM_OR_BINDING', raw, data }
    return { ok: true, reason: null, raw, data }
  } catch {
    return { ok: false, reason: 'INVALID_JSON', raw, data: null }
  }
}

function atomic(path, text) {
  const temp = path + '.' + randomUUID() + '.repair.tmp'
  try {
    writeFileSync(temp, text, { encoding: 'utf8', flag: 'wx' })
    renameSync(temp, path)
  } finally {
    if (regular(temp)) unlinkSync(temp)
  }
}

function archiveBounds(text) {
  const rows = [...text.matchAll(/^## 第 (\d+) 轮$/gm)].map(match => Number(match[1]))
  if (!rows.length) throw Error('ARCHIVE_HAS_NO_ROUNDS')
  return { start: rows[0], end: rows.at(-1) }
}

function scanArchives(folder, key, every) {
  const folderStat = lstatSync(folder, { throwIfNoEntry: false, bigint: true })
  if (!folderStat?.isDirectory() || folderStat.isSymbolicLink())
    throw Error('MEMORY_ARCHIVE_FOLDER_MISSING')
  const names = readdirSync(folder).filter(name => /^memory_\d+\.md$/u.test(name))
    .sort((a, b) => Number(a.slice(7, -3)) - Number(b.slice(7, -3)))
  const entries = []
  const rows = []
  for (const name of names) {
    const batch = Number(name.slice(7, -3))
    if (!Number.isSafeInteger(batch) || batch < 1 || name !== archiveName(batch))
      throw Error('ARCHIVE_NAME_INVALID: ' + name)
    const text = read(join(folder, name))
    const bounds = archiveBounds(text)
    const entry = { batch, ...bounds, file: name, sha256: sha256(text) }
    const decoded = decodeArchive(key, entry, text)
    if (decoded.length !== every || decoded[0].no !== bounds.start || decoded.at(-1).no !== bounds.end)
      throw Error('ARCHIVE_BATCH_INVALID: ' + name)
    entries.push(entry)
    rows.push(...decoded)
  }
  for (const [i, entry] of entries.entries()) {
    if (entry.batch !== i + 1) throw Error('ARCHIVE_GAP: ' + entry.batch)
  }
  checkRows(key, rows)
  return { entries, rows }
}

function review(target, reason, details = {}) {
  return Object.freeze({ status: 'REVIEW_REQUIRED', target, reason, ...details })
}

function makeQuarantine(dir) {
  const qdir = join(dir, 'RECOVERY_QUARANTINE', Date.now() + '-' + randomUUID())
  mkdirSync(qdir, { recursive: true })
  return qdir
}

function targetPaths(root, binding) {
  const key = identity(binding)
  const dir = join(resolve(root), binding.sid)
  return {
    key,
    dir,
    folder: join(dir, 'memories'),
    binding: join(dir, 'MEMORY_BINDING.json'),
    pending: join(dir, 'PENDING.json'),
    index: join(dir, 'MEMORY_INDEX.json'),
    lock: join(dir, '.memory-lock')
  }
}

/**
 * Repair only an index whose contents can be rebuilt from verified archives
 * and a verified pending journal. The damaged index is moved into a quarantine
 * directory before a replacement is written. Any uncertainty about message
 * content, binding, or an unpublished tail remains REVIEW_REQUIRED.
 */
export function repairMemoryStore(root, binding, options = {}) {
  const { key, dir, folder, binding: bindingPath, pending: pendingPath, index: indexPath, lock } =
    targetPaths(root, binding)
  const settings = config(options.settings)
  if (lstatSync(dir, { throwIfNoEntry: false, bigint: true })?.isSymbolicLink())
    return review(key, 'UNSAFE_MEMORY_DIRECTORY')
  if (lstatSync(lock, { throwIfNoEntry: false, bigint: true }))
    throw Object.assign(Error('MEMORY_BUSY'), { code: 'MEMORY_BUSY' })

  const bindingEnvelope = parseEnvelope(bindingPath, key)
  if (!bindingEnvelope.ok || bindingEnvelope.data.ready !== true)
    return review(key, 'BINDING_UNAVAILABLE', { detail: bindingEnvelope.reason })

  const pendingEnvelope = parseEnvelope(pendingPath, key)
  if (!pendingEnvelope.ok)
    return review(key, 'PENDING_UNAVAILABLE', { detail: pendingEnvelope.reason })
  const state = pendingEnvelope.data
  if (state.every !== settings.every || state.keep !== settings.keep ||
      !Array.isArray(state.pending) || !Number.isSafeInteger(state.total) ||
      !Number.isSafeInteger(state.seq) || state.total < 0 || state.seq < 0)
    return review(key, 'PENDING_INVALID_FIELDS')

  const folderStat = lstatSync(folder, { throwIfNoEntry: false, bigint: true })
  if (!folderStat?.isDirectory() || folderStat.isSymbolicLink())
    return review(key, 'MEMORY_ARCHIVE_FOLDER_MISSING')
  let archives
  try { archives = scanArchives(folder, key, settings.every) }
  catch (error) { return review(key, 'ARCHIVE_UNAVAILABLE', { detail: error.message }) }

  const indexEnvelope = parseEnvelope(indexPath, key)
  if (indexEnvelope.ok) {
    if (JSON.stringify(indexEnvelope.data.archives) !== JSON.stringify(archives.entries))
      return review(key, 'ARCHIVE_INDEX_MISMATCH')
    return Object.freeze({ status: 'CLEAN', target: key, archives: archives.entries.length })
  }
  if (indexEnvelope.data && Object.hasOwn(indexEnvelope.data, 'special'))
    return review(key, 'INDEX_SPECIAL_METADATA_UNAVAILABLE', { detail: indexEnvelope.reason })
  if (indexEnvelope.data && indexEnvelope.data.key !== undefined && indexEnvelope.data.key !== key)
    return review(key, 'INDEX_BINDING_MISMATCH', { detail: indexEnvelope.reason })

  const pending = state.pending
  const allRows = [...archives.rows, ...pending]
  try { checkRows(key, allRows) }
  catch (error) { return review(key, 'SEQUENCE_UNAVAILABLE', { detail: error.message }) }
  if (allRows.length !== state.total || (allRows.at(-1)?.input.at(-1).seq ?? 0) !== state.seq)
    return review(key, 'SEQUENCE_WATERMARK_MISMATCH')

  const batch = (state.total - pending.length) / settings.every
  if (!Number.isSafeInteger(batch) || batch < 0) return review(key, 'PENDING_BATCH_INVALID')
  const published = pending.length === settings.every && archives.entries.at(-1)?.batch === batch + 1
  const expectedLast = published ? batch + 1 : batch
  if ((expectedLast === 0 && archives.entries.length) ||
      (expectedLast > 0 && archives.entries.at(-1)?.batch !== expectedLast))
    return review(key, 'ARCHIVE_PENDING_BOUNDARY_UNKNOWN')
  const retainedAll = archives.entries.slice(-settings.keep)
  const retained = published ? retainedAll : retainedAll
  const before = published ? retained.slice(0, -1) : retained
  const nextIndex = { schema: 1, key, version: expectedLast, archives: retained }
  const nextState = { ...state, archivesHash: hash(before) }
  const report = {
    schema: 1,
    target: key,
    status: 'REPAIRED',
    reason: indexEnvelope.reason,
    quarantined: ['MEMORY_INDEX.json'],
    archives: retained.map(entry => entry.file),
    pendingRounds: pending.length,
    lostRounds: 0,
    metadata: 'index rebuilt from verified archive bodies and pending journal'
  }
  const qdir = makeQuarantine(dir)
  if (regular(indexPath)) renameSync(indexPath, join(qdir, 'MEMORY_INDEX.json'))
  atomic(indexPath, envelope(nextIndex))
  atomic(pendingPath, envelope(nextState))
  atomic(join(qdir, 'REPORT.json'), json({ ...report, quarantine: qdir }))
  return Object.freeze({ ...report, quarantine: qdir, version: nextIndex.version })
}
