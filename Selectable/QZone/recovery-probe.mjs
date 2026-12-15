import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function createQzoneRecoveryProbePass({ basicRoot, stateDir, getIdentity, isReady, readOwnerSpace, isActiveTime: injectedActiveTime, isActive = () => true, clock = () => Date.now(), log = () => {} }) {
  if (!path.isAbsolute(basicRoot) || !path.isAbsolute(stateDir)) throw new TypeError('invalid QZone roots');
  const pluginPath = path.join(stateDir, 'qzone-plugin-state.sqlite');
  const seed = { enabled: false, tools: {}, limits: {} };
  let dependencies;
  async function load() {
    if (!dependencies) {
      const core = path.join(basicRoot, 'src', 'core');
      dependencies = Promise.all(['qzone-store-offline.mjs', 'qzone-health-probe-runtime.mjs', 'qzone-policy-offline.mjs'].map(name => import(pathToFileURL(path.join(core, name)).href))).catch(error => { dependencies = null; throw error; });
    }
    return dependencies;
  }
  return async function run(signal) {
    if (!isActive() || signal?.aborted) return { status: 'module-not-started' };
    if (!existsSync(pluginPath)) return { status: 'plugin-state-unavailable' };
    let store;
    try {
      const [storage, runtime, policy] = await load();
      const isActiveTime = injectedActiveTime ?? policy.isActiveTime;
      if (!isActive() || signal?.aborted) return { status: 'module-not-started' };
      let snapshot;
      try { store = storage.openOfflineStore(pluginPath, seed); snapshot = store.read(); }
      catch { return { status: 'plugin-state-unreadable' }; }
      finally { try { store?.close(); } catch {} store = null; }
      if (snapshot?.enabled !== true) return { status: 'disabled' };
      if (snapshot.accessPaused !== true) return { status: 'not_paused' };
      if (snapshot.probe !== 'waiting') return { status: 'no_probe_due' };
      if (!Number.isFinite(snapshot.pausedAt)) return { status: 'invalid-paused-at' };
      if (clock() - snapshot.pausedAt < 86400000) return { status: 'too_early' };
      const identity = getIdentity();
      const adminQq = String(identity?.adminQq ?? '').trim();
      if (!/^[1-9]\d*$/.test(adminQq)) return { status: 'admin-missing' };
      if (isReady() !== true || !isActive() || signal?.aborted) return { status: 'not_ready' };
      const from = snapshot.activeStart, to = snapshot.activeEnd;
      if (!Number.isInteger(from) || !Number.isInteger(to) || from === to) return { status: 'invalid-active-window' };
      const expectedBotQq = String(identity?.botQq ?? snapshot.botQq ?? '').trim();
      store = storage.openOfflineStore(pluginPath, seed);
      const outcome = await runtime.runQzoneHealthProbe({ store, botQq: expectedBotQq, adminQq,
        now: clock, serviceReady: () => isActive() && !signal?.aborted && isReady() === true,
        activeTime: () => isActiveTime(clock(), from, to),
        readOwnSpace: request => readOwnerSpace({ targetQq: request.targetQq, expectedBotQq, signal: signal ? AbortSignal.any([signal, request.signal]) : request.signal }) });
      if (outcome?.status === 'recovered') log('QQ 空间健康探测成功：访问已恢复（当天配额不重置）');
      else if (outcome?.status !== 'not_eligible' && outcome?.status !== 'in_flight') log(`QQ 空间健康探测结果：${outcome?.status ?? 'unknown'}`);
      return outcome;
    } catch (error) { log(`QQ 空间健康探测异常：${error?.message ?? error}`); return { status: 'threw' }; }
    finally { try { store?.close(); } catch {} }
  };
}
