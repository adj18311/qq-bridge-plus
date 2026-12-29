// Side-effect free. This file is shared by the root and Basic entry points.
// The launcher owns the plan. The optional module receives neither the live
// bridge object nor a credential, and cannot select a different data directory.
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lstatSync, realpathSync } from 'node:fs'
import { createRosterInbox } from './supermemory-roster-inbox.mjs'
import { createSuperMemoryConsoleHost } from './supermemory-console-host.mjs'

const check = (condition, code) => { if (!condition) throw Error('SUPERMEMORY_' + code) }

// Compatibility for a trusted launcher which explicitly installs the
// development core in this process before loading the bridge. Nothing on
// disk is discovered or imported here. An absent core has no side effects.
let localLaunch = null
let replayScope = null
export function publishLocalMemoryPlan(implementation) {
  check(!localLaunch && implementation?.plan?.enabled === true &&
    ['startProjectMemory','projectSender','serveSuperMemoryTool','assertMemorySid']
      .every(name => typeof implementation[name] === 'function'), 'BAD_LOCAL_PLAN')
  localLaunch = Object.freeze({ ...implementation })
}
export function publishMemoryReplay(current, register) {
  check(typeof current === 'function' && typeof register === 'function' &&
    (!replayScope || (current === replayScope.current && register === replayScope.register)), 'REPLAY_CONFLICT')
  replayScope ??= Object.freeze({ current, register })
}
export const memoryBootstrap = Object.freeze({
  launch: () => localLaunch,
  projectMemoryPlan: () => localLaunch?.plan ?? null,
  currentOffline: () => replayScope?.current() ?? null,
  registerSuperMemoryTools: (server, binding) =>
    !!binding && binding === replayScope?.current()?.binding && replayScope.register(server, binding),
  superMemoryPath: '/api/socialV2/session-memory',
  createSuperMemoryConsoleHost
})

const installation = resolve(fileURLToPath(new URL('../../', import.meta.url)))

function validHostRoot(root) {
  if (typeof root !== 'string' || !isAbsolute(root) || resolve(root) !== root ||
      dirname(installation) === installation || realpathSync.native(installation) !== installation) return false
  if (process.platform === 'win32' && !/^[a-z]:\\/iu.test(root)) return false
  const local = relative(installation, root)
  if (isAbsolute(local)) return false
  const parts = local ? local.split(sep) : []
  const reserved = ['selectable','supermemory','node_modules','.git','src','basic','shared']
  if (parts.some(part => reserved.includes(part.toLowerCase()))) return false
  let dir = installation
  for (const part of parts) {
    if (part === '..' || part === '.') return false
    dir = join(dir, part)
    const st = lstatSync(dir, { throwIfNoEntry:false })
    if (!st?.isDirectory() || st.isSymbolicLink() || realpathSync.native(dir) !== dir) return false
  }
  return root === dir && !lstatSync(root).isSymbolicLink()
}

function validate(plan, options, checkAccess = true) {
  const { projectRoot, ownerQQ, allowed } = options
  check(plan?.enabled === true && plan.superMemory?.enabled === true, 'PLAN_REQUIRED')
  check(validHostRoot(projectRoot)
    && resolve(plan.superMemory.project ?? projectRoot) === resolve(projectRoot)
    && (plan.superMemory.project === undefined || isAbsolute(plan.superMemory.project)), 'PROJECT_MISMATCH')
  const { keys, botQQ } = plan
  check(typeof botQQ === 'string' && /^[1-9]\d*$/.test(botQQ) && /^[1-9]\d*$/.test(ownerQQ)
    && Array.isArray(keys) && keys.includes('private:' + ownerQQ) && keys.length === new Set(keys).size
    && keys.every(k => typeof k === 'string' && /^(private|group):[1-9]\d*$/.test(k) && (!checkAccess || allowed(k) === true)), 'BAD_SCOPE')
  check(typeof plan.allow === 'function' && typeof plan.policy?.project === 'function'
    && typeof plan.policy?.maySend === 'function' && typeof plan.policy.revision === 'string'
    && plan.policy.revision.trim(), 'POLICY_REQUIRED')
}

// The bridge already normalizes allow/deny on load. Only enumerate explicitly
// named QQ conversations. A wildcard cannot enumerate the user's contacts.
export function bridgeMemoryScope(cfg) {
  const owner = String(cfg?.ownerQQ ?? '')
  const admin = 'private:' + owner
  const peers = new Set()
  for (const [kind, field] of [['private', 'private'], ['group', 'groups']]) {
    const ids = cfg?.allow?.[field] ?? []
    const denied = cfg?.deny?.[field] ?? []
    check(Array.isArray(ids) && Array.isArray(denied), 'BAD_SCOPE')
    const blocked = new Set(denied.map(String))
    for (const id of ids) {
      const value = String(id)
      if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)) || blocked.has(value)) continue
      peers.add(kind + ':' + value)
    }
  }
  // Deterministic seat order across saves, process restarts and Basic.
  if (!peers.delete(admin)) return Object.freeze([])
  check(peers.size < 256, 'BAD_SCOPE')
  return Object.freeze([admin, ...[...peers].sort()])
}

const sameScope = (left, right) =>
  left?.length === right.length && right.every((key, i) => left[i] === key)

function transitionGuard(keys, botQQ, pending) {
  const set = new Set(keys)
  return Object.freeze({
    owns: key => set.has(key),
    isBot: id => String(id) === botQQ,
    capture(key, ...args) {
      if (!set.has(key)) return
      pending.capture(key, ...args)
    },
    retire() {},
    async invoke() { throw Error('SUPERMEMORY_RELOADING') },
    requireDiscardProof: true
  })
}

// Basic's passive HTTP wait may outlive its resident. Hold only the identity
// of that wait and its native turn. No timer, new prompt or disk state here.
export function createRosterWaitHandoff({ inspect, release, priority, discard }) {
  const retained = new Map()
  const unseen = (st, item) => Number.isSafeInteger(item?.seq) && !!item.reason &&
    !st.modelSeenSeqs?.has(item.seq) && st.unread.some(m => m.seq === item.seq && !m.isSelf)

  function remember(keys) {
    const staged = []
    for (const key of keys) {
      const old = inspect(key)
      if (!old?.wait?.messages) continue
      old.wait.rosterReload = true
      retained.set(key, old)
      // A message may have triggered a wake during the wait's quiet window.
      // Never replay a pre-wait trigger or grant cross-session send rights.
      for (const item of old.st.pendingWakeReasons ?? []) {
        if (unseen(old.st, item) && item.seq > old.wait.baseline) staged.push({ key, old, item })
      }
    }
    return basic => {
      if (!basic?.postpone) return
      for (const { key, old, item } of staged) {
        const now = inspect(key)
        if (now?.sid !== old.sid || now.st !== old.st || !unseen(now.st, item)
          || !now.st.pendingWakeReasons?.includes(item)) continue
        basic.postpone(key, item.reason, { seq: item.seq }, priority(item.reason))
        now.st.pendingWakeReasons = now.st.pendingWakeReasons.filter(row => row !== item)
        discard(key, item)
      }
    }
  }

  function confirmedIdle(key, sid, turn) {
    const old = retained.get(key)
    if (!old || old.sid !== sid || !Number.isSafeInteger(turn) || turn < 1 || turn !== old.turn) return
    const now = inspect(key)
    // A fresh wake, session, or waiter is never covered by an earlier proof.
    // The watchdog may already have retired just the matching turn markers.
    if (now?.sid !== sid || now.st !== old.st || (now.wait && now.wait !== old.wait)
      || now.wake !== old.wake || (!now.stalled && (now.turn !== old.turn || now.start !== old.start))) return
    retained.delete(key)
    release(key, sid, turn)
    if (Array.isArray(now.st.pendingWakeReasons)) {
      now.st.pendingWakeReasons = now.st.pendingWakeReasons.filter(item => {
        if (unseen(now.st, item)) return true
        discard(key, item)
        return false
      })
    }
  }

  return Object.freeze({ remember, confirmedIdle, forget: key => retained.delete(key), clear: () => retained.clear() })
}

export function createSuperMemoryHost(options) {
  const { plan, start, publish, current, projectRoot } = options
  let active, opening = false, closing, normalize, boundKeys
  const consoleHost = !options.console ? undefined : options.console.saveConfig ? options.console :
    createSuperMemoryConsoleHost({ ...options.console, projectRoot, runtime: current,
      normalize: raw => normalize(raw), keys: () => boundKeys ?? [] })
  async function bindSuperMemory(api, context) {
    check(!opening && !closing && !active && !current(), 'ALREADY_BOUND')
    check(context?.projectRoot === resolve(projectRoot), 'PROJECT_MISMATCH')
    opening = true
    let runtime
    try {
      // The pre-existing core launcher and the packaged launcher can each
      // nominate a plan. Neither is allowed to open a second consumer.
      const local = api.projectMemoryPlan()
      const core = plan?.()
      check(!local || !core || local === core, 'PLAN_CONFLICT')
      normalize = api.normalizeConsoleSettings
      const managed = !local && !core && typeof options.whitelist === 'function'
      const keys = managed ? bridgeMemoryScope(options.whitelist()) : undefined
      const selected = local ?? core ?? await options.configure?.(api, consoleHost, keys)
      if (managed) check(sameScope(selected?.keys, keys), 'BAD_SCOPE')
      validate(selected, options, false)
      // A resident closure has already captured its root. Pinning a shallow copy cannot redirect it.
      api.assertHostProject(projectRoot, typeof selected.openResident === 'function' && selected.superMemory.project === undefined)
      // The bridge starts in chat mode. Current policy becomes authoritative
      // only after DSH discovery. Do not probe disabled or invalid plans.
      if (options.prepare) check(await options.prepare() === true, 'DESKTOP_UNAVAILABLE')
      validate(selected, options)
      const pinned = { ...selected, keys: Object.freeze([...selected.keys]),
        superMemory: { ...selected.superMemory, project: resolve(projectRoot) } }
      boundKeys = pinned.keys
      if (consoleHost?.record && !pinned.onConsoleEvent) pinned.onConsoleEvent = consoleHost.record
      const pending = managed ? createRosterInbox(pinned.botQQ, options.rosterInbox) : null
      runtime = await start(pinned, api)
      check(runtime && ['owns','invoke','capture','close','drain'].every(k => typeof runtime[k] === 'function')
        && runtime.superMemory && pinned.keys.every(k => runtime.owns(k)) && !current(), 'NOT_READY')
      validate(pinned, options)
      const lease = Object.freeze({
        supportsRpc: () => active?.lease === lease && !active.parked && current() === active.runtime
          && (!options.active || options.active(active.plan) === true)
          && active.runtime.requireDiscardProof !== true && typeof active.runtime.lifecycle !== 'function'
      })
      pending?.replay(runtime, options.allowed)
      publish(runtime, api)
      check(current() === runtime, 'NOT_PUBLISHED')
      active = { runtime, lease, managed, api, plan: pinned, pending }
      return lease
    } catch (error) {
      if (runtime) {
        // Preserve the original failure code even if partial startup left a broken cleanup hook.
        try { if (current() === runtime) publish(null) } catch {}
        try { await runtime.close?.() } catch {}
        try { await runtime.drain?.() } catch {}
      }
      // Never send a Desktop error, a path or chat text to the public module registry.
      const code = error?.message
      throw Error(/^SUPERMEMORY_[A-Z_]+$/.test(code) ? code : 'SUPERMEMORY_START_FAILED')
    } finally {
      opening = false
    }
  }
  // Only the installed, configuration-backed resident follows the bridge's
  // whitelist. Never restart an externally supplied plan or unrelated modules.
  let updating
  // Only retry the consumer after a durable save. Never call the operator's
  // commit callback twice, reauthorize removed peers or start a second writer.
  function rebindLater(state) {
    if (active !== state || !state.parked || !state.retryKeys || state.stopping || state.retryTimer) return
    const delay = Math.min(30000, 500 * 2 ** Math.min(state.retryCount ?? 0, 6))
    state.retryCount = (state.retryCount ?? 0) + 1
    state.retryTimer = setTimeout(async () => {
      state.retryTimer = undefined
      if (state !== active || state.stopping || !state.parked || !state.retryKeys) return
      try {
        if (updating || closing || opening || (options.active && !options.active(state.plan))) return
        const source = options.whitelist()
        if (!sameScope(bridgeMemoryScope(source), state.retryKeys)) return
        await applyWhitelist(source, () => {})
      } catch {
        // Remain fenced until a single owner has opened and validated.
      } finally { rebindLater(state) }
    }, delay)
    state.retryTimer.unref?.()
  }
  function applyWhitelist(proposed, commit) {
    if (updating || closing || opening) throw Error('SUPERMEMORY_RELOADING')
    if (!active?.managed) return commit()
    const keys = bridgeMemoryScope(proposed)
    if (!active.parked && sameScope(boundKeys, keys)) return commit()
    const state = active
    clearTimeout(state.retryTimer)
    state.retryTimer = undefined
    const task = updateScope(state, keys, proposed, commit)
    updating = task
    return task.finally(() => {
      if (updating === task) updating = undefined
      rebindLater(state)
    })
  }

  async function updateScope(state, keys, proposed, commit) {
    const { runtime: old, api, pending } = state
    const guard = transitionGuard(keys, state.plan.botQQ, pending)
    const replay = target => pending.replay(target, options.allowed)
    // Pause new admissions while an existing reply finishes. A failed
    // configuration write or a busy timeout leaves the old consumer intact.
    const prior = current()
    let prepared, resumeWaits, resume = false, committed = false, failedAfterCommit = false
    if (keys.length) {
      prepared = await options.configure(api, consoleHost, keys, proposed)
      check(sameScope(prepared.keys, keys), 'BAD_SCOPE')
    }
    check(active === state && !closing, 'RELOADING')
    try {
      if (old) {
        const end = performance.now() + 8000
        // A native reply still uses the current HTTP tools, wake policy and
        // archive observer. Keep them available until it reaches its normal
        // boundary. A passive message wait is not an in-flight reply.
        while (old.basic && boundKeys.some(key => old.basic.busy(key))) {
          check(performance.now() < end && !closing, 'ROSTER_BUSY')
          await new Promise(resolve => setTimeout(resolve, 40))
        }
        publish(transitionGuard(boundKeys, state.plan.botQQ, pending), api)
        while (boundKeys.some(key => old.status(key).busy)) {
          check(performance.now() < end && !closing, 'ROSTER_BUSY')
          await new Promise(resolve => setTimeout(resolve, 40))
        }
        if (old.lifecycle?.().phase === 'RUNNING') {
          resume = true
          await old.pause()
          check(!boundKeys.some(key => old.status(key).busy), 'ROSTER_BUSY')
        }
        // Retire the original adapter context while the old actor and its
        // authenticated binding still exist. Never delete a MODEL_SCOPE debt.
        const kept = new Set(keys.filter(key => old.owns(key)).map(key => old.sessionOwner(key)))
        for (const key of boundKeys) {
          const { actor } = old.status(key)
          if (!keys.includes(key) || !kept.has(actor) || key === keys[0] && actor !== old.sessionOwner(key)) {
            check(await old.invalidateContext(key), 'ROSTER_BUSY')
          }
        }
      }
      check(active === state && !closing, 'RELOADING')
      commit(() => {
        committed = true
        old?.releaseDeparted(keys)
      })
    } catch (error) {
      if (!committed) {
        if (old) {
          publish(prior, api)
          try { replay(old) } finally { if (resume) await old.continue() }
        }
        throw error
      }
      // A retirement hook failed after the atomic config write. The old
      // consumer has already lost authority and must never be republished.
      failedAfterCommit = true
    }
    // A durable commit retires old waits even if revoking a link failed.
    // Do this before draining, while the original wait can still be identified.
    if (old?.basic) {
      try { resumeWaits = options.onRosterChange?.(keys.filter(key => boundKeys.includes(key))) }
      catch { failedAfterCommit = true }
    }
    state.parked = true
    state.resumeWaits = resumeWaits ?? state.resumeWaits
    state.retryKeys = undefined
    state.runtime = undefined
    boundKeys = []
    publish(guard, api)
    let runtime
    try {
      if (old) { try { await old.close() } finally { await old.drain() } }
      pending.retain(guard)
      if (!keys.length) { state.resumeWaits = undefined; return }
      check(sameScope(bridgeMemoryScope(options.whitelist()), keys), 'BAD_SCOPE')
      // Retry only after the previous writer has drained and the committed
      // roster has been re-read. A failed retirement never reopens in place.
      state.retryKeys = keys
      check(!failedAfterCommit, 'RELOADING')
      validate(prepared, options)
      api.assertHostProject(projectRoot, false)
      runtime = await start(prepared, api)
      check(runtime?.superMemory && ['owns','invoke','capture','close','drain','releaseDeparted'].every(
        method => typeof runtime[method] === 'function') && keys.every(k => runtime.owns(k)), 'NOT_READY')
      validate(prepared, options)
      replay(runtime)
      // Transfer real wake triggers to the new consumer, even if preflight
      // has already finished while the old consumer was being drained.
      state.resumeWaits?.(runtime.basic)
      state.resumeWaits = undefined
      state.retryKeys = undefined
      state.retryCount = 0
      boundKeys = keys
      publish(runtime, api)
      state.runtime = runtime
      state.plan = prepared
      state.parked = false
    } catch {
      // The whitelist is already durable. Do not resume a revoked actor or
      // route its messages to the ordinary consumer. Retain the wait transfer
      // across failed opens until an authorized consumer accepts it.
      if (runtime) {
        if (current() === runtime) publish(guard, api)
        try { await runtime.close() } catch {}
        try { await runtime.drain() } catch {}
      }
      throw Error('SUPERMEMORY_REBOUND_FAILED')
    }
  }
  async function unbindSuperMemory(lease) {
    if (active && active.lease === lease) {
      active.stopping = true
      clearTimeout(active.retryTimer)
    }
    if (updating) await updating.catch(() => {})
    if (closing) return closing
    if (!active || active.lease !== lease) return
    const { runtime, parked } = active
    active = undefined
    boundKeys = []
    if (parked) { publish(null); return }
    closing = (async () => {
      try {
        try { await runtime.close() } finally { await runtime.drain() }
      } catch {
        throw Error('SUPERMEMORY_STOP_FAILED')
      } finally {
        if (current() === runtime) publish(null)
      }
    })()
    try { await closing } finally { closing = undefined }
  }
  return Object.freeze({
    bindSuperMemory,
    unbindSuperMemory,
    applyWhitelist,
    ...(consoleHost ? { console: consoleHost } : {})
  })
}

export const superMemoryReadyPath = '/api/socialV2/session-memory/ready'

// Only the dedicated client needs this probe. The general server keeps its
// existing tool contracts, even when a resident owns some conversations.
export async function loadSuperMemoryRegistrar(loadToolRegistrars, paths, agentApi) {
  try {
    const { tools } = await loadToolRegistrars({
      projectRoot: paths.projectRoot, basicRoot: paths.basicRoot,
      file: paths.modulesFile, selectableRoot: paths.selectableRoot, serverName: 'super-memory',
      superMemoryReady: async () => {
        const status = await agentApi(superMemoryReadyPath, { method: 'GET', timeoutMs: 3000 })
        return status?.ok === true && status.ready === true
      }
    })
    const registrars = tools.filter(t => t.moduleId === 'super-memory')
    if (registrars.length === 1) return (server, call, flags) => registrars[0].register({
      registerTool: server.tool.bind(server), agentApi: call, flags
    })
  } catch {
    // Never fall back to the unscoped server after an assembly or probe failure.
  }
  return null
}
