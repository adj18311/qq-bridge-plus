import { existsSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const PASS_STATE_BY_DIRECTORY = new Map();

/** Build the QZone module's owner-notice consumer around its state directory and one host sender. */
export function createQzoneOwnerNoticePass({ basicRoot, stateDir, sendOwnerPrivateWithReceipt, log = () => {}, isActive = () => true }) {
  if (typeof basicRoot !== 'string' || !path.isAbsolute(basicRoot)) throw new TypeError('invalid QZone Basic root');
  if (typeof stateDir !== 'string' || !path.isAbsolute(stateDir)) throw new TypeError('invalid QZone state directory');
  if (typeof sendOwnerPrivateWithReceipt !== 'function') throw new TypeError('invalid owner receipt sender');
  if (typeof log !== 'function' || typeof isActive !== 'function') throw new TypeError('invalid QZone notice pass hooks');

  const pluginPath = path.join(stateDir, 'qzone-plugin-state.sqlite');
  const seed = { enabled: false, tools: {}, limits: {} };
  const stateKey = path.resolve(stateDir);
  let passState = PASS_STATE_BY_DIRECTORY.get(stateKey);
  if (passState === undefined) {
    passState = { cursor: 0, inFlight: null };
    PASS_STATE_BY_DIRECTORY.set(stateKey, passState);
  }
  let dependencies = null;

  function loadDependencies() {
    if (dependencies === null) {
      const coreRoot = path.join(basicRoot, 'src', 'core');
      const importCore = (name) => import(pathToFileURL(path.join(coreRoot, name)).href);
      dependencies = Promise.all([
        importCore('qzone-notice-runtime.mjs'),
        importCore('qzone-owner-notice-adapter.mjs'),
        importCore('qzone-store-offline.mjs'),
      ]).catch((error) => {
        dependencies = null;
        throw error;
      });
    }
    return dependencies;
  }

  async function runPass() {
    if (isActive() !== true) return { skipped: 'module-not-started' };
    if (!existsSync(pluginPath)) return { ok: false, reason: 'plugin-state-unavailable' };
    let noticeRuntime;
    let noticeAdapter;
    let storeModule;
    try {
      [noticeRuntime, noticeAdapter, storeModule] = await loadDependencies();
    } catch (error) {
      try { log(`QQ 空间熔断通知依赖加载失败：${error?.message ?? error}`); } catch {}
      return { ok: false, reason: 'notice-dependencies-unavailable' };
    }
    if (isActive() !== true) return { skipped: 'module-not-started' };
    let notices;
    let probe = null;
    try {
      probe = storeModule.openOfflineStore(pluginPath, seed);
      const state = probe.read();
      notices = Array.isArray(state?.notices) ? state.notices : null;
    } catch {
      return { ok: false, reason: 'plugin-state-unreadable' };
    } finally {
      try { probe?.close?.(); } catch {}
    }
    if (notices === null) return { ok: false, reason: 'invalid-notices' };
    if (notices.length === 0) return { ok: true, attempted: 0, sent: 0 };
    // Index IS identity (the outbox mandates append-only notices), so a monotonic cursor is safe.
    if (passState.cursor > notices.length) passState.cursor = 0;
    const sendOwner = noticeAdapter.createQzoneOwnerNoticeSender((message) => sendOwnerPrivateWithReceipt(message));
    let attempted = 0;
    let sent = 0;
    for (let index = passState.cursor; index < notices.length; index += 1) {
      if (isActive() !== true) return { skipped: 'module-not-started' };
      const delivery = notices[index]?.delivery;
      if (delivery === 'sent' || delivery === 'unknown') { passState.cursor = index + 1; continue; }
      let dispatchStore = null;
      let result;
      try {
        dispatchStore = storeModule.openOfflineStore(pluginPath, seed);
        result = await noticeRuntime.dispatchNotice(dispatchStore, index, { token: randomUUID(), sender: sendOwner });
      } catch (error) {
        try { log(`QQ 空间熔断通知投递异常（index=${index}）：${error?.message ?? error}`); } catch {}
        return { ok: false, reason: 'dispatch-threw', attempted, sent };
      } finally {
        try { dispatchStore?.close?.(); } catch {}
      }
      attempted += 1;
      if (result?.status === 'sent') { sent += 1; passState.cursor = index + 1; continue; }
      if (result?.status === 'unsupported' || result?.status === 'not_claimed') {
        // These outcomes are terminal or already claimed; do not revisit them every tick.
        passState.cursor = index + 1;
        continue;
      }
      try { log(`QQ 空间熔断通知未确认（index=${index}，status=${result?.status ?? 'unknown'}）；下个周期重试`); } catch {}
      return { ok: true, attempted, sent, pending: index };
    }
    if (attempted > 0) {
      try { log(`QQ 空间熔断通知：本轮尝试 ${attempted} 条，送达 ${sent} 条`); } catch {}
    }
    return { ok: true, attempted, sent };
  }

  return function runQzoneOwnerNoticePass() {
    if (isActive() !== true) return Promise.resolve({ skipped: 'module-not-started' });
    // One in-flight dispatcher per state file prevents a second round from treating an
    // in-progress claim as terminal and advancing the shared append-only cursor past it.
    if (passState.inFlight !== null) return passState.inFlight;
    const current = runPass();
    passState.inFlight = current;
    return current.finally(() => {
      if (passState.inFlight === current) passState.inFlight = null;
    });
  };
}
