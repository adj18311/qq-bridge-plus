/** Optional web-search module. It owns the MCP tools and preset guidance only. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export { registerTools, WEB_SEARCH_TOOL_NAMES, readWebFetchConfig, sanitizeQuery } from './tools.mjs';
export {
  webSearch,
  createWebSearch,
  loadSearchConfig,
  readSearchConfig,
  resolveDshHome,
  readDshCredential,
  resolveSearchApiKey,
  deepseekSearch,
  bingSearch,
  mapDeepSeekResponse,
  parseBingRss,
  parseBingHtml,
  clearSearchCache
} from './web-search.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROMPTS = Object.freeze([
  Object.freeze({
    heading: '【网页搜索与抓取：QQ 群聊模式】',
    fragmentPath: path.join(MODULE_DIR, 'prompt', 'qq-chat.yml'),
    presets: Object.freeze(['qq-chat'])
  }),
  Object.freeze({
    heading: '【网页搜索与抓取：二代仿真模式】',
    fragmentPath: path.join(MODULE_DIR, 'prompt', 'qq-chat-v2.yml'),
    presets: Object.freeze(['qq-chat-v2'])
  })
]);

export const manifest = Object.freeze({
  id: 'web-search',
  displayName: '网页搜索与抓取',
  requires: [],
  requiresBase: [],
  optional: [],
  mcpServer: 'web-search-safe',
  mcpTools: Object.freeze(['web_search', 'web_fetch']),
  promptHeadings: Object.freeze(PROMPTS.map((item) => item.heading)),
  promptFragments: Object.freeze(PROMPTS.map(({ fragmentPath, presets }) => ({
    path: path.relative(MODULE_DIR, fragmentPath).replaceAll(path.sep, '/'),
    presets: [...presets]
  })))
});

/**
 * Create has no IO: start contributes only the two module-owned prompt fragments.
 * Tool registration is performed by the dedicated web-search-safe MCP process.
 */
/**
 * @param {object} ctx.staging 宿主暂存区；启动时须提供 prompts 注册函数。
 * @returns {{start: Function, stop: Function}} 异步 start 登记两个预设片段，重复调用不重复登记；
 *   缺少 prompts 时拒绝并抛错。异步 stop 清除本实例启动标记；MCP 工具由独立入口注册。
 */
export function create(ctx = {}) {
  let started = false;
  return {
    async start() {
      if (started) return;
      if (typeof ctx.staging?.prompts !== 'function') {
        throw new Error('web-search: 宿主未提供 staging.prompts');
      }
      for (const prompt of PROMPTS) ctx.staging.prompts(prompt);
      started = true;
    },
    async stop() {
      started = false;
    }
  };
}

export default { manifest, create };
