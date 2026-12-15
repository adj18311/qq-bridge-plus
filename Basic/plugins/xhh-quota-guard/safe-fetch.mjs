// 只读 HTTP(S) 安全抓取工具：供 qq-bridge / MCP 共用。
// 设计目标与 mcp-web-search-safe 一致：
// - 仅 http/https
// - 禁止 localhost / .local / 私有 IP / 环回 / 链路本地 / CGNAT 等内网地址
// - 域名先 DNS 解析并检查全部解析结果，避免 DNS rebinding
// - 手动跟随重定向，每一跳重新校验
// - 响应体限量读取，每次请求有包含响应体的总时限
import dns from 'node:dns';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { StringDecoder } from 'node:string_decoder';

const dnsLookup = dns.promises.lookup;

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`操作超时(${ms}ms)：${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function ipv4FromLast32(lower) {
  const parts = String(lower || '').split(':');
  if (parts.length < 2) return null;
  const last = parts[parts.length - 1];
  const secondLast = parts[parts.length - 2];
  if (/^\d+\.\d+\.\d+\.\d+$/.test(last)) return last;
  if (/^[0-9a-f]{1,4}$/.test(secondLast) && /^[0-9a-f]{1,4}$/.test(last)) {
    const num = (parseInt(secondLast, 16) << 16) + parseInt(last, 16);
    return `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`;
  }
  return null;
}

function parseEmbeddedIpv4(h) {
  const lower = String(h || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!lower.includes(':')) return null;
  const dotted = lower.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return dotted[1];
  const m = lower.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (m) {
    const num = (parseInt(m[1], 16) << 16) + parseInt(m[2], 16);
    return `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`;
  }
  // 兼容 ::ffff:0:7f00:1、::ffff:0:c0a8:101、::c0a8:101 等非规范 IPv4-mapped/compatible 写法。
  if (lower.startsWith('::ffff:') || lower.startsWith('::')) {
    const embedded = ipv4FromLast32(lower);
    if (embedded) return embedded;
  }
  // NAT64 前缀（64:ff9b::/96 与 64:ff9b:1::/48）内嵌 IPv4，例如 64:ff9b::c0a8:101 -> 192.168.1.1
  if (lower.startsWith('64:ff9b')) {
    const embedded = ipv4FromLast32(lower);
    if (embedded) return embedded;
  }
  const nat64 = lower.match(/^64:ff9b:(?:::)?(?:([0-9a-f]{1,4}):([0-9a-f]{1,4})|(\d+\.\d+\.\d+\.\d+))$/i);
  if (nat64) {
    if (nat64[3]) return nat64[3];
    const num = (parseInt(nat64[1], 16) << 16) + parseInt(nat64[2], 16);
    return `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`;
  }
  return null;
}

export function isPrivateIp(ip) {
  let h = String(ip || '').toLowerCase().replace(/^\[|\]$/g, '');
  const family = net.isIP(h);
  // DNS 返回值也必须是有效 IP；不能把非法地址当成公网地址。
  if (!family || h.includes('%')) return true;
  if (family === 6) h = new URL(`http://[${h}]/`).hostname.slice(1, -1);

  if (net.isIP(h) === 4) {
    const parts = h.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    if (parts[0] === 198 && parts[1] >= 18 && parts[1] <= 19) return true;
    if (parts[0] === 192 && parts[1] === 0 && parts[2] === 0) return true;
    if (parts[0] >= 224) return true;
    return false;
  }

  if (net.isIP(h) === 6) {
    if (h === '::' || h === '::1') return true;
    if (h.startsWith('fc') || h.startsWith('fd')) return true;
    if (/^fe[89ab]/.test(h)) return true;
    if (h.startsWith('fec') || h.startsWith('fed') || h.startsWith('fee') || h.startsWith('fef')) return true;
    // 本地 NAT64 前缀的 IPv4 位布局不等同 /96；整个本地前缀均不可供公网抓取。
    if (h.startsWith('64:ff9b:1:')) return true;
    const embedded = parseEmbeddedIpv4(h);
    if (embedded) return isPrivateIp(embedded);
    if (h.startsWith('2001:db8')) return true;
    // ⚠️ 边界说明（既有行为，**不是**本次引入）：这里按**字符串前缀**匹配，
    // `startsWith('2001:2:')` 实际覆盖的是 2001:2::/32 —— 比 RFC 5180 给 benchmark 的 /48
    // **更宽**（2001:2:1::1 / 2001:2:ffff::1 都会被判内网），属于既有的**过度拦截**：
    // 方向是更安全那一侧，所以没有当成缺陷。
    // 若要精确到 /48，需要改成**二进制前缀比较**（先解析成字节再比前 48 位），
    // 并补测扩写/压缩/大小写/边界/邻接各种写法 —— 那是独立议题，别顺手改。
    if (h.startsWith('2001:2:') || h.startsWith('2001:10:') || h.startsWith('2001:20:')) return true;
    const sixth4 = h.match(/^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4}):/i);
    if (sixth4) {
      const num = (parseInt(sixth4[1], 16) << 16) + parseInt(sixth4[2], 16);
      const ipv4 = `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`;
      if (isPrivateIp(ipv4)) return true;
    }
    if (h.startsWith('ff')) return true;
    return false;
  }

  return true;
}

/**
 * 把校验过的地址排成「尝试顺序」。
 *
 * 为什么不能只取第一个：DNS 返回顺序是**轮转/不确定**的，而本机常常只有 IPv4 出口。
 * 同时有 AAAA/A 记录的主机，抢到第一个 AAAA 的那次请求会一路连到超时，其余请求正常，
 * 于是表现为「部分请求时好时坏」。这里优先 IPv4，并把两个族交替排布：
 * v4 全部不可用时还能试 v6（v6-only 主机同理）。
 *
 * 来源：MIT 期 a56164e（与 web-search 同批引入）。本文件只取这一个纯函数，
 * 不改 safeFetch 的既有行为。
 * @param {{address: string, family: number}[]} addresses
 * @returns {string[]} 地址字符串（已按尝试顺序排列）
 */
function orderAddresses(addresses) {
  const v4 = addresses.filter((item) => Number(item?.family) === 4).map((item) => item.address);
  const v6 = addresses.filter((item) => Number(item?.family) === 6).map((item) => item.address);
  const ordered = [];
  const max = Math.max(v4.length, v6.length);
  for (let i = 0; i < max; i += 1) {
    if (v4[i]) ordered.push(v4[i]);
    if (v6[i]) ordered.push(v6[i]);
  }
  return ordered;
}

/**
 * 解析主机名并校验**全部**解析结果，返回可尝试的地址列表（IPv4 优先）。
 *
 * 与 resolveSafeHost 的差别：那个只要第一个可用地址；这里要整份列表 ——
 * 发 POST + API key 的调用方需要「一个地址不通就换下一个」的能力（见 web-search.js 的 postJson）。
 * 校验口径完全相同：**全部**解析结果都必须是公网地址，任何一个落在内网就整单拒绝。
 *
 * 198.18.0.0/15 的专门文案：那是 Clash/mihomo 的 fake-ip 默认段，
 * 开了 TUN 模式后**任何**域名都会「解析」到这个段。不给出这句提示的话，
 * 排查者只会看到「域名解析到内网/本机地址，已阻止」而完全不知道自己开了代理。
 *
 * ── opts.allowFakeIp：显式授权放行 198.18.0.0/15（2026-11-28 用户裁定，方案 A）──
 *
 * 背景（实测，不是推演）：开了 Clash Verge 的 TUN/fake-ip 后，DNS 会把**任何**域名
 * 解析到 198.18.x.x。此时：
 *   · 域名请求的实际 socket 可能是 127.0.0.1:<mixed-port>（也可能真的是 198.18.x.x，取决于 TUN），
 *     所以 **socket.remoteAddress 不能作为判据** —— 这正是本方案放弃自动检测的原因；
 *   · 直连 198.18.0.45:443 在 TUN 下也是通的（被劫持到同一处）；
 *   · 该域名 HTTP 返回 200：网络完全通畅，纯粹是本模块在 DNS 阶段就拒了。
 * 结果就是 web_fetch 对所有站点不可用。于是改为**显式配置授权**（默认关闭）。
 *
 * ── 这个开关**保证了什么、没保证什么**（2026-11-28 修订，原注释里两条论证已被推翻）──
 *
 * 它**只是本机地址校验层的一个显式例外**：放行「本机解析结果是 198.18/15 的域名」，
 * 让请求能发出去。它**不保证最终连接的远端是安全的** ——
 * TUN / 代理可能依据 fake-IP 映射、原域名或自己的规则**再次解析并转发到内网**，
 * 这一层**不在本模块的覆盖范围**。换句话说：打开它等于**信任本机代理的映射与转发行为**。
 *
 * ⚠️ 两条曾经写在这里、但**已被推翻**的论证（留档，免得下次又有人写回去）：
 *   ✗ 曾经把 198.18/15 说成「基准测试保留段，所以不可路由」——
 *     「保留给基准测试」不等于「在本机或所有网络绝不路由」；
 *   ✗ 曾经说「hostname 钉成 IP + SNI 用域名 ⇒ 代理层面的风险不存在」——
 *     钉住 fake IP 只固定了**占位符**，TUN/代理随后可能按 fake-IP 映射、原域名或规则
 *     再次解析并转发到内网；SNI/Host 绑定**不能证明代理最终目的地址安全**。
 *
 * 这个开关**确实**保证的两件事（与上面无关，是另一层）：
 *   1) 真正的 SSRF 目标是 127/8、10/8、172.16/12、192.168/16、169.254/16（云元数据）、
 *      fc00::/7、fe80::/10 —— **这些一个都不放**，开关对它们完全无效；
 *   2) 判定是**逐个地址**做的：域名解析出 [198.18.0.45, 10.0.0.1] 仍然整体拒绝，
 *      不能因为有一个 fake-ip 占位符就把内网地址一起放过去（那正是 DNS rebinding 的目标）。
 */
export async function resolveSafeAddresses(hostname, opts = {}) {
  // opts.allowFakeIp：显式授权放行 198.18.0.0/15（Clash/mihomo 的 fake-ip 段）。
  // **只有 `=== true` 才算打开**，其余（缺省/undefined/字符串 'true'/1）一律按关闭处理 ——
  // 这是「安全开关默认关」的一贯口径：配置写错时应当保持更严的那一侧。
  const allowFakeIp = opts?.allowFakeIp === true;
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h) throw new Error('主机名为空');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) {
    throw new Error('禁止访问内网/本机地址');
  }
  if (net.isIP(h)) {
    if (isPrivateIp(h) && !(allowFakeIp && isFakeIpPlaceholder(h))) throw new Error(directIpBlockedMessage(h));
    return [h];
  }
  let addresses;
  try {
    addresses = await withTimeout(dnsLookup(h, { all: true, verbatim: true }), 5000, `DNS 解析 ${h}`);
  } catch (error) {
    throw new Error(`域名解析失败：${error?.message ?? error}`);
  }
  if (!addresses.length) throw new Error('域名没有解析结果');
  // 放行判定必须**逐个地址**做，且是「全都要放行」才放行：
  // 域名解析出 [198.18.0.45, 10.0.0.1] 时必须整体拒绝 —— 不能因为有一个 fake-ip 占位符
  // 就把另一个真实内网地址一起放过去（那正好是 DNS rebinding 想达到的效果）。
  // 所以这里不是「有一个 fake-ip 就特殊对待」，而是「除了被授权的 fake-ip 段，其余一律照旧拒」。
  const blocked = addresses
    .filter(({ address }) => isPrivateIp(address) && !(allowFakeIp && isFakeIpPlaceholder(address)))
    .map(({ address }) => address);
  if (blocked.length) {
    // 文案与直连 IP 路径同源（同一句 fake-ip 提示），避免两处漂移。
    const fakeIp = blocked.some((address) => isFakeIpPlaceholder(address));
    throw new Error(`域名解析到内网/本机地址，已阻止（${blocked.join(', ')}）。`
      + (fakeIp
        ? '其中包含 fake-ip 占位地址（198.18.0.0/15 或 2001:2::/48）—— Clash / mihomo 等代理的占位段：'
          + '开启 TUN/fake-ip 模式后，任何域名都会被解析到这些段里。请关闭 fake-ip，'
          // 措辞要点：说的是「本机解析结果里的内网」—— 代理二次解析出来的内网，本层拦不到，
          // 写成「真实内网都拒绝」会让人以为打开开关后仍然全安全（那是错的）。
          + '或在 config.json 设置 webFetch.allowFakeIp: true（仅放行这两个占位段，本机解析结果里的内网仍然拒绝；代理二次解析出去的内网不在本层覆盖范围）。'
        : ''));
  }
  const ordered = orderAddresses(addresses);
  return ordered.length ? ordered : [addresses[0].address];
}

/** 198.18.0.0/15：Clash / mihomo 的 **IPv4** fake-ip 默认段（不是真实公网地址）。 */
function isFakeIpRange(ip) {
  const parts = String(ip || '').split('.').map(Number);
  return parts.length === 4 && parts[0] === 198 && parts[1] >= 18 && parts[1] <= 19;
}

// ── A'（t33，用户已批准）：IPv6 fake-ip 占位段 2001:2::/48 ────────────────────────
//
// 为什么需要：开了 fake-ip 后，同一个域名会**同时**解析出一条 IPv4 占位（198.18.x.x）
// 和一条 IPv6 占位。只放 IPv4 那一组时，IPv6 那条仍然被 isPrivateIp 判成内网 ⇒
// 整个域名被拒 ⇒ web_fetch 依然不可用。（实测 cloud.tencent.com → 2001:2::48）
//
// 为什么放 /48 而不是 /32：
//   实测本机代理分配的全部 IPv6 占位都落在 2001:2::/48（前 3 段固定 2001:0002:0000，
//   第 4 段起是代理给的序号：::48 / ::15 / ::f / ::13 …）。没有观察到 /48 之外的地址，
//   所以取「最小必要放行」。把它写成 /32 会无谓扩大安全例外。
//
// ⚠️ 必须用**二进制前缀**判断，不能用字符串 startsWith：
//   现有 isPrivateIp 里的 `h.startsWith('2001:2:')` 实际覆盖 2001:2::/32（既有的过度拦截，
//   本轮按任务边界不动它）。如果这里照抄那种写法，`2001:2:1::1`（/48 外）就会被一起放行 ——
//   那正好把 Codex 警告的「顺手放整个 /32」犯一遍。用 net.BlockList 的 addSubnet(…, 48)
//   能自动处理扩写/压缩/大小写各种写法（有测试逐条钉住）。
const FAKE_IP_V6_BLOCKLIST = new net.BlockList();
FAKE_IP_V6_BLOCKLIST.addSubnet('2001:2::', 48, 'ipv6');

/** 2001:2::/48：RFC 5180 的 IPv6 基准测试段，被 fake-ip 代理用作 IPv6 占位。 */
function isFakeIpRangeV6(ip) {
  const text = String(ip || '').trim();
  // 只有真正的 IPv6 才走 BlockList；IPv4 与非法串一律 false（避免误判）。
  if (net.isIP(text) !== 6) return false;
  try {
    return FAKE_IP_V6_BLOCKLIST.check(text, 'ipv6');
  } catch {
    return false;
  }
}

/** 两个 fake-ip 占位段（IPv4 198.18/15 + IPv6 2001:2::/48）的并集判断。 */
function isFakeIpPlaceholder(ip) {
  return isFakeIpRange(ip) || isFakeIpRangeV6(ip);
}

/**
 * 「这个地址被拦了」的统一文案。
 *
 * 198.18.0.0/15 单独给一句可操作提示：那是 Clash / mihomo 的 **fake-ip 默认段**，
 * 开了 TUN/fake-ip 之后**任何**域名都会被解析到这里。只说「解析到内网/本机地址」
 * 会让排查者去查 DNS 配置，而真正的原因是本机代理 —— 这是最常见的踩坑点。
 */
function directIpBlockedMessage(ip) {
  const range = isFakeIpRange(ip)
    ? '198.18.0.0/15'
    : isFakeIpRangeV6(ip) ? '2001:2::/48' : '';
  if (!range) return '禁止访问内网/本机地址';
  return `禁止访问内网/本机地址（${ip}）。这个地址属于 ${range} —— Clash / mihomo 等代理的 **fake-ip** 占位段：`
    + '开启 TUN/fake-ip 模式后，任何域名都会被解析到这些段里。'
    // 两条出路都给：改代理配置，或显式打开本仓的开关。只说「关闭 fake-ip」会把
    // 已经有代理在用的人逼到死角（关掉 fake-ip 可能连带关掉整个分流规则）。
    // 同上：限定在「本机解析结果」，不夸大成「真实内网都安全」。
    + '请关闭 fake-ip 或在 config.json 设置 webFetch.allowFakeIp: true（仅放行这两个占位段，本机解析结果里的内网仍然拒绝；代理二次解析出去的内网不在本层覆盖范围）。';
}
/**
 * 只要第一个可尝试地址（既有导出，保持签名与语义不变）。
 * 实现改成薄封装 resolveSafeAddresses —— 校验口径完全一致，只是丢弃其余地址。
 */
export async function resolveSafeHost(hostname, opts = {}) {
  const [first] = await resolveSafeAddresses(hostname, opts);
  return first;
}

// ── 端口白名单（t31：从 mcp-web-search-safe.js 移进来，两边共用一份）──────────────
//
// 为什么放在本文件：端口限制本来是 web-fetch 的策略，但校验点必须能覆盖**重定向的每一跳**。
// 重定向循环在 safeFetch 里，所以判定也得在这里 —— 否则两处各存一份清单必然漂移，
// 而漂移的那一侧正好是绕过的入口。
//
// 哪些调用方用：只有 web-fetch（`enforceAllowedPorts: true`）。图床/图片下载不传，
// 它们的端口面与「模型可自由指定的 URL」不同，不该被这条策略绑住。
export const ALLOWED_FETCH_PORTS = Object.freeze(['80', '443', '8080', '8443']);

/**
 * 端口白名单校验：**未写端口**按协议默认放行（http→80 / https→443）。
 *
 * 报错文案不回显完整 URL（可能带敏感 query），只报端口号。
 */
export function assertPortAllowed(rawUrl) {
  const url = rawUrl instanceof URL ? rawUrl : new URL(String(rawUrl));
  if (!url.port) return;
  if (!ALLOWED_FETCH_PORTS.includes(url.port)) {
    throw new Error('端口 ' + url.port + ' 不允许：只接受 ' + ALLOWED_FETCH_PORTS.join(' / ') + '（未写端口时按协议默认）');
  }
}

/**
 * 校验 URL 并解析出要连接的 IP。
 *
 * `opts.enforceAllowedPorts === true` 时才做端口白名单校验 —— 默认不做，
 * 于是**不传 opts 的既有调用方行为逐字节不变**（图床、图片下载等）。
 *
 * 这一层做端口校验，而不是只在外层入口做一次：safeFetch 的重定向循环每跳都会回到这里，
 * 所以「公网 80/443 → 302 到 http://x:6379/」这种绕法会在**跳转那一步**被拦下。
 * 只在入口查一次是不够的 —— 那是 t31 修掉的真缺口。
 */
export async function validateFetchUrl(raw, opts = {}) {
  let url;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    throw new Error('URL 无效');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('仅允许 http/https');
  if (url.username || url.password) throw new Error('URL 不能包含凭据');
  if (opts?.enforceAllowedPorts === true) assertPortAllowed(url);
  const ip = await resolveSafeHost(url.hostname, opts);
  return { url, ip };
}

const REQUEST_TIMEOUT_MS = 20000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function validateLimit(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} 必须为正整数`);
}

/**
 * 把调用方**追加**的请求头规范成可安全合并的普通对象（`safeFetch(url, maxChars, { headers })`）。
 *
 * 三条硬边界（都是为了让「追加头」不变成新的注入面）：
 *   · 不传（undefined/null）⇒ 返回 null：调用方走**逐字节不变**的默认头路径，行为与以前完全一致；
 *   · **不允许覆盖 `host`**（含任意大小写）：请求打到哪个 IP 由 URL 校验决定，Host/SNI 必须与 URL
 *     一致，否则「已校验 IP + 任意 Host」就是一台可被用来打任意虚拟主机的代理；直接抛错而不是静默丢弃，
 *     避免调用方以为设置生效了；
 *   · 名称必须是合法 HTTP token、值必须单行（拒 CR/LF，防请求头注入）。非法输入在**发请求之前**抛错。
 */
function normalizeHeaderOverrides(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('headers 必须是普通对象');
  const out = {};
  for (const [name, value] of Object.entries(raw)) {
    const key = String(name).trim().toLowerCase();
    if (!/^[!#$%&'*+\-.^_`|~0-9a-z]+$/.test(key)) throw new Error(`请求头名称非法：${name}`);
    if (key === 'host') throw new Error('headers 不能覆盖 host');
    if (value === undefined || value === null) continue;
    const text = String(value);
    if (/[\r\n]/.test(text)) throw new Error(`请求头值不能包含换行：${name}`);
    out[key] = text;
  }
  return out;
}

// 使用已校验的 IP 发起请求，保留原始 Host/SNI，禁止重新解析 DNS。
// 总时限包含 TCP/TLS、响应头和响应体；仅 socket idle timeout 无法阻止慢速滴流。
// `extraHeaders` 为已规范化的追加头（见 normalizeHeaderOverrides）：null 表示一个字节都不加。
function requestOnce(url, ip, limit, binary = false, extraHeaders = null, signal = null) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let req;
    let response;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(() => {
      const error = new Error(`请求超时：${url.hostname}`);
      finish(error);
      req?.destroy(error);
      response?.destroy();
    }, REQUEST_TIMEOUT_MS);
    const onAbort = () => {
      const error = new Error('图片下载已取消');
      finish(error);
      req?.destroy(error);
      response?.destroy();
    };
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener('abort', onAbort, { once: true });
    const mod = url.protocol === 'https:' ? https : http;
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    // 默认头集合逐字节保持原样（键序也不变）；只有调用方显式传了 headers 时才在后面追加。
    const headers = {
      host: url.host,
      'user-agent': 'Mozilla/5.0',
      accept: binary ? 'image/*,*/*;q=0.8' : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'accept-language': 'zh-CN,zh;q=0.9',
    };
    if (extraHeaders) Object.assign(headers, extraHeaders);
    try {
      req = mod.request({
        hostname: ip,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname + url.search,
        method: 'GET',
        headers,
        servername: url.protocol === 'https:' && !net.isIP(hostname) ? hostname : undefined,
        rejectUnauthorized: url.protocol === 'https:',
        timeout: REQUEST_TIMEOUT_MS,
      }, (res) => {
        response = res;
        res.on('error', (error) => finish(error));
        res.on('aborted', () => finish(new Error('响应体读取中断')));
        res.on('close', () => {
          if (!res.complete) finish(new Error('响应体读取中断'));
        });
        if (settled) { res.destroy(); return; }
        const statusCode = res.statusCode || 0;
        if (REDIRECT_STATUSES.has(statusCode)) {
          finish(null, { statusCode, redirect: String(res.headers.location || '') });
          // 不下载重定向正文：攻击者可以发送无限正文消耗连接和带宽。
          res.destroy();
          return;
        }
        const chunks = [];
        const decoder = binary ? null : new StringDecoder('utf8');
        let size = 0;
        const appendText = (text) => {
          const points = Array.from(text);
          const remaining = limit - size;
          chunks.push(points.slice(0, remaining).join(''));
          size += Math.min(points.length, remaining);
          if (size >= limit) {
            finish(null, { statusCode, body: chunks.join(''), truncated: true });
            res.destroy();
          }
        };
        res.on('data', (chunk) => {
          if (settled) return;
          if (!binary) { appendText(decoder.write(chunk)); return; }
          size += chunk.length;
          if (size > limit) {
            finish(new Error(`图片超过大小限制（${limit} 字节）`));
            res.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (settled) return;
          if (binary) finish(null, { statusCode, buffer: Buffer.concat(chunks) });
          else {
            appendText(decoder.end());
            finish(null, { statusCode, body: chunks.join(''), truncated: false });
          }
        });
      });
      req.on('timeout', () => {
        const error = new Error(`请求超时：${url.hostname}`);
        finish(error);
        req.destroy(error);
        response?.destroy();
      });
      req.on('error', (error) => finish(error));
      req.end();
    } catch (error) {
      finish(error);
      req?.destroy();
    }
  });
}

/**
 * 读取一个 URL 并返回正文。
 *
 * `opts.headers`（可选）是**追加/覆盖**请求头的最小口子：不传时请求头、超时、重定向与地址防护
 * 与以前**逐字节一致**；传了也仍然遵守原有防护——每一跳（含重定向后的最终目标）都重新
 * `validateFetchUrl`，`host` 由 URL 决定不接受覆盖，且跨源重定向会**丢掉**追加头（否则调用方给的
 * 凭据会被一次开放重定向送去第三方）。
 */
export async function safeFetch(urlString, maxChars = 50000, opts = {}) {
  validateLimit(maxChars, 'maxChars');
  const MAX_REDIRECTS = 5;
  let extraHeaders = normalizeHeaderOverrides(opts?.headers);
  // allowFakeIp 只影响**地址校验**，不影响请求形态：仍然把 hostname 钉死成已校验的 IP、
  // servername 用域名做 SNI。**这只保证请求发往我们解析出的那个地址，不保证代理把它转发到哪里**
  // —— TUN/fake-ip 场景下，远端到底连到哪儿由代理的映射与规则决定，不在本模块覆盖范围。
  // 两个授权位都收敛成布尔并塞进 addressOpts —— 重定向循环每跳复用同一个对象，
  // 于是「端口白名单只对第一跳生效」这个缺口（t31）在结构上就不可能再出现。
  const addressOpts = {
    allowFakeIp: opts?.allowFakeIp === true,
    enforceAllowedPorts: opts?.enforceAllowedPorts === true,
  };
  let { url, ip } = await validateFetchUrl(urlString, addressOpts);
  const origin = url.origin;
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const result = await requestOnce(url, ip, maxChars, false, extraHeaders);
    if ([301, 302, 303, 307, 308].includes(result.statusCode)) {
      if (!result.redirect) throw new Error(`重定向缺少 Location: ${result.statusCode}`);
      const next = new URL(result.redirect, url).toString();
      // 每一跳都重新校验，且**沿用同一份 addressOpts**（allowFakeIp + enforceAllowedPorts）。
  // 这正是 t31 的修复点：以前这里只传 allowFakeIp，端口白名单在跳转后就不再生效，
  // 公网 80/443 → 302 到 http://x:6379/ 能绕过 W3。
      ({ url, ip } = await validateFetchUrl(next, addressOpts));
      if (url.origin !== origin) extraHeaders = null;
      continue;
    }
    const body = result.body || '';
    return {
      url: url.toString(),
      statusCode: result.statusCode,
      truncated: result.truncated,
      body,
    };
  }
  throw new Error('重定向次数过多，已停止');
}

/** 仅接受 DSH 支持的四种图片格式：PNG/JPEG/GIF/WebP。 */
export function looksLikeImageBuffer(buf) {
  if (!buf || buf.length < 12) return false;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  if (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a') return true;
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return true;
  return false;
}

/**
 * 抓取图片字节并返回 Buffer（带 SSRF 防护，且校验确实为图片）。
 *
 * `opts.headers`（可选）与 `safeFetch` 走**同一套**规范化与边界（`normalizeHeaderOverrides`）：
 *   · 不传 ⇒ 请求头、超时、重定向、逐跳地址校验与以前**逐字节一致**（`binary` 形态的默认头集合
 *     也一个键都没动）；
 *   · 传了 ⇒ 只**追加/覆盖**这些头，`host` 仍由 URL 决定（覆盖 `host` 直接抛错，不静默丢弃）；
 *   · 头名必须是合法 token、值必须单行（拒 CR/LF）；非法输入在发请求之前抛错；
 *   · 跨源重定向丢掉追加头（否则贴吧图床的 referer/cookie 会被一次开放重定向送去第三方）。
 *
 * 为什么需要它（t78）：贴吧图床对 `referer` 有要求（不带 referer 会 403），而「带上来源页」这件事
 * 只能由调用方追加。
 */
export async function safeFetchBuffer(urlString, maxBytes = 4 * 1024 * 1024, opts = {}) {
  validateLimit(maxBytes, 'maxBytes');
  if (opts?.allowRedirect !== undefined && typeof opts.allowRedirect !== 'boolean') throw new TypeError('allowRedirect 必须为布尔值');
  const signal = opts?.signal ?? null;
  if (signal && (typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function' || typeof signal.aborted !== 'boolean')) throw new TypeError('signal 必须是 AbortSignal');
  if (signal?.aborted) throw new Error('图片下载已取消');
  const MAX_REDIRECTS = 5;
  let extraHeaders = normalizeHeaderOverrides(opts?.headers);
  let { url, ip } = await validateFetchUrl(urlString);
  if (signal?.aborted) throw new Error('图片下载已取消');
  const origin = url.origin;
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const result = await requestOnce(url, ip, maxBytes, true, extraHeaders, signal);
    if ([301, 302, 303, 307, 308].includes(result.statusCode)) {
      if (opts?.allowRedirect === false) throw new Error('图片重定向不允许');
      if (!result.redirect) throw new Error(`重定向缺少 Location: ${result.statusCode}`);
      const next = new URL(result.redirect, url).toString();
      ({ url, ip } = await validateFetchUrl(next));
      if (signal?.aborted) throw new Error('图片下载已取消');
      if (url.origin !== origin) extraHeaders = null;
      continue;
    }
    if (result.statusCode < 200 || result.statusCode >= 300) {
      throw new Error(`图片抓取失败：HTTP ${result.statusCode}`);
    }
    if (!looksLikeImageBuffer(result.buffer)) {
      throw new Error(`抓取内容不是有效图片（PNG/JPEG/GIF/WebP）`);
    }
    return { url: url.toString(), statusCode: result.statusCode, buffer: result.buffer };
  }
  throw new Error('重定向次数过多，已停止');
}
