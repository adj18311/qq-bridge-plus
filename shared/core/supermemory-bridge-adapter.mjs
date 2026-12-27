// Side-effect free. This file is shared by the root and Basic entry points.
// The launcher owns the plan. The optional module receives neither the live
// bridge object nor a credential, and cannot select a different data directory.
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lstatSync, realpathSync } from 'node:fs'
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
      check(pending.length < 4096, 'TRANSITION_FULL')
      pending.push([key, ...structuredClone(args)])
    },
    retire() {},
    async invoke() { throw Error('SUPERMEMORY_RELOADING') },
    requireDiscardProof: true
  })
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
      runtime = await start(pinned, api)
      check(runtime && ['owns','invoke','capture','close','drain'].every(k => typeof runtime[k] === 'function')
        && runtime.superMemory && pinned.keys.every(k => runtime.owns(k)) && !current(), 'NOT_READY')
      validate(pinned, options)
      const lease = Object.freeze({
        supportsRpc: () => active?.lease === lease && !active.parked && current() === active.runtime
          && (!options.active || options.active(active.plan) === true)
          && active.runtime.requireDiscardProof !== true && typeof active.runtime.lifecycle !== 'function'
      })
      publish(runtime, api)
      check(current() === runtime, 'NOT_PUBLISHED')
      active = { runtime, lease, managed, api, plan: pinned, pending: [] }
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
  function applyWhitelist(proposed, commit) {
    if (updating || closing || opening) throw Error('SUPERMEMORY_RELOADING')
    if (!active?.managed) return commit()
    const keys = bridgeMemoryScope(proposed)
    if (!active.parked && sameScope(boundKeys, keys)) return commit()
    const state = active
    const task = updateScope(state, keys, proposed, commit)
    updating = task
    return task.finally(() => { if (updating === task) updating = undefined })
  }

  async function updateScope(state, keys, proposed, commit) {
    const { runtime: old, api, pending } = state
    const guard = transitionGuard(keys, state.plan.botQQ, pending)
    const replay = target => {
      while (pending.length) {
        const [key, ...args] = pending[0]
        if (target?.owns(key) && options.allowed(key)) target.capture(key, ...args)
        pending.shift()
      }
    }
    // Pause new admissions while an existing reply finishes. A failed
    // configuration write or a busy timeout leaves the old consumer intact.
    const prior = current()
    let prepared, resume = false, committed = false, failedAfterCommit = false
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
    state.parked = true
    state.runtime = undefined
    boundKeys = []
    publish(guard, api)
    for (let i = pending.length - 1; i >= 0; --i) {
      if (!guard.owns(pending[i][0])) pending.splice(i, 1)
    }
    let runtime
    try {
      if (old) { try { await old.close() } finally { await old.drain() } }
      check(!failedAfterCommit, 'RELOADING')
      if (!keys.length) return
      check(sameScope(bridgeMemoryScope(options.whitelist()), keys), 'BAD_SCOPE')
      validate(prepared, options)
      api.assertHostProject(projectRoot, false)
      runtime = await start(prepared, api)
      check(runtime?.superMemory && ['owns','invoke','capture','close','drain','releaseDeparted'].every(
        method => typeof runtime[method] === 'function') && keys.every(k => runtime.owns(k)), 'NOT_READY')
      validate(prepared, options)
      replay(runtime)
      boundKeys = keys
      publish(runtime, api)
      state.runtime = runtime
      state.plan = prepared
      state.parked = false
    } catch {
      // The whitelist is already durable. Do not resume a revoked actor or
      // route its messages to the ordinary consumer. A repeat save retries.
      if (runtime) {
        if (current() === runtime) publish(guard, api)
        try { await runtime.close() } catch {}
        try { await runtime.drain() } catch {}
      }
      throw Error('SUPERMEMORY_REBOUND_FAILED')
    }
  }
  async function unbindSuperMemory(lease) {
    if (updating) await updating.catch(() => {})
    if (closing) return closing
    if (!active || active.lease !== lease) return
    const { runtime, parked, pending } = active
    active = undefined
    pending.length = 0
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
