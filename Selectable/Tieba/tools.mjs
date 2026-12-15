// Tieba 模块 · MCP 工具面（候选源码 v2 · 按功能迁移逐段保留真实实现）
//
// ── 迁移来源 ───────────────────────────────────────────────────────────────
//   src/mcp-snowluma-safe.js:1372-1386  tiebaReadTimeoutMs
//   src/mcp-snowluma-safe.js:1388-1427  resolveTiebaReadTimeoutMs / patrolMaxPagesPerThread
//   src/mcp-snowluma-safe.js:1438-1471  qq_tieba_list
//   src/mcp-snowluma-safe.js:1473-1534  qq_tieba_read（含图片下载与 text 组装）
//
// ── v2 修的 P1-2 ───────────────────────────────────────────────────────────
//   v1 用了 host.server.registerTool / host.schemas / host.callBridge / host.v2ToolEnabled
//   —— 这些都**不存在**。基础项是 registerTool / agentApi；Tieba 候选另需受限 getConfig：
//     entry.register({
//       registerTool: (name, desc, shape, handler) => server.tool(name, desc, shape, handler),
//       agentApi,
//       getConfig: getTiebaToolConfig
//     })
//   ⇒ v2 严格按 { registerTool, agentApi } 写，与 Selectable/Diary/tools.mjs 同形。
//
// ── v2 迁入的真实功能（v1 一个都没有）──────────────────────────────────────
//   · list 的 **timeoutMs: 120000** 固定等待；
//   · read 的**页码解析 + 巡逻钳制超时**（resolveTiebaReadTimeoutMs）；
//   · **URLSearchParams / token / trigger 截断 120**；
//   · MCP 的 **content / isError** 返回形态；
//   · **图片下载**与 10 张 / 4MiB / 25MiB 边界（buildTiebaImageContent）；
//   · text 组装（notes / 无图 / 只有地址三种措辞）。
//
// ⚠ 本文件是候选源码，不在工作副本内。

import { z } from 'zod';
import { serializeModelData } from '../../shared/qq-model-view.mjs';
import { normalizePageRange, buildTiebaImageContent } from './tieba-lib.mjs';

/** 工具名（Q3：不得改）。 */
export const TIEBA_TOOL_NAMES = Object.freeze(['qq_tieba_list', 'qq_tieba_read']);

/** 巡逻单次读帖的页数兜底（与原 PATROL_MAX_PAGES_FALLBACK 一致）。 */
export const PATROL_MAX_PAGES_FALLBACK = 2;

/**
 * qq_tieba_read 的调用超时：`60000 + 20000 × 计划页数`（单页 80 秒、10 页 260 秒）。
 * 逐字搬自 mcp-snowluma-safe.js:1383-1386，含 `Number.isFinite && >0 ? floor : 1` 的兜底。
 */
export function tiebaReadTimeoutMs(plannedPages) {
  const count = Number.isFinite(plannedPages) && plannedPages > 0 ? Math.floor(plannedPages) : 1;
  return 60000 + 20000 * count;
}

/**
 * 从 pages 参数解析计划页数再算超时；`reason='patrol'` 时按巡逻预算再截一次。
 * 搬自 :1399-1414：`normalizePageRange` 由模块内 tieba 实现提供（原为惰性 import）。
 * 解析失败 ⇒ 退回单页预算（原 catch 语义）。
 */
export function resolveTiebaReadTimeoutMs(pages, { reason, maxPagesPerThread, normalizePageRange } = {}) {
  try {
    if (typeof normalizePageRange === 'function') {
      const patrol = String(reason ?? '').trim().toLowerCase() === 'patrol';
      const bound = Number(maxPagesPerThread) >= 1 ? Math.floor(Number(maxPagesPerThread)) : PATROL_MAX_PAGES_FALLBACK;
      const { pages: planned } = patrol
        ? normalizePageRange(pages, { maxPages: bound })
        : normalizePageRange(pages);
      return tiebaReadTimeoutMs(Array.isArray(planned) ? planned.length : 1);
    }
  } catch {
    // 模块缺失/被裁剪：算不出计划页数不该让读帖整体失败，退回单页预算（80 秒）。
  }
  return tiebaReadTimeoutMs(1);
}

/**
 * 把关的工具开关（Q3：两个**互相独立**，绝不合并成模块级门禁）。
 * 按窄配置投影中的工具开关决定注册；MCP 宿主让这两个字段取启动 cfg 快照。
 */
export function isToolEnabled(getConfig, toolName) {
  if (typeof getConfig !== 'function') throw new Error('isToolEnabled: getConfig 必须是函数');
  const tools = getConfig()?.socialV2?.tools ?? {};
  if (toolName === 'qq_tieba_list') return tools.tiebaList !== false;
  if (toolName === 'qq_tieba_read') return tools.tiebaRead !== false;
  return false;
}

/** 四组合精确集合（供断言，不参与运行时判定）。 */
export function expectedToolSetFor({ tiebaList, tiebaRead }) {
  const out = [];
  if (tiebaList !== false) out.push('qq_tieba_list');
  if (tiebaRead !== false) out.push('qq_tieba_read');
  return out;
}

/** 巡逻页数预算（原 :1420-1427，读不到就用兜底）。 */
function patrolMaxPagesPerThread(getConfig) {
  try {
    const n = Number(getConfig()?.socialV2?.patrol?.maxPagesPerThread);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : PATROL_MAX_PAGES_FALLBACK;
  } catch {
    return PATROL_MAX_PAGES_FALLBACK;
  }
}

/**
 * 注册两个贴吧工具。MCP 通用能力为 registerTool / agentApi，Tieba 另需窄 getConfig。
 *
 * @param {object} deps
 * @param {Function} deps.registerTool 宿主通用注册接口
 * @param {Function} deps.agentApi     宿主 HTTP 调用封装
 * @param {Function} deps.getConfig MCP 宿主提供的贴吧窄配置投影，不返回完整 cfg
 * @returns {string[]} 实际注册的工具名
 */
export function registerTiebaTools({ registerTool, agentApi, getConfig }) {
  if (typeof registerTool !== 'function') throw new Error('registerTiebaTools: registerTool 必填');
  if (typeof agentApi !== 'function') throw new Error('registerTiebaTools: agentApi 必填');
  if (typeof getConfig !== 'function') throw new Error('registerTiebaTools: MCP 窄 getConfig 必填');

  const registered = [];
  const register = (name, desc, shape, handler) => {
    registerTool(name, desc, shape, handler);
    registered.push(name);
  };

  // ── qq_tieba_list（原 :1438-1471）───────────────────────────────────────
  if (isToolEnabled(getConfig, 'qq_tieba_list')) {
    register(
      'qq_tieba_list',
      '查看某个百度贴吧「吧」的帖子列表（只读）。bar 传**吧名本身**（例如「原神」「编程」），不要带 http 链接、不要带「吧」以外的后缀、也不要加多余符号；page 从 1 开始、最多 100（默认 1）。这是只读工具：不会发帖、不会回帖、不需要登录。**发起方必须自己说清**：已有巡逻入口提供访问机会传 reason="patrol"（缺省也算 patrol）——这会占用**每日自主访问上限（以当前生效配置为准）**，并在静默时段 23:00–07:00（北京时间）被拒；用户在会话里**明确要求**你去看时传 reason="user"（先读取未读消息，限明确目标的第一页，桥接验证后仍计入额度；未验证时请先读未读，不得改称巡逻）。想看更多页要在会话里先问用户，被拒（如 PATROL_DAILY_CAP / PATROL_DISABLED）如实说明、不要重试、不要绕道。如果这次抓取被百度安全验证拦住，返回的 text 会直接给出降级搜索建议（用 mcp__web-search-safe__web_search 搜 site:tieba.baidu.com），照那段话做即可，不要反复重试本工具。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        bar: z.string().describe('吧名本身，例如「原神」「编程」（不是 URL，也不要写成「原神吧」以外的形式）'),
        page: z.number().int().positive().optional().describe('页码，从 1 开始（最多 100），默认 1'),
        reason: z.enum(['patrol', 'user']).optional().describe('发起方：已有巡逻机会 = "patrol"（缺省即 patrol，占每日上限，静默时段 23:00–07:00 北京时间被拒）；用户明确要求 = "user"（先读取未读消息，限明确目标的第一页，桥接验证后仍计入额度；未验证时请先读未读，不得改称巡逻）'),
        trigger: z.string().optional().describe('触发这次访问的话题（一句话，如「群里在聊原神新版本」），只记进巡逻日志；patrol 时请填')
      },
      async ({ key, token, bar, page, reason, trigger }) => {
        try {
          const q = new URLSearchParams({ key, bar: String(bar) });
          if (page !== undefined) q.set('page', String(page));
          if (reason !== undefined) q.set('reason', String(reason));
          if (trigger !== undefined && String(trigger).trim() !== '') q.set('trigger', String(trigger).slice(0, 120));
          // ★ 固定 120000ms 等待（v1 完全没有这一项）
          const data = await agentApi(`/api/socialV2/tieba/bar?${q.toString()}`, {
            headers: { 'x-agent-token': token },
            timeoutMs: 120000
          });
          // 端点给的 text 是给模型看的成品（含被拦时的降级建议），原样返回。
          if (typeof data?.text === 'string' && data.text) {
            return { content: [{ type: 'text', text: data.text }] };
          }
          return { content: [{ type: 'text', text: serializeModelData(data) }] };
        } catch (error) {
          // 失败时同样原样透传 error（节流/安全验证/巡逻闸门的说明都在这句里）。
          return { content: [{ type: 'text', text: String(error?.message ?? error) }], isError: true };
        }
      }
    );
  }

  // ── qq_tieba_read（原 :1473-1534）───────────────────────────────────────
  if (isToolEnabled(getConfig, 'qq_tieba_read')) {
    register(
      'qq_tieba_read',
      '读取某个百度贴吧帖子的正文与回复（只读）。tid 是帖子链接里的那串数字，从这些形态里取：…/p/<tid>、…/f?kz=<tid>、…/mo/q/m?kz=<tid>（三种链接指向同一个帖子）。链接里带 pn=N 或页面上写「第 N 页」时，把 N 传给 page；page 从 1 开始、最多 100（默认 1）。**想看更多页就带 pages**：pages 是字符串，写单页 "2" 或范围 "1-3"（也接受 "1,3"），一次最多 10 页，超出会被截断并在正文里写明「只取了前 N 页」；不传 pages 就只读 page 那一页。**页数越多越慢**（逐页串行抓取），所以本工具的等待预算按页数自适应（单页 80 秒、10 页 260 秒）。**发起方必须自己说清**：已有巡逻入口提供访问机会传 reason="patrol"（缺省也算 patrol）——巡逻**单次最多读前两页**（第 3 页起没有预算，超出的页会被钳掉并在正文里写明），并占用**每日自主访问上限（以当前生效配置为准）**、静默时段 23:00–07:00（北京时间）被拒；**想继续往后读，先在会话里问一句「这条帖后面还有料，要我继续读吗？」，用户同意后再读（是否计入额度以桥接判定为准）**；用户在会话里**明确要求**你去看时传 reason="user"（先读取未读消息，限明确目标的第一页，桥接验证后仍计入额度；未验证时请先读未读，不得改称巡逻）。被拒（如 PATROL_DAILY_CAP / PATROL_DISABLED）如实说明、不要重试、不要绕道。**楼层里的图片会直接作为图像内容返回**（一次最多 10 张、单张 ≤4MiB、合计 ≤25MiB，超出的会在文字里注明「未取」及张数）——所以第一页没图时，用 pages 往后翻页也常常能看到后面几页的图。这是只读工具：不会回帖、不会点赞、不需要登录。如果这次抓取被百度安全验证拦住，返回的 text 会直接给出降级搜索建议（用 mcp__web-search-safe__web_search 搜 site:tieba.baidu.com），照那段话做即可，不要反复重试本工具。',
      {
        key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        tid: z.string().describe('帖子 tid（帖子链接里的那串数字：…/p/<tid>、…/f?kz=<tid>、…/mo/q/m?kz=<tid>；必须是纯数字）'),
        page: z.number().int().positive().optional().describe('页码：链接带 pn=N 或写着「第 N 页」时传 N；从 1 开始（最多 100），默认 1'),
        pages: z.string().optional().describe('想看多页时传页码范围字符串：单页 "2"、连续多页 "1-3"、离散页 "1,3"；一次最多 10 页（超出会截断并说明）。不传就只读 page 那一页'),
        reason: z.enum(['patrol', 'user']).optional().describe('发起方：已有巡逻机会 = "patrol"（缺省即 patrol：最多前两页、占每日上限、静默时段 23:00–07:00 北京时间被拒）；用户明确要求 = "user"（先读取未读消息，限明确目标的第一页，桥接验证后仍计入额度；未验证时请先读未读，不得改称巡逻）'),
        trigger: z.string().optional().describe('触发这次访问的话题（一句话，如「群里在聊原神新版本」），只记进巡逻日志；patrol 时请填')
      },
      async ({ key, token, tid, page, pages, reason, trigger }) => {
        try {
          const q = new URLSearchParams({ key, tid: String(tid) });
          if (page !== undefined) q.set('page', String(page));
          if (pages !== undefined && String(pages).trim() !== '') q.set('pages', String(pages).trim());
          if (reason !== undefined) q.set('reason', String(reason));
          if (trigger !== undefined && String(trigger).trim() !== '') q.set('trigger', String(trigger).slice(0, 120));
          // ★ 超时按**计划页数**自适应 + 巡逻钳制（v1 完全没有）。
          const timeoutMs = resolveTiebaReadTimeoutMs(pages, {
            reason,
            maxPagesPerThread: patrolMaxPagesPerThread(getConfig),
            normalizePageRange
          });
          const data = await agentApi(`/api/socialV2/tieba/thread?${q.toString()}`, {
            headers: { 'x-agent-token': token },
            timeoutMs
          });
          // ★ 楼层图片：桥接只给 URL 数组，**下载与变成图像内容在这里做**（10 张 / 4MiB / 25MiB）。
          const imageUrls = Array.isArray(data?.images) ? data.images : [];
          const foundCount = Number(data?.imagesFound) > imageUrls.length ? Number(data.imagesFound) : imageUrls.length;
          let imageContent = [];
          let notes = [];
          if (imageUrls.length) {
            try {
              ({ content: imageContent, notes } = await buildTiebaImageContent(imageUrls));
            } catch (error) {
              notes = [`（图片模块不可用，本次未取图：${error?.message ?? error}）`];
            }
          }
          // ★ text 组装三分支（原 :1522-1527 措辞逐字保留）。
          const baseText = typeof data?.text === 'string' && data.text ? data.text : serializeModelData(data);
          const text = notes.length
            ? `${baseText}\n\n本次楼层图片（页面里共认出 ${foundCount} 张）：\n${notes.join('\n')}`
            : imageUrls.length
              ? `${baseText}\n\n（本次认出的 ${imageUrls.length} 张楼层图片地址没能取回图像内容）`
              : `${baseText}\n\n（本次读的页面里没有楼层图片可取；若正文里写了「占位地址」，那就是服务端只给占位图、没有真图）`;
          return { content: [{ type: 'text', text }, ...imageContent] };
        } catch (error) {
          return { content: [{ type: 'text', text: String(error?.message ?? error) }], isError: true };
        }
      }
    );
  }

  return registered;
}

export default {
  registerTiebaTools, TIEBA_TOOL_NAMES, tiebaReadTimeoutMs, resolveTiebaReadTimeoutMs,
  isToolEnabled, expectedToolSetFor, PATROL_MAX_PAGES_FALLBACK
};

