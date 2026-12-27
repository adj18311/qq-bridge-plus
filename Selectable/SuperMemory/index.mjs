// Optional SuperMemory module entry extracted from qq-bridge-plus.
// This entry is intentionally host-bound. It has no startup side effects.
import { assertHostProject, createConfiguredPlan } from './configured.mjs';
import { assertSid as assertMemorySid } from './src/core/session-memory/config.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as project from './src/core/session-memory/project.mjs';
import * as integration from './src/core/session-memory/integration/host.mjs';
import * as resident from './src/core/session-memory/resident/launch.mjs';
import * as host from './src/core/session-memory/host.mjs';
import { normalizeConsoleSettings } from './src/core/session-memory/console-settings.mjs';
import { createConsoleRoutes, CONSOLE_PATHS as MEMORY_CONSOLE_PATHS } from './src/core/session-memory/console-routes.mjs';

import { registerRuntimeTools, serveSuperMemoryTool, superMemoryPath } from './src/core/session-memory/runtime-rpc.mjs';

export const manifest = Object.freeze({
  id: 'super-memory',
  displayName: 'SuperMemory',
  version: '1.0.0',
  optional: true,
  entry: 'index.mjs',
  requires: [],
  requiresBase: ['session-auth', 'super-memory-host'],
  mcpServer: 'super-memory',
  activation: 'explicit-host-binding',
  autoStart: false,
  dataRoot: 'SuperMemory'
});

const CONSOLE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'console');
export const CONSOLE_PATHS = MEMORY_CONSOLE_PATHS;
export const CONSOLE_COLUMN = Object.freeze({
  id: 'supermemory',
  title: 'SuperMemory',
  note: '记忆与接管',
  icon: '◎',
  subtitle: 'SuperMemory 控制台',
  description: '管理记忆生成、交叉读取和会话接管，查看近期操作记录。',
  sectionId: 'section-supermemory'
});

export const api = Object.freeze({
  normalizeConsoleSettings,
  ...project,
  ...integration,
  ...resident,
  serveSuperMemoryTool, superMemoryPath, assertMemorySid, assertHostProject, createConfiguredPlan,
  currentOffline: host.currentOffline,
  createOfflineHost: host.createOfflineHost,
  openSessionHost: host.openSessionHost,
  usingOffline: host.usingOffline,
  superMemoryTools: host.superMemoryTools,
  registerSuperMemoryTools: host.registerSuperMemoryTools
});

// The scoped server gets the same schemas, session checks and long-wait RPC
// as the built-in client. Never add duplicates to a general SnowLuma server.
export function registerTools(options) {
  return publish(options, false);
}

export function registerBasicTools(options) {
  return publish(options, true);
}

function publish({ registerTool, agentApi, flags }, cooperative) {
  if (typeof registerTool !== 'function' || typeof agentApi !== 'function')
    throw Error('SUPERMEMORY_TOOL_BIND_REQUIRED');
  const names = [];
  registerRuntimeTools({
    registerTool(name, { description, inputSchema }, invoke) {
      registerTool(name, description, inputSchema.shape, invoke);
      names.push(name);
    }
  }, agentApi, flags?.sendMessage === false ? { ...flags, reply: false, delegate: false } : flags, cooperative);
  return names;
}

export function create(context = {}) {
  const host = context.services?.superMemoryHost;
  let lease, opening, stopping, consoleRoutes;
  return Object.freeze({
    manifest, api,
    supportsRpc: () => !stopping && lease?.supportsRpc() === true,
    async start() {
      if (stopping) throw Error('SUPERMEMORY_STOPPING');
      if (lease) return;
      if (!host || typeof host.bindSuperMemory !== 'function' || typeof host.unbindSuperMemory !== 'function')
        throw Error('SUPERMEMORY_HOST_BIND_REQUIRED');
      if (!opening) opening = (async () => {
        const bound = await host.bindSuperMemory(api, { projectRoot: context.projectRoot });
        if (typeof bound?.supportsRpc !== 'function') {
          await host.unbindSuperMemory(bound);
          throw Error('SUPERMEMORY_BIND_FAILED');
        }
        lease = bound;
        const consoleHost = host.console;
        if (consoleHost && context.staging && typeof context.staging.routes === 'function') {
          consoleRoutes = createConsoleRoutes({ host: consoleHost });
          context.staging.routes({
            kind: 'console', paths: [...CONSOLE_PATHS],
            handle: (req, res, url, handles) => consoleRoutes.handle(req, res, url, handles)
          });
          if (typeof context.staging.console === 'function') {
            context.staging.console({
              column: CONSOLE_COLUMN,
              sectionId: CONSOLE_COLUMN.sectionId,
              assets: [
                { path: 'section.html', file: path.join(CONSOLE_DIR, 'section.html'), type: 'text/html; charset=utf-8' },
                { path: 'panel.js', file: path.join(CONSOLE_DIR, 'panel.js'), type: 'text/javascript; charset=utf-8' }
              ],
              endpoints: [...CONSOLE_PATHS]
            });
          }
        }
      })();
      try { await opening; } finally { opening = undefined; }
    },
    async stop() {
      if (stopping) return stopping;
      stopping = (async () => {
        if (opening) await opening.catch(() => {});
        const released = lease;
        lease = undefined;
        consoleRoutes = undefined;
        if (released) await host.unbindSuperMemory(released);
      })();
      try { await stopping; } finally { stopping = undefined; }
    }
  });
}

export default { manifest, create, api, registerTools };
