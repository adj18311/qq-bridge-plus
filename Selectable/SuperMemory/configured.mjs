// Host-only composition for the ordinary bridge launcher. Only data settings
// may come from JSON. Policy, native client, identity and paths come from the host.
import { isAbsolute, relative, resolve, sep, dirname } from 'node:path'
import { lstatSync } from 'node:fs'
import { z } from 'zod'
import { config as memorySettings, assertSid, normalizeTakeoverLimit } from './src/core/session-memory/config.mjs'
import { createPolicy, approveDigest } from './src/core/session-memory/policy.mjs'
import { sha256 } from './src/core/session-memory/archive.mjs'
import { insideInstallation, project as installedProject } from './src/core/session-memory/roots.mjs'
import { reviewBinding } from './src/core/session-memory/host.mjs'
import { cell } from './src/core/session-memory/state.mjs'
import { checkDirectory } from './src/core/session-memory/continuity/super-files.mjs'
import { deferDesktop } from './src/core/session-memory/continuity/super-desktop.mjs'
import { openIntegrated } from './src/core/session-memory/integration/host.mjs'

const key = z.string().regex(/^(group|private):[1-9]\d*$/)
const positive = z.number().int().positive()
const timeout = positive.max(3600000)
const settings = z.strictObject({
  enabled: z.literal(true),
  botQQ: z.string().regex(/^[1-9]\d*$/),
  every: positive.default(5), keep: positive.default(5),
  crossReadEvery: positive.default(6), tail: z.number().int().min(0).max(1024).default(4), takeoverTail: z.number().int().min(0).max(1024).optional(),
  takeoverEnabled: z.boolean().default(true), crossReadEnabled: z.boolean().default(true),
  specialMaxBytes: z.number().int().min(1).max(100 * 1024 * 1024).default(1_000_000),
  replacementTail: z.number().int().min(0).max(1024).optional(), logRetentionDays: z.literal(7).default(7),
  takeoverLimit: z.number().int().default(1),
  replacementTimeoutMs: timeout.default(120000), desktopTimeoutMs: timeout.default(12000),
  startupGraceMs: z.number().int().min(0).max(60000).default(500)
})
const check = (ok, code = 'CONFIG_INVALID') => { if (!ok) throw Error('SUPERMEMORY_' + code) }
const ack = ({ challenge, digest }) => ({ approved: true, challenge, digest })
const withoutSid = value => value.slice(value.indexOf(':') + 1)

export function assertHostProject(project, implicitResident = false) {
  check(insideInstallation(project, 'project') && (!implicitResident || project === installedProject), 'PROJECT_MISMATCH')
}

function validateWorkspace(project, cwd) {
  assertHostProject(project)
  const local = relative(project, cwd)
  check(isAbsolute(cwd) && resolve(cwd) === cwd && !isAbsolute(local) && !local.split(sep).includes('..'), 'WORKSPACE')
  let parent = cwd
  while (!lstatSync(parent, { throwIfNoEntry: false })) parent = dirname(parent)
  checkDirectory(parent)
}

export function createConfiguredPlan({ config, keys: scope, projectRoot, ownerQQ, client, cwd, reviewText, onConsoleEvent }) {
  check(config?.enabled === true, 'PLAN_REQUIRED')
  // Old installations may still contain keys. It is never an authority.
  const { keys: ignored, approvedShares: obsolete, ...optionsOnly } = config
  const parsed = settings.safeParse(optionsOnly)
  check(parsed.success)
  const cfg = parsed.data
  const roster = z.array(key).min(1).max(256).safeParse(scope)
  check(roster.success, 'BAD_SCOPE')
  const keys = Object.freeze(roster.data), admin = 'private:' + ownerQQ
  check(new Set(keys).size === keys.length && keys.includes(admin) && cfg.botQQ !== ownerQQ, 'BAD_SCOPE')
  check(typeof client?.callUnary === 'function' && typeof client.openSnapshotStream === 'function'
    && typeof reviewText === 'function', 'DESKTOP_REQUIRED')
  validateWorkspace(projectRoot, cwd)
  const revision = sha256(JSON.stringify(['host-direct-v1', ownerQQ, cfg.botQQ, keys]))
  const configSettings = memorySettings({ every: cfg.every, keep: cfg.keep, sync: cfg.crossReadEvery, tail: cfg.takeoverTail ?? cfg.tail, maxBytes: cfg.specialMaxBytes })
  const takeoverLimit = normalizeTakeoverLimit(cfg.takeoverLimit)
  let bridge, host
  const session = k => keys.includes(k) && bridge?.allowed(k) === true ? bridge.session(k) : null
  const home = actor => actor && keys.find(k => session(k) === actor)
  // Make the exception specific to outgoing replies to the current administrator.
  // Authorizing the actor alone would also exempt every group they control.
  const isAdminPrivateReply = key => key === admin && bridge?.ownerQQ === ownerQQ
    && bridge.isAdminPrivate?.(key) === true && !!session(key)
  const consoleSettings = { takeoverEnabled: cfg.takeoverEnabled, crossReadEnabled: cfg.crossReadEnabled,
    replacementTail: cfg.replacementTail ?? cfg.tail }
  function allow({ actor, key, target, operation, action }) {
    const sid = session(key)
    return !!sid && !!home(actor) && target === sid + ':' + key && !!session(admin)
      && (operation !== 'autonomy' || (action !== 'take' || consoleSettings.takeoverEnabled)
        && bridge.toolEnabled('qq_takeover') === true)
  }
  const policy = createPolicy({ revision, isAdminPrivateReply,
    reviewSend(draft) {
      const key = withoutSid(draft.target)
      if (draft.delegate || draft.source !== draft.target || !allow({ ...draft, key })
        || host?.status(key).actor !== draft.actor || reviewText(draft.text, [], true) !== true) return null
      return { review: 'allow', digest: approveDigest(draft) }
    }
  })
  const options = { enabled: true, basicCompanion: true, directCrossRead: true, botQQ: cfg.botQQ, keys, settings: configSettings, takeoverLimit, allow, policy,
    onConsoleEvent, consoleSettings, onConsoleSettings: next => { consoleSettings.takeoverEnabled = next.takeoverEnabled },
    superMemory: { enabled: true, project: projectRoot, replacementTimeoutMs: cfg.replacementTimeoutMs,
      startupGraceMs: cfg.startupGraceMs, desktopTimeoutMs: cfg.desktopTimeoutMs } }

  async function openResident(service, credential) {
    check(!bridge && service.ownerQQ === ownerQQ && typeof credential === 'function', 'BAD_SCOPE')
    bridge = service
    check(await bridge.prepare() === true && keys.every(k => bridge.allowed(k) === true), 'DESKTOP_UNAVAILABLE')
    // Snapshot the registry before provisioning. New seats must not look like rollout seats.
    const previous = Object.fromEntries(keys.map(k => [k, session(k)]).filter(([, id]) => id != null))
    const ids = []
    for (const k of keys) {
      check(bridge.allowed(k) === true, 'BAD_SCOPE')
      ids.push(assertSid(previous[k] ?? await bridge.ensure(k)))
    }
    check(new Set(ids).size === keys.length && keys.every((k, i) => session(k) === ids[i]), 'STALE_BINDING')

    // A single original scope per seat is enough. The verified durable consumer
    // ledger also covers a restart between a model request and its local release.
    const original = new Map(), startupScopes = new Set()
    function row(k, actor, contextId) {
      const from = home(actor)
      if (!from || !session(k)) return null
      return { key: k, kind: k.split(':')[0], sessionId: actor, version: revision,
        seat: 'S' + (keys.indexOf(from) + 1), target: 'S' + (keys.indexOf(k) + 1),
        ...(contextId ? { contextId } : {}) }
    }
    // A slow seat initially exposes only its holding inbox. Stage the real
    // ledger with the other seat bindings, and publish it only on commit.
    function stageScope({ index, key, next, store }) {
      check(key === keys[index] && session(key) === next && store.key === next + ':' + key, 'STALE_SCOPE')
      const debt = cell(store, 'MODEL_SCOPE.json', null).read()
      const binding = debt?.contextId && row(key, debt.actor, debt.contextId)
      check(!debt || debt.key === key, 'STALE_SCOPE')
      return () => {
        if (binding) original.set(key, binding)
        else original.delete(key)
        // A missing former actor must fail the real receipt check locally.
        // Never derive an old binding from an incoming forget request.
        if (debt) startupScopes.add(key)
        else startupScopes.delete(key)
      }
    }
    const isolation = { enabled: true,
      resolve(query, purpose) {
        if (purpose === 'forget') return [...original.values()].find(e => e.contextId === query.contextId)
        const k = query.key ?? keys[Number(query.target.slice(1)) - 1]
        if (!session(k)) return null
        const status = host?.[reviewBinding](k)
        if (status?.frozen) return null
        const binding = row(k, status?.actor ?? session(k), query.contextId)
        if (binding?.contextId && binding.seat === query.seat && binding.target === query.target
          && binding.kind === query.kind) original.set(k, binding)
        return binding
      },
      reviewer(event) {
        const { key, source, kind, text, binding } = event
        if (!session(key) || !session(source) || !home(binding.sessionId) || reviewText(text, event.previous, kind === 'reply') !== true) return null
        if (source !== key) return null
        return ack(event)
      }
    }
    const special = { revision: () => revision, review(event) {
      if (!allow(event) || host?.status(event.key).actor !== event.actor || event.request.scope === 'shareable'
        || event.reference?.scope === 'shareable' || event.messages.some(m => !m.uid || reviewText(m.text) !== true)
        || event.request.notes?.some(text => reviewText(text) !== true)) return null
      return { ...ack(event), classification: event.classification }
    } }
    const control = { enabled: true, approve: e => allow(e) && !!session(e.source)
      && host?.status(e.source).actor === e.actor && e.key !== admin }
    const desktop = { client, cwd, ids, timeoutMs: cfg.desktopTimeoutMs,
      crossRead: target => host?.crossRead?.(keys[Number(target.slice(1)) - 1], true),
      onVerified: (id, turn) => host?.basic?.verifiedTurn(id, turn),
      witnessed: (...args) => host?.basic?.witnessed(...args) }
    const plan = deferDesktop({ ...options, superMemory: { ...options.superMemory, previous },
      onReady: value => { host = value } }, {
      enabled: true, revision, desktop, isolation, control, special, isAdminPrivateReply,
      // No identity or relationship can be inferred solely from the model.
      people: { revision: () => revision, review: () => null }
    }, async (prepared, bound) => {
      for (const [index, store] of bound.stores.entries())
        stageScope({ index, key: keys[index], next: ids[index], store })()
      bound.desktop.register(stageScope, ({ key }) => {
        original.delete(key)
        startupScopes.delete(key)
      })
      return openIntegrated({ ...prepared, claimStartupScope: key => startupScopes.delete(key) }, bound)
    })
    return plan.openResident(bridge, credential)
  }
  return Object.freeze({ ...options, openResident })
}
