import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { sha256 } from '../archive.mjs'
import { config, identity } from '../config.mjs'
import { openSpecial } from '../edit.mjs'
import { openStore } from '../store.mjs'

const json = value => JSON.stringify(value, null, 2) + '\n'

function sourceText(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false, bigint: true })
  if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n)
    throw Error('LEGACY_SOURCE_UNSAFE')
  return readFileSync(path, 'utf8')
}

function review(reason, extra = {}) {
  return Object.freeze({ status: 'REVIEW_REQUIRED', reason, ...extra })
}

function inspectBundle(source, binding, settings) {
  let text
  try { text = sourceText(source) }
  catch (error) { return review(error.message) }
  let bundle
  try { bundle = JSON.parse(text) }
  catch { return review('LEGACY_JSON_INVALID') }
  const key = identity(binding)
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle) || bundle.schema !== 0)
    return review('LEGACY_SCHEMA_UNSUPPORTED')
  if (bundle.key !== key) return review('LEGACY_BINDING_MISMATCH', { key })
  if (!Array.isArray(bundle.rounds) || bundle.rounds.length > 1_000_000)
    return review('LEGACY_ROUNDS_INVALID', { key })
  if (bundle.special !== undefined && bundle.special !== null && !Array.isArray(bundle.special))
    return review('LEGACY_SPECIAL_INVALID', { key })
  const normalized = { ...settings }
  if (bundle.every !== undefined) normalized.every = bundle.every
  if (bundle.keep !== undefined) normalized.keep = bundle.keep
  let safeSettings
  try { safeSettings = config(normalized) }
  catch (error) { return review('LEGACY_SETTINGS_INVALID', { detail: error.message }) }
  return Object.freeze({
    status: 'READY', key, text, bundle, settings: safeSettings,
    sourceDigest: sha256(text), rounds: bundle.rounds.length, special: bundle.special?.length ?? 0
  })
}

/**
 * Read the declared schema-0 bundle and migrate it into a new current-format
 * directory. The source is never written. Dry-run performs every structural
 * check without creating a destination.
 */
export function migrateLegacyBundle(source, destination, binding, options = {}) {
  if (typeof source !== 'string' || typeof destination !== 'string') throw TypeError('LEGACY_PATH')
  const settings = options.settings && Object.getPrototypeOf(options.settings) === Object.prototype
    ? options.settings : {}
  const checked = inspectBundle(source, binding, settings)
  if (checked.status !== 'READY') return checked
  if (resolve(source) === resolve(destination)) return review('LEGACY_DESTINATION_SOURCE_SAME')
  const destinationStat = lstatSync(destination, { throwIfNoEntry: false, bigint: true })
  if (destinationStat && (!destinationStat.isDirectory() || destinationStat.isSymbolicLink()))
    return review('LEGACY_DESTINATION_UNSAFE')
  if (options.dryRun === true)
    return Object.freeze({ ...checked, status: 'READY', destination: resolve(destination) })

  const parent = dirname(resolve(destination))
  mkdirSync(parent, { recursive: true })
  if (destinationStat && lstatSync(destination, { bigint: true }).nlink !== 1n)
    return review('LEGACY_DESTINATION_UNSAFE')
  if (destinationStat && readdirSync(destination).length)
    return review('LEGACY_DESTINATION_NOT_EMPTY')
  const reportPath = resolve(destination) + '.migration-report.json'
  if (lstatSync(reportPath, { throwIfNoEntry: false, bigint: true }))
    return review('LEGACY_REPORT_EXISTS')
  const stage = mkdtempSync(join(parent, '.memory-migration-'))
  try {
    const store = openStore(stage, binding, { settings: checked.settings })
    for (const round of checked.bundle.rounds) {
      if (!store.append(round)) throw Error('LEGACY_DUPLICATE_OR_OUT_OF_ORDER')
    }
    if (checked.bundle.special?.length) {
      const book = openSpecial(store)
      let current = book.read()
      for (const event of checked.bundle.special) {
        current = book.apply(current.version, [{ put: event }])
      }
    }
    if (!destinationStat) mkdirSync(destination)
    renameSync(join(stage, binding.sid), join(resolve(destination), binding.sid))
    const report = {
      schema: 1,
      status: 'MIGRATED',
      sourceDigest: checked.sourceDigest,
      sourceSchema: 0,
      target: checked.key,
      rounds: checked.rounds,
      special: checked.special,
      destination: resolve(destination),
      sourceUnchanged: sha256(sourceText(source)) === checked.sourceDigest
    }
    writeFileSync(reportPath, json(report), { encoding: 'utf8', flag: 'wx' })
    return Object.freeze({ ...report, reportPath })
  } catch (error) {
    return review('LEGACY_MIGRATION_FAILED', { detail: error.message, sourceDigest: checked.sourceDigest })
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
