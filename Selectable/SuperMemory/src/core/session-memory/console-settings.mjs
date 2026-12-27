import { normalizeTakeoverLimit } from './config.mjs'

const MB = 1024 * 1024

export const CONSOLE_DEFAULTS = Object.freeze({
  takeoverEnabled: true,
  takeoverLimit: 1,
  crossReadEnabled: true,
  every: 5,
  keep: 5,
  crossReadEvery: 6,
  specialMaxBytes: 1_000_000,
  takeoverTail: 4,
  replacementTail: 4,
  logRetentionDays: 7,
})

const KEYS = Object.freeze(Object.keys(CONSOLE_DEFAULTS))
const isPlain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const integerAtLeast = (value, min) => Number.isSafeInteger(value) && value >= min

export function normalizeConsoleSettings(input = {}) {
  if (!isPlain(input)) throw Error('CONSOLE_SETTINGS_INVALID')
  if (Object.keys(input).some(key => !KEYS.includes(key))) throw Error('CONSOLE_SETTINGS_INVALID')
  const next = { ...CONSOLE_DEFAULTS, ...input }
  if (typeof next.takeoverEnabled !== 'boolean' || typeof next.crossReadEnabled !== 'boolean')
    throw Error('CONSOLE_SETTINGS_INVALID')
  if (!integerAtLeast(next.every, 1) || !integerAtLeast(next.keep, 1)
    || !integerAtLeast(next.crossReadEvery, 1)
    || !integerAtLeast(next.specialMaxBytes, 1)
    || next.specialMaxBytes > 100 * MB
    || !integerAtLeast(next.takeoverTail, 0) || next.takeoverTail > 1024
    || !integerAtLeast(next.replacementTail, 0) || next.replacementTail > 1024
    || next.logRetentionDays !== 7) throw Error('CONSOLE_SETTINGS_INVALID')
  if (!Number.isSafeInteger(next.takeoverLimit)) throw Error('CONSOLE_SETTINGS_INVALID')
  next.takeoverLimit = normalizeTakeoverLimit(next.takeoverLimit)
  return Object.freeze(next)
}

export function toRuntimeSettings(settings) {
  const normalized = normalizeConsoleSettings(settings)
  return Object.freeze({
    every: normalized.every,
    keep: normalized.keep,
    sync: normalized.crossReadEvery,
    tail: normalized.takeoverTail,
    maxBytes: normalized.specialMaxBytes,
    takeoverEnabled: normalized.takeoverEnabled,
    takeoverLimit: normalized.takeoverLimit,
    replacementTail: normalized.replacementTail,
    crossReadEnabled: normalized.crossReadEnabled,
  })
}

export function mergeConsoleSettings(current, patch) {
  if (!isPlain(patch)) throw Error('CONSOLE_SETTINGS_INVALID')
  return normalizeConsoleSettings({ ...normalizeConsoleSettings(current), ...patch })
}
