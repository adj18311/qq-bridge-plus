// 联网搜索（MCP `web_search` 的实现）。
//
// 默认 auto 先用 DeepSeek。显式 free-search 只用已安装插件的免密钥网页引擎。
//
// DSH 的 `web_search` 工具背后是 `@deepseek-ai/dsh-web-search-deepseek`：
// 向 DeepSeek 的 Anthropic 兼容 Messages 端点发一次带 `web_search_20250305`
// 服务端工具的请求，从 `web_search_tool_result` 里取结构化结果。本模块照同一
// 端点/模型/工具参数实现一份最小客户端，于是 QQ 里的 AI 和 DSH 里的 AI 拿到的是
// **同一路搜索结果**；搜索词只发给 DeepSeek（也就是本来就在处理这段对话的同一家），
// 不再把群聊里提炼出来的词发给 Bing。
//
// 凭据解析顺序与 DSH 一致：
//   1. config.json 的 `webSearch.apiKey`（不推荐，明文）
//   2. 环境变量 `DEEPSEEK_API_KEY`（可用 `webSearch.apiKeyEnv` 改）
//   3. DSH 的 `$DSH_HOME/.credentials.yaml` → `refs.<ref>`（DSH 的 Models 页写入的 key）
// 都没有时：auto 回退 Bing（`cn.bing.com` 的 RSS，失败再退回 HTML）；没有可用来源时如实返回。
//
// 安全边界：
// - API key 只发往**校验过**的 HTTPS 端点：必须是 https、必须解析到公网地址
//   （防止把 key 发到 localhost/内网），且禁止跟随重定向（`redirect: error`）。
// - key 永远不写日志、不进错误信息、不进返回结果。
// - 响应体有大小上限；请求有总超时；查询词在 MCP 层已清洗。
// - Bing 走 safe-fetch（SSRF 防护 + 多地址故障切换）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { URL, pathToFileURL } from 'node:url';
import YAML from 'js-yaml';


const DEFAULT_BASE_URL = 'https://api.deepseek.com/anthropic/v1';
const DEFAULT_MODEL = 'deepseek-v4-flash';
const DEFAULT_API_VERSION = '2023-06-01';
const DEFAULT_API_KEY_ENV = 'DEEPSEEK_API_KEY';
const DEFAULT_TIMEOUT_MS = 35000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 64;
// Anthropic 兼容响应里文本块/结果块都可能有；这里只要结构化结果。
const SEARCH_TOOL_TYPE = 'web_search_20250305';

const defaultConfig = Object.freeze({
  provider: 'auto',
  apiKey: '',
  apiKeyEnv: DEFAULT_API_KEY_ENV,
  baseURL: '',
  model: DEFAULT_MODEL,
  maxUses: 5,
  maxTokens: 4096,
  maxResults: 8,
  timeoutMs: DEFAULT_TIMEOUT_MS
});

function num(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** 读取 config.json 里的 webSearch 段（不存在就用默认值）。 */
export function loadSearchConfig(root = process.cwd(), configFile) {
  let file = {};
  try {
    const filename = typeof configFile === 'string' && configFile !== ''
      ? configFile
      : path.join(root, 'config.json');
    const text = fs.readFileSync(filename, 'utf8');
    file = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {}
  const raw = file?.webSearch && typeof file.webSearch === 'object' && !Array.isArray(file.webSearch) ? file.webSearch : {};
  const provider = ['deepseek', 'bing', 'free-search'].includes(raw.provider) ? raw.provider : 'auto';
  return {
    ...defaultConfig,
    provider,
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
    apiKeyEnv: typeof raw.apiKeyEnv === 'string' && raw.apiKeyEnv.trim() ? raw.apiKeyEnv.trim() : DEFAULT_API_KEY_ENV,
    baseURL: typeof raw.baseURL === 'string' ? raw.baseURL.trim().replace(/\/+$/, '') : '',
    model: typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : DEFAULT_MODEL,
    maxUses: num(raw.maxUses, defaultConfig.maxUses, 1, 5),
    maxTokens: num(raw.maxTokens, defaultConfig.maxTokens, 256, 8192),
    maxResults: num(raw.maxResults, defaultConfig.maxResults, 1, 20),
    timeoutMs: num(raw.timeoutMs, defaultConfig.timeoutMs, 5000, 120000)
  };
}

/** Compatibility alias with an options-shaped API for module callers and tests. */
export function readSearchConfig({ root = process.cwd(), configFile } = {}) {
  return loadSearchConfig(root, configFile);
}

/** DSH home：与 dsh-client 的判定保持一致（`DSH_HOME` 优先）。 */
export function resolveDshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

/**
 * 从 DSH 的凭据文件里取 key。
 * 结构：`refs: { <名称>: <明文值> }`（实测；不是记录 id）。只看指定 ref，绝不遍历其它凭据。
 */
export function readDshCredential(ref) {
  const name = String(ref ?? '').trim();
  if (!name) return '';
  try {
    const doc = YAML.load(fs.readFileSync(path.join(resolveDshHome(), '.credentials.yaml'), 'utf8'));
    const value = doc?.refs?.[name];
    return typeof value === 'string' ? value.trim() : '';
  } catch {
    return '';
  }
}

/** 解析搜索用的 DeepSeek key；返回 { key, source } —— key 只在这里出现，不落日志。 */
export function resolveSearchApiKey(config) {
  const literal = String(config?.apiKey ?? '').trim();
  if (literal) return { key: literal, source: 'config' };
  const envName = String(config?.apiKeyEnv || DEFAULT_API_KEY_ENV);
  const fromEnv = String(process.env[envName] ?? '').trim();
  if (fromEnv) return { key: fromEnv, source: 'env' };
  const fromDsh = readDshCredential(envName);
  if (fromDsh) return { key: fromDsh, source: 'dsh-credentials' };
  return { key: '', source: 'none' };
}

function normalizeSearchUrl(raw) {
  const s = String(raw ?? '').trim();
  if (!/^https?:\/\//i.test(s)) return '';
  // DeepSeek 的结果 URL 会带 `#1` 这类"第几条"的锚点（不是页面真实片段），去掉更干净；
  // 但真实的 `#section` 也可能有意义，所以只去纯数字锚点。
  const cleaned = s.replace(/#\d+$/, '');
  try {
    const url = new URL(cleaned);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    if (url.username || url.password) return '';
    return url.toString();
  } catch {
    return '';
  }
}

/**
 * DeepSeek 的 key 可能出现在**任何**会进模型上下文的字符串里（标题、摘要、URL、page_age）。
 * 正常情况下不该出现，但「不该出现」不是保证 —— 上游一旦把它回显进结果，
 * 这段文本就会进模型上下文，再经模型之口发到 QQ 群。所以结果映射阶段统一替换。
 *
 * 只替换**会进入结果的数据字段**，不改 type 这类协议字段：
 * HTTP 状态判定与结构识别都依赖它们，改了会把「有结果」误判成「没结果」。
 * （能力来自上游较新版，但实现是本仓自己写的 —— 那版不是 MIT，不能抄。）
 */
function redactApiKey(value, apiKey) {
  const text = String(value ?? '');
  if (!apiKey) return text;
  return text.split(apiKey).join('[REDACTED]');
}

/** 把 Anthropic Messages 响应映射成统一结果（参照 dsh-web-search-deepseek 的实现）。 */
export function mapDeepSeekResponse(response, maxResults = 8, apiKey = '') {
  const blocks = Array.isArray(response?.content) ? response.content : [];
  const resultBlocks = blocks.filter((block) => block?.type === 'web_search_tool_result');
  if (!resultBlocks.length) {
    throw Object.assign(new Error('DeepSeek 没有返回 web_search_tool_result（可能未触发联网搜索）'), { code: 'NO_RESULT_BLOCK' });
  }
  const snippets = new Map();
  for (const block of blocks) {
    if (block?.type !== 'text') continue;
    for (const cite of block.citations ?? []) {
      const url = normalizeSearchUrl(cite?.url);
      if (!url || snippets.has(url)) continue;
      const text = redactApiKey(cite?.cited_text, apiKey).trim();
      if (text) snippets.set(url, text);
    }
  }
  const seen = new Set();
  const results = [];
  let unusableBlock = false;
  for (const block of resultBlocks) {
    // Anthropic 兼容结果可能是结构化的工具失败对象，而不是真正的空列表。
    // 绝不输出上游错误对象，它可能包含请求信息或凭据。
    if (!Array.isArray(block.content)) {
      unusableBlock = true;
      continue;
    }
    for (const item of block.content) {
      const url = item?.type === 'web_search_result' ? normalizeSearchUrl(item.url) : '';
      if (!url) {
        unusableBlock = true;
        continue;
      }
      if (seen.has(url)) continue;
      seen.add(url);
      const title = redactApiKey(item.title, apiKey).trim().slice(0, 200);
      const snippet = String(snippets.get(url) ?? '').trim().slice(0, 500);
      results.push({
        title,
        url: redactApiKey(url, apiKey),
        ...(snippet ? { snippet } : {}),
        ...(item.page_age ? { publishedAt: redactApiKey(item.page_age, apiKey).slice(0, 40) } : {})
      });
      if (results.length >= maxResults) return results;
    }
  }
  if (!results.length && unusableBlock) {
    throw Object.assign(new Error('DeepSeek 搜索工具返回错误或不可用的结果格式（未回显响应内容）'), { code: 'BAD_RESULT' });
  }
  return results;
}

/** 校验搜索端点：https + 公网地址。返回 { url, addresses }。 */
async function validateSearchEndpoint(baseURL, resolveSafeAddresses) {
  let url;
  try {
    url = new URL(String(baseURL ?? '').trim());
  } catch {
    throw new Error('webSearch.baseURL 无效');
  }
  if (url.protocol !== 'https:') throw new Error('webSearch.baseURL 必须是 https（API key 只能发给加密端点）');
  if (url.username || url.password) throw new Error('webSearch.baseURL 不能包含凭据');
  if (typeof resolveSafeAddresses !== 'function') throw new TypeError('缺少安全 DNS 地址解析器');
  const addresses = await resolveSafeAddresses(url.hostname);
  return { url, addresses };
}

/** Resolve the shared Basic safe-fetch implementation lazily; never statically bind a tree layout. */
async function loadSafeFetchModule(options = {}) {
  if (typeof options.basicRoot !== 'string' || options.basicRoot.trim() === '' || !path.isAbsolute(options.basicRoot)) {
    throw new TypeError('缺少有效 basicRoot，无法定位基础 safe-fetch');
  }
  const filename = path.join(options.basicRoot, 'src', 'safe-fetch.js');
  return import(pathToFileURL(filename).href);
}

/**
 * 向搜索端点 POST JSON（单个已校验地址）。
 * 不复用 safeFetch（它只做 GET）：这里需要 POST、禁止重定向，并把 key 只交给校验过的地址。
 * 网络层失败（连接/超时/中断）由 postJson() 换地址重试；HTTP 状态是结果，不在这里重试。
 */
function postJsonOnce(url, address, { headers, body, timeoutMs, maxBytes = MAX_RESPONSE_BYTES }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let req;
    let response;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => {
      const error = new Error(`联网搜索请求超时（${Math.round(timeoutMs / 1000)}s）`);
      finish(error);
      req?.destroy(error);
      response?.destroy();
    }, timeoutMs);
    try {
      req = https.request({
        hostname: address,
        port: url.port || 443,
        path: url.pathname + url.search,
        method: 'POST',
        headers: {
          ...headers,
          host: url.host,
          'content-length': Buffer.byteLength(body)
        },
        // 证书校验用真实域名（SNI/Host 与站点一致），连接目标才是固定 IP。
        servername: url.hostname,
        rejectUnauthorized: true,
        timeout: timeoutMs
      }, (res) => {
        response = res;
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400) {
          finish(new Error(`联网搜索端点返回重定向（HTTP ${status}），已拒绝跟随`));
          res.destroy();
          return;
        }
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          if (settled) return;
          size += chunk.length;
          if (size > maxBytes) {
            finish(new Error('联网搜索响应体过大，已中止'));
            res.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', (error) => finish(error));
        res.on('aborted', () => finish(new Error('联网搜索响应中断')));
        res.on('close', () => { if (!res.complete) finish(new Error('联网搜索响应中断')); });
        res.on('end', () => {
          if (settled) return;
          const text = Buffer.concat(chunks).toString('utf8');
          finish(null, { status, text });
        });
      });
      req.on('timeout', () => {
        const error = new Error(`联网搜索请求超时（${Math.round(timeoutMs / 1000)}s）`);
        finish(error);
        req.destroy(error);
        response?.destroy();
      });
      req.on('error', (error) => finish(error));
      req.end(body);
    } catch (error) {
      finish(error);
      req?.destroy();
    }
  });
}

/** 依次尝试前两个已校验地址（同一失败形态：DNS 先给 IPv6、本机没有 IPv6 出口）。 */
async function postJson(url, addresses, options) {
  const list = (Array.isArray(addresses) ? addresses : [addresses]).filter(Boolean);
  if (!list.length) throw new Error('没有任何可用地址');
  const deadline = Date.now() + options.timeoutMs;
  const attempts = Math.min(list.length, 2);
  let lastError = null;
  for (let i = 0; i < attempts; i += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 500) break;
    const budget = attempts === 1 ? options.timeoutMs : Math.min(remaining, Math.ceil(options.timeoutMs / 2));
    try {
      return await postJsonOnce(url, list[i], { ...options, timeoutMs: budget });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('联网搜索请求失败');
}

/** DeepSeek 原生联网搜索。失败时抛出带稳定 code 的错误，由调用方决定是否回退。 */
export async function deepseekSearch(query, config = defaultConfig, deps = {}) {
  const safeFetchModule = typeof deps.resolveSafeAddresses === 'function'
    ? deps
    : await loadSafeFetchModule(deps);
  const { key } = resolveSearchApiKey(config);
  if (!key) {
    throw Object.assign(new Error('没有可用的 DeepSeek API key'), { code: 'NO_KEY' });
  }
  const baseURL = config.baseURL || process.env.DEEPSEEK_SEARCH_BASE_URL || DEFAULT_BASE_URL;
  const { url, addresses } = await validateSearchEndpoint(baseURL, safeFetchModule.resolveSafeAddresses);
  const endpoint = new URL(`${url.toString().replace(/\/+$/, '')}/messages`);
  const body = JSON.stringify({
    model: config.model || DEFAULT_MODEL,
    max_tokens: config.maxTokens || defaultConfig.maxTokens,
    messages: [{
      role: 'user',
      content: [{ type: 'text', text: `Perform a web search for the query: ${query}` }]
    }],
    tools: [{
      type: SEARCH_TOOL_TYPE,
      name: 'web_search',
      max_uses: config.maxUses || defaultConfig.maxUses
    }]
  });
  const response = await postJson(endpoint, addresses, {
    headers: {
      'x-api-key': key,
      authorization: `Bearer ${key}`,
      'anthropic-version': DEFAULT_API_VERSION,
      'content-type': 'application/json',
      accept: 'application/json',
      'user-agent': 'qq-bridge-web-search/0.2.0'
    },
    body,
    timeoutMs: config.timeoutMs || DEFAULT_TIMEOUT_MS
  });
  if (response.status < 200 || response.status >= 300) {
    // **只回显 HTTP 状态，绝不传播响应体**（本仓自己的决定，不抄上游实现）：
    // 上游/代理的鉴权错误经常把请求回显进错误体 —— 包括 `x-api-key` 与
    // `authorization: Bearer …`。这段错误文案会进模型上下文，也可能进 web_search 的
    // 兜底 note，最后被模型说给群友听。用「状态码 + 一句可操作提示」足够定位问题，
    // 而响应体一个字都不值得冒这个险。
    const authFailure = response.status === 401 || response.status === 403;
    const hint = authFailure ? '；请在本机检查搜索接口的凭据和权限，不要在聊天中提供密钥' : '';
    throw Object.assign(
      new Error(`DeepSeek 搜索接口 HTTP ${response.status}（响应体因可能包含凭据而未回显）${hint}`),
      { code: authFailure ? 'AUTH_ERROR' : 'HTTP_ERROR', status: response.status }
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(response.text);
  } catch {
    throw Object.assign(new Error('DeepSeek 搜索接口返回了无法解析的响应'), { code: 'BAD_BODY' });
  }
  // 把 key 交给映射层做输出脱敏（这一步只影响返回结果，不改变任何判定）。
  return mapDeepSeekResponse(parsed, config.maxResults || defaultConfig.maxResults, key);
}

function decodeEntities(text) {
  return String(text ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pickTag(block, tag) {
  const match = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
  return match ? decodeEntities(match[1]) : '';
}

/** Bing 的 RSS 结果（比 HTML 页面稳定：没有 JS、结构固定）。 */
export function parseBingRss(xml, maxResults = 8) {
  const results = [];
  const seen = new Set();
  for (const match of String(xml ?? '').matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const block = match[1];
    const url = normalizeSearchUrl(pickTag(block, 'link'));
    if (!url || seen.has(url)) continue;
    const title = pickTag(block, 'title').slice(0, 200);
    const snippet = pickTag(block, 'description').slice(0, 500);
    seen.add(url);
    results.push({ title: title || url, url, ...(snippet ? { snippet } : {}) });
    if (results.length >= maxResults) break;
  }
  return results;
}

/** Bing 的 HTML 结果页（RSS 不可用时的兜底，保持旧实现的解析口径）。 */
export function parseBingHtml(html, maxResults = 8) {
  const results = [];
  const seen = new Set();
  const blocks = String(html ?? '').split('<li class="b_algo"').slice(1);
  for (const block of blocks) {
    const hrefMatch = block.match(/<a[^>]+href="(https?:\/\/[^"]+)"/i);
    if (!hrefMatch) continue;
    const url = normalizeSearchUrl(decodeEntities(hrefMatch[1]));
    if (!url || seen.has(url)) continue;
    const titleMatch = block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
    const title = titleMatch ? decodeEntities(titleMatch[1]).slice(0, 200) : '';
    const snippetMatch = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    const snippet = snippetMatch ? decodeEntities(snippetMatch[1]).slice(0, 500) : '';
    seen.add(url);
    results.push({ title: title || url, url, ...(snippet ? { snippet } : {}) });
    if (results.length >= maxResults) break;
  }
  return results;
}

/**
 * Bing 搜索（RSS 优先，HTML 兜底）。
 *
 * 注意：本模块**只**在 DeepSeek 不可用时才走到这里。Bing 的搜索词由 MCP 层的
 * sanitizeQuery 清洗过（去 CQ 码/控制符/超长截断），且它本身不带任何凭据。
 */
export async function bingSearch(query, config = defaultConfig, deps = {}) {
  const safeFetchModule = typeof deps.safeFetch === 'function' ? deps : await loadSafeFetchModule(deps);
  const maxResults = config.maxResults || defaultConfig.maxResults;
  const rss = new URL('https://cn.bing.com/search');
  rss.searchParams.set('q', query);
  rss.searchParams.set('format', 'rss');
  rss.searchParams.set('count', String(Math.min(20, maxResults)));
  rss.searchParams.set('setlang', 'zh-hans');
  rss.searchParams.set('cc', 'CN');
  try {
    const res = await safeFetchModule.safeFetch(rss.toString(), 512000);
    if (res.statusCode >= 200 && res.statusCode < 300) {
      const results = parseBingRss(res.body, maxResults);
      if (results.length) return results;
    }
  } catch {}
  const html = new URL('https://cn.bing.com/search');
  html.searchParams.set('q', query);
  html.searchParams.set('count', String(Math.min(20, maxResults)));
  html.searchParams.set('setlang', 'zh-hans');
  html.searchParams.set('cc', 'CN');
  const res = await safeFetchModule.safeFetch(html.toString(), 512000);
  if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(`Bing 搜索 HTTP ${res.statusCode}`);
  const results = parseBingHtml(res.body, maxResults);
  if (results.length) return results;
  // HTTP 200 本身不说明搜到了什么。只把有结果区和明确无结果提示的页面认作真实零命中。
  // 不改现有网页结果提取规则，不尝试把拦截或无法识别的页面解析为搜索结果。
  const markup = String(res.body ?? '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(head|script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  if (/<(?:ol|ul)\b[^>]*\s+id\s*=\s*(['"])b_results\1/i.test(markup)
    && /没有与此相关的结果|没有找到相关结果|\b(?:there are no results for|no results found)\b/i.test(decodeEntities(markup))) {
    return results;
  }
  throw new Error('Bing 搜索没有返回可识别的结果或明确的无结果提示');
}

const cache = new Map(); // `${provider}|${query}` -> { at, value }

export function clearSearchCache() {
  cache.clear();
}

/**
 * 统一入口：按配置选择 provider；`auto` 先试 DeepSeek（与 DSH 同源），失败回退 Bing。
 * @returns {{query:string, provider:'deepseek'|'bing'|'free-search', engine?:string, results:object[], fallbackFrom?:string, status?:'unavailable', note?:string}}
 */
export async function webSearch(query, options = {}) {
  const q = String(query ?? '').trim();
  if (!q) throw new Error('查询词为空');
  const config = {
    ...loadSearchConfig(options.root ?? process.cwd(), options.configFile),
    ...(options.config ?? {})
  };
  // 测试接缝：`options.deps` 允许注入两个后端的替身（默认就是真实现）。
  // 为什么需要它：三条要求（回退 / 无 key 不发请求 / 强制 bing）都只能在**编排层**断言，
  // 而真实现的两个后端都会发网络请求。没有这个口子就只能靠真机验证 ——
  // 那既不可重复，也会让 CI 联网。生产路径不受影响：不传 deps 时行为与以前逐字节一致。
  const injected = options.deps && typeof options.deps === 'object' ? options.deps : {};
  let safeFetchModulePromise;
  const getSafeFetchModule = () => {
    if (typeof injected.safeFetch === 'function' && typeof injected.resolveSafeAddresses === 'function') {
      return Promise.resolve(injected);
    }
    safeFetchModulePromise ??= loadSafeFetchModule(options);
    return safeFetchModulePromise;
  };
  const deps = {
    deepseekSearch: injected.deepseekSearch ?? ((q, c) => getSafeFetchModule().then((m) => deepseekSearch(q, c, m))),
    bingSearch: injected.bingSearch ?? ((q, c) => getSafeFetchModule().then((m) => bingSearch(q, c, m)))
  };
  const wanted = options.provider ?? config.provider;
  const configIdentity = options.configFile ?? options.root ?? '';
  // Resolve the current policy before checking the cache so disabling the
  // plugin or changing an engine/domain rule takes effect on the next request.
  const free = wanted === 'free-search' ? await import('./free-search.mjs') : null;
  const plan = free?.freeSearchPlan(resolveDshHome(), q);
  const ttl = plan?.cacheMs ?? CACHE_TTL_MS;
  const cacheKey = JSON.stringify([configIdentity, wanted, q, config.maxResults, plan]);
  const cached = cache.get(cacheKey);
  if (ttl && cached && Date.now() - cached.at < ttl) return cached.value;

  const attemptDeepSeek = async () => {
    const results = await deps.deepseekSearch(q, config);
    return { query: q, provider: 'deepseek', results };
  };
  const attemptBing = async () => {
    const results = await deps.bingSearch(q, config);
    return { query: q, provider: 'bing', results };
  };

  let value;
  if (free) {
    const { engine, sources } = await free.runFreeSearch(plan, q, config, options.basicRoot);
    const seen = new Set();
    const results = [];
    for (const source of sources) {
      const url = normalizeSearchUrl(source.url);
      if (!url || seen.has(url) || url.length > 2048) continue;
      seen.add(url);
      const title = String(source.title || url).trim().slice(0, 200);
      const snippet = String(source.snippet ?? '').trim().slice(0, 500);
      results.push({ title, url, ...(snippet ? { snippet } : {}) });
      if (results.length >= config.maxResults) break;
    }
    if (!results.length) throw new Error('Free Search 未返回有效网页链接。');
    value = { query: q, provider: 'free-search', engine, results };
  } else if (wanted === 'deepseek') {
    value = await attemptDeepSeek();
  } else if (wanted === 'bing') {
    value = await attemptBing();
  } else {
    try {
      value = await attemptDeepSeek();
    } catch (error) {
      const reason = error?.code === 'NO_KEY' ? '未配置 DeepSeek 搜索凭据' : `DeepSeek 搜索不可用：${error?.message ?? error}`;
      try {
        value = await attemptBing();
      } catch (bingError) {
        // 两个后端都失败时把**两边**的原因都带出来，否则调用方只会看到 Bing 的错，
        // 完全不知道 DeepSeek 这一路为什么不行（排查时最需要的信息）。
        throw new Error(`${reason}；Bing 兜底也失败：${bingError?.message ?? bingError}`);
      }
      const unavailable = error?.code !== 'NO_KEY' && value.results.length === 0;
      value = {
        ...value,
        fallbackFrom: 'deepseek',
        ...(unavailable ? { status: 'unavailable' } : {}),
        note: unavailable
          ? `${reason}；Bing 回退也没有可用结果。本次搜索不可用，没有可核实来源`
          : `${reason}，已回退 Bing`
      };
    }
  }
  if (Array.isArray(value.results) && value.results.length === 0) {
    // 空结果不缓存：接口恢复后，同一查询不应继续命中旧的空结果。
    if (value.status === 'unavailable') return value;
    return { ...value, note: [value.note, '没有搜到结果（可换个说法/加限定词；仍为空就不要再重复搜索）'].filter(Boolean).join('；') };
  }
  if (!ttl) return value;
  cache.set(cacheKey, { at: Date.now(), value });
  if (cache.size > CACHE_MAX_ENTRIES) {
    for (const key of [...cache.keys()].slice(0, cache.size - CACHE_MAX_ENTRIES)) cache.delete(key);
  }
  return value;
}

/** Bind the shared safe-fetch dependency once while preserving webSearch(query, options). */
export function createWebSearch(deps = {}) {
  return (query, options = {}) => webSearch(query, {
    ...options,
    deps: { ...(options.deps ?? {}), ...deps }
  });
}
