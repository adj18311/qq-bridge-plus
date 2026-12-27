// Free Search is optional. Only its keyless web engines are available to QQ.
// Never evaluate Cordis !!js expressions or pass the desktop profile to a worker.
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import YAML from 'js-yaml';

const PATCH_SCHEMA = YAML.JSON_SCHEMA.extend([
  new YAML.Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: () => null })
]);
const DEFAULT_ORDER = ['bing', 'ddg', 'ddg-lite'];
const CHINESE_ORDER = ['bing', 'so360', 'sogou', 'baidu-html', 'ddg', 'ddg-lite'];
const KEYLESS = new Set([...CHINESE_ORDER, 'wechat', 'toutiao']);

export function freeSearchPlan(home, query = '') {
  const profile = path.join(home, 'profiles', 'desktop');
  const plugin = path.join(profile, 'node_modules', 'dsh-free-search');
  let rows, version;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(plugin, 'package.json'), 'utf8'));
    if (pkg.name !== 'dsh-free-search' || !fs.existsSync(path.join(plugin, 'lib', 'mcp_engines.js'))) throw new Error();
    version = pkg.version;
  } catch {
    throw new Error('未找到兼容的 DSH Desktop Free Search 插件，请检查插件安装。');
  }
  try {
    const patch = YAML.load(fs.readFileSync(path.join(profile, 'cordis.patch.yml'), 'utf8'), { schema: PATCH_SCHEMA });
    rows = patch.filter(row => row?.id === 'web-search-free');
  } catch {
    throw new Error('无法读取 Free Search 桌面设置，已停止搜索。');
  }
  if (rows.some(row => row.disabled === true)) throw new Error('Free Search 已停用。');
  const cfg = Object.assign(Object.create(null), ...rows.map(row => row.config));
  const choice = cfg.provider || 'auto';
  const allowed = Array.isArray(cfg.allowedEngines) ? cfg.allowedEngines : [];
  const disabled = Array.isArray(cfg.disabledEngines) ? cfg.disabledEngines : [];
  const chain = Array.isArray(cfg.chainEnabled) ? cfg.chainEnabled : [];
  const order = Array.isArray(cfg.fallbackOrder) ? cfg.fallbackOrder : [];
  const chinese = /[\u3400-\u9fff]/u.test(query);
  const pool = chinese ? cfg.zhPool : cfg.enPool;
  const defaults = chinese ? CHINESE_ORDER : DEFAULT_ORDER;
  const candidates = choice === 'auto'
    ? [...new Set([...order, ...(Array.isArray(pool) ? pool : []), ...defaults, ...chain, ...allowed])]
    : [choice];
  const engines = candidates.filter(id => KEYLESS.has(id) && !disabled.includes(id)
    && (!allowed.length || allowed.includes(id))
    && (choice !== 'auto' || !chain.length || chain.includes(id)));
  if (!engines.length) throw new Error('Free Search 当前没有可用的免密钥网页引擎，请选择自动、Bing 或 DuckDuckGo。');
  const safeSearch = ['off', 'moderate', 'strict'].includes(cfg.safeSearch) ? cfg.safeSearch : 'off';
  const bingMarket = /^[a-z]{2}-[a-z]{2}$/i.test(cfg.bingMarket ?? '') ? cfg.bingMarket : '';
  const blockedDomains = Array.isArray(cfg.blockedDomains) ? cfg.blockedDomains.filter(d => typeof d === 'string') : [];
  const cacheMinutes = Number.isFinite(cfg.cacheTtl) ? Math.min(5, Math.max(0, cfg.cacheTtl)) : 5;
  const cacheMs = cfg.cache === false ? 0 : cacheMinutes * 60000;
  return { plugin, version, engines, safeSearch, bingMarket, blockedDomains, cacheMs };
}

export async function runFreeSearch(plan, query, { maxResults, timeoutMs }, basicRoot) {
  if (!basicRoot || !path.isAbsolute(basicRoot)) throw new Error('Free Search 缺少桥接基础目录。');
  // One short-lived worker per cache miss. A stalled upstream retry loop must
  // stop with the request. Neither stdio nor secrets from the MCP host are inherited.
  const worker = new Worker(new URL('./free-search-worker.mjs', import.meta.url), {
    workerData: { plan, query, maxResults, basicRoot },
    env: { MCP_LANG: 'zh', MCP_BING_MARKET: plan.bingMarket },
    execArgv: [], stdout: true, stderr: true
  });
  worker.stdout.resume();
  worker.stderr.resume();
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      const fail = () => reject(new Error('Free Search 免密钥引擎未返回可用结果，未切换到付费搜索。'));
      timer = setTimeout(() => reject(new Error('Free Search 搜索超时。')), timeoutMs);
      worker.once('error', fail);
      worker.once('exit', fail);
      worker.once('message', data => {
        if (plan.engines.includes(data?.engine) && Array.isArray(data.sources)) resolve(data);
        else fail();
      });
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}
