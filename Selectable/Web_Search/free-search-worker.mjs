// This worker has its own fetch binding. No change to global fetch in the MCP host.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';

const { plan, query, maxResults, basicRoot } = workerData;
const { safeFetch } = await import(pathToFileURL(path.join(basicRoot, 'src', 'safe-fetch.js')).href);
const endpoints = new Map([
  ['bing', 'https://www.bing.com/search'],
  ['ddg', 'https://html.duckduckgo.com/html/'],
  ['ddg-lite', 'https://lite.duckduckgo.com/lite/'],
  ['baidu-html', 'https://www.baidu.com/s'],
  ['so360', 'https://www.so.com/s'],
  ['sogou', 'https://www.sogou.com/web'],
  ['wechat', 'https://wx.sogou.com/weixin'],
  ['toutiao', 'https://so.toutiao.com/search']
]);

// The plugin's keyless engines use fetch for HTML. Keep the bridge's public
// DNS, redirect, port and size checks. Never follow individual result links.
let endpoint;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input);
  if (url.origin + url.pathname !== endpoint || url.username || url.password ||
      (init.method ?? 'GET') !== 'GET' || init.body || init.redirect === 'manual') {
    throw new Error('Unexpected Free Search request');
  }
  init.signal?.throwIfAborted();
  const headers = new Headers(init.headers);
  const res = await safeFetch(url.href, 1024 * 1024, {
    enforceAllowedPorts: true,
    headers: { 'user-agent': headers.get('user-agent'), 'accept-language': headers.get('accept-language') }
  });
  init.signal?.throwIfAborted();
  return new Response(res.body, { status: res.statusCode });
};

const lib = file => pathToFileURL(path.join(plan.plugin, 'lib', file)).href;
const { runMcpEngine } = await import(lib('mcp_engines.js'));
const { setActiveBlockedDomains, isDomainBlocked } = await import(lib('domain_filter.js'));
setActiveBlockedDomains(plan.blockedDomains);
let result;
for (const engine of plan.engines) {
  endpoint = endpoints.get(engine);
  if (!endpoint) continue;
  try {
    const raw = await runMcpEngine(engine, query, { maxResults, safeSearch: plan.safeSearch });
    const sources = raw.sources.filter(s => typeof s?.url === 'string' && !isDomainBlocked(s.url));
    if (sources.length) {
      result = { engine, sources: sources.slice(0, maxResults) };
      break;
    }
  } catch {
    // No engine response text, stack trace or credentials in user-facing errors.
  }
}
parentPort.postMessage(result ?? null);
