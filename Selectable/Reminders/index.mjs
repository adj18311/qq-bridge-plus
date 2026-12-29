import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReminderService } from './service.mjs';
import { createReminder, listReminders, cancelReminders } from './store.mjs';
import { registerTools as registerReminderTools, REMINDERS_TOOL_NAMES } from './tools.mjs';

export { REMINDERS_TOOL_NAMES } from './tools.mjs';
export {
  resolveReminderPaths,
  getStorePath,
  parseDueTime,
  computeNextDueAt,
  createReminder,
  listReminders,
  cancelReminders,
} from './store.mjs';
export { createReminderService, sendOneBotReminder } from './service.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROMPTS = Object.freeze([
  Object.freeze({
    heading: '【定时提醒与记事：二代仿真模式】',
    fragmentPath: path.join(MODULE_DIR, 'prompt', 'qq-chat-v2.yml'),
    presets: Object.freeze(['qq-chat-v2']),
  }),
  Object.freeze({
    heading: '【定时提醒与记事：QQ 群聊模式】',
    fragmentPath: path.join(MODULE_DIR, 'prompt', 'qq-chat.yml'),
    presets: Object.freeze(['qq-chat']),
  }),
]);

export const manifest = Object.freeze({
  id: 'reminders',
  displayName: '定时提醒与记事（Reminders）',
  requires: [],
  requiresBase: ['console-auth'],
  optional: [],
  mcpServer: 'web-search-safe',
  mcpTools: REMINDERS_TOOL_NAMES,
  promptHeadings: Object.freeze(PROMPTS.map((item) => item.heading)),
  promptFragments: Object.freeze(PROMPTS.map(({ fragmentPath, presets }) => ({
    path: path.relative(MODULE_DIR, fragmentPath).replaceAll(path.sep, '/'),
    presets: [...presets],
  }))),
});

export async function registerTools(ctx = {}) {
  return registerReminderTools(ctx);
}

export function create(ctx = {}) {
  const services = ctx.services || {};
  const hostPaths = ctx.hostPaths || { projectRoot: path.resolve(MODULE_DIR, '..', '..') };
  const log = typeof ctx.log === 'function' ? ctx.log : (...a) => console.log(...a);
  let started = false;
  let service = null;

  async function handleConsole(req, res, url, handles = {}) {
    const { sendJson, readBody } = handles;
    if (typeof services.isConsoleAdminRequestV2 === 'function' && !services.isConsoleAdminRequestV2(req)) {
      sendJson({ ok: false, code: 'console-only', error: '定时提醒管理接口仅控制台管理员可用' }, 403);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/reminders/list') {
      const key = url.searchParams.get('key') || '';
      const includeFired = url.searchParams.get('includeFired') === '1';
      sendJson(listReminders(hostPaths, { key, includeFired }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/reminders/create') {
      const body = await readBody();
      const r = createReminder(hostPaths, body || {});
      sendJson(r, r.ok ? 200 : 400);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/reminders/cancel') {
      const body = await readBody();
      const r = cancelReminders(hostPaths, body || {});
      sendJson(r, r.ok ? 200 : 400);
      return;
    }
    sendJson({ ok: false, error: 'not found' }, 404);
  }

  return {
    manifest,
    async start() {
      if (started) return;
      started = true;
      if (typeof ctx.staging?.prompts === 'function') {
        for (const p of PROMPTS) ctx.staging.prompts(p);
      }
      if (typeof ctx.staging?.routes === 'function') {
        ctx.staging.routes({
          prefix: '/api/reminders/',
          handle: handleConsole,
        });
      }
      service = createReminderService({ hostPaths, log });
      service.start();
    },
    async stop() {
      if (!started) return;
      started = false;
      if (service) {
        service.stop();
        service = null;
      }
    },
  };
}

export default { manifest, create };
