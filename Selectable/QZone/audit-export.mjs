import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const QZONE_AUDIT_EXPORT_NAMESPACE = 'plugin';
const QZONE_AUDIT_EXPORT_INTERVAL_MS = 10 * 60 * 1000;
const QZONE_AUDIT_EXPORT_STATE = new Map();

/**
 * Build the one automatic QZone audit JSONL exporter for this module instance.
 * Core dependencies are loaded from the active Basic root so root and Basic use
 * the same implementation without the host statically importing Selectable.
 */
export function createQzoneAuditExportPass({ basicRoot, stateDir, log, clock = () => Date.now(), isActive = () => true }) {
  const stateKey = path.resolve(basicRoot) + '\0'
    + (typeof stateDir === 'string' && stateDir !== '' ? path.resolve(stateDir) : '<state-dir-unavailable>');
  let state = QZONE_AUDIT_EXPORT_STATE.get(stateKey);
  if (state === undefined) {
    state = { inFlight: false, lastAt: 0 };
    QZONE_AUDIT_EXPORT_STATE.set(stateKey, state);
  }
  let dependencies = null;

  function loadDependencies() {
    if (dependencies === null) {
      const coreRoot = path.join(basicRoot, 'src', 'core');
      const importCore = (name) => import(pathToFileURL(path.join(coreRoot, name)).href);
      dependencies = Promise.all([
        importCore('qzone-audit-jsonl-offline.mjs'),
        importCore('qzone-store-offline.mjs'),
      ]).catch((error) => {
        dependencies = null;
        throw error;
      });
    }
    return dependencies;
  }

  function runQzoneAuditRetentionPass(jsonl, report) {
    const complete = report !== null && typeof report === 'object' ? report.complete : undefined;
    const lostIds = report !== null && typeof report === 'object' ? report.lostIds : undefined;
    if (complete !== 'complete' || lostIds !== 0) {
      log('QQ 空间审计清理跳过：导出不完整（complete=' + String(complete ?? 'unknown')
        + '，lostIds=' + String(lostIds ?? 'unknown') + '），不删除任何日文件');
      return { skipped: 'export-incomplete' };
    }
    try {
      const { removed, kept } = jsonl.prune();
      if (removed.length > 0) {
        log('QQ 空间审计清理：删除过期日文件 ' + String(removed.length) + ' 个（'
          + removed.join('、') + '），保留 ' + String(kept) + ' 个');
      }
      return { removed, kept };
    } catch (error) {
      log('QQ 空间审计清理失败：' + String(error?.name ?? 'Error') + ' ' + String(error?.message ?? error));
      return { failed: true };
    }
  }

  return async function runQzoneAuditExportPass() {
    if (state.inFlight) return { skipped: 'in-flight' };
    if (typeof stateDir !== 'string' || stateDir === '' || !path.isAbsolute(stateDir)) {
      log('QQ 空间审计导出跳过：基础 stateDir 不可用');
      return { skipped: 'state-dir-unavailable' };
    }
    const startedAt = clock();
    if (startedAt - state.lastAt < QZONE_AUDIT_EXPORT_INTERVAL_MS) return { skipped: 'throttled' };
    const pluginPath = path.join(stateDir, 'qzone-plugin-state.sqlite');
    if (!fs.existsSync(pluginPath)) return { skipped: 'plugin-state-unavailable' };

    state.inFlight = true;
    let store = null;
    try {
      const [auditJsonl, storeModule] = await loadDependencies();
      if (!isActive()) return { skipped: 'module-stopped' };
      state.lastAt = clock();
      const QZONE_AUDIT_EXPORT_ROOT = path.join(stateDir, 'qzone-audit');
      const rootExistedBefore = fs.existsSync(QZONE_AUDIT_EXPORT_ROOT);
      store = storeModule.openOfflineStoreReadOnly(pluginPath);
      const jsonl = auditJsonl.createAuditJsonl({ root: QZONE_AUDIT_EXPORT_ROOT, clock });
      const exporter = auditJsonl.createAuditExporter({
        store,
        jsonl,
        namespace: QZONE_AUDIT_EXPORT_NAMESPACE,
        clock,
      });
      const report = exporter.exportAll();
      const dirCreated = rootExistedBefore !== true && fs.existsSync(QZONE_AUDIT_EXPORT_ROOT);
      if (report.failed === true) {
        log('QQ 空间审计导出失败：failureCode=' + String(report.failureCode ?? 'unknown')
          + ' complete=' + String(report.complete ?? 'unknown')
          + ' exported=' + String(report.exported ?? 0)
          + ' failedDay=' + String(report.failedDay ?? 'unknown')
          + ' failedAuditId=' + String(report.failedAuditId ?? 'unknown')
          + ' error=' + String(report.error ?? 'unknown'));
        log('QQ 空间审计清理跳过：最近一次导出 failed（failureCode='
          + String(report.failureCode ?? 'unknown') + '），不删除任何日文件');
        return { ran: true, report, retention: { skipped: 'export-failed' } };
      }
      if (report.complete !== 'complete') {
        log('QQ 空间审计导出不完整：complete=' + String(report.complete ?? 'unknown')
          + ' lostIds=' + String(report.lostIds ?? 0)
          + ' lostUnidentified=' + String(report.lostUnidentified ?? 0)
          + ' skipCauses=' + JSON.stringify(report.skipCauses ?? {}));
      }
      if (dirCreated) {
        log('QQ 空间审计导出：首次创建 state/qzone-audit 并写入 ' + String(report.exported)
          + ' 行（complete=' + String(report.complete)
          + '，天=' + String(Object.keys(report.perDay ?? {}).length) + '）');
      } else if (report.exported > 0) {
        log('QQ 空间审计导出：新增 ' + String(report.exported) + ' 行（已存在 '
          + String(report.alreadyPresent) + '，complete=' + String(report.complete)
          + '，天=' + String(Object.keys(report.perDay ?? {}).length) + '）');
      }
      const retention = runQzoneAuditRetentionPass(jsonl, report);
      return { ran: true, report, retention };
    } catch (error) {
      log('QQ 空间审计导出异常：' + String(error?.name ?? 'Error') + ' ' + String(error?.message ?? error));
      return { ran: true, threw: true };
    } finally {
      try { store?.close?.(); } catch {}
      state.inFlight = false;
    }
  };
}

export { QZONE_AUDIT_EXPORT_INTERVAL_MS };
