/**
 * 日记的四个 MCP 工具（模块侧实现）。
 *
 * 归属：schema、描述、handler 全在这里，基础 MCP server **不认识** qq_diary_* 的任何细节。
 * 是否调用本函数由**宿主装配结果**决定（基础不会再复制一份"日记是否接入"的判定）。
 *
 * 依赖全部**显式**，不依赖基础文件的词法作用域：
 *   registerTool(name, description, schemaShape, handler)  —— 宿主提供的通用注册接口
 *   agentApi(path, init)                                    —— 宿主提供的 HTTP 调用封装
 *   z                                                       —— zod（本模块自己 import）
 *   serializeModelData(data)                                —— 模型视图序列化（本模块自己 import）
 *
 * 隐私铁律：**私密日记内容不得在群聊中转述**。日记只在用户主动问起时使用。
 */
import { z } from 'zod';

// 与基础共用同一份序列化实现：只 import 单个纯函数，不引入基础入口。
import { serializeModelData } from '../../shared/qq-model-view.mjs';

export const DIARY_TOOL_NAMES = Object.freeze([
  'qq_diary_read', 'qq_diary_search', 'qq_diary_write', 'qq_diary_edit', 'qq_diary_delete'
]);

/**
 * 注册四个日记工具。
 *
 * @param {object} deps
 * @param {Function} deps.registerTool 宿主通用注册接口
 * @param {Function} deps.agentApi     宿主 HTTP 调用封装
 * @returns {string[]} 实际注册的工具名（按注册顺序）；调用方可据此断言"恰好四项"。
 */
export function registerDiaryTools({ registerTool, agentApi }) {
  if (typeof registerTool !== 'function') throw new Error('registerDiaryTools: registerTool 必填');
  if (typeof agentApi !== 'function') throw new Error('registerDiaryTools: agentApi 必填');

  const registered = [];
  const register = (name, desc, shape, handler) => {
    registerTool(name, desc, shape, handler);
    registered.push(name);
  };

  const DIARY_PRIVACY_NOTE = '**私密日记内容不得在群聊中转述**：日记正文只对用户本人复述，绝不主动贴进群聊或在群里做摘要。';

  register(
    'qq_diary_read',
    `读取鱼缸日记（只读，不计入每日写入额度）。两本日记：which="notebook"（日常记录）或 which="privy"（私密）。分页参数三选一即可：offset（字节偏移，来自上次返回的 nextOffset，最精确）、afterLine（从第 N 行开始，1-based 行号）、都不给就从头读。maxLines/maxBytes 可以调小单页大小（上限 500 行 / 64KB），单行本身超长时整行返回并置 overlongLine=true。返回里 hasMore 表示后面还有、nextOffset 原样传给下一次调用即可接着读；afterLine 超过文件总行数时不会回落第一页，而是返回空页（text 为空、lineCount=0、startLine=总行数+1、afterLineBeyondEnd=true），用它探「有没有新内容」是安全的；sha256 是全文快照，edit/delete 时可以带上做乐观锁。${DIARY_PRIVACY_NOTE}`,
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      which: z.enum(['notebook', 'privy']).describe('读哪一本：notebook = 日常记录，privy = 私密日记'),
      offset: z.number().int().nonnegative().optional().describe('字节偏移，直接传上次返回的 nextOffset；与 afterLine 二选一'),
      afterLine: z.number().int().positive().optional().describe('从第几行开始读（1-based）；与 offset 二选一'),
      maxLines: z.number().int().positive().optional().describe('本页最多多少行（上限 500），默认 500'),
      maxBytes: z.number().int().positive().optional().describe('本页最多多少字节（上限 65536），默认 65536')
    },
    async ({ key, token, which, offset, afterLine, maxLines, maxBytes }) => {
      try {
        const payload = { key, which };
        if (offset !== undefined) payload.offset = offset;
        if (afterLine !== undefined) payload.afterLine = afterLine;
        if (maxLines !== undefined) payload.maxLines = maxLines;
        if (maxBytes !== undefined) payload.maxBytes = maxBytes;
        const data = await agentApi('/api/socialV2/diary/read', {
          method: 'POST',
          body: JSON.stringify(payload),
          headers: { 'x-agent-token': token }
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `读取日记失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  register(
    'qq_diary_search',
    `按关键词搜索鱼缸日记或历史归档记忆（只读，不计入每日写入额度）。聊到过去某件事、某个人或某条旧回忆时，优先用它直接搜出相关片段和行号，比从头翻读更省上下文。which 可选 notebook（默认，含历史归档）、privy 或 both。${DIARY_PRIVACY_NOTE}`,
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      query: z.string().describe('搜索关键词（多个词可用空格分隔）'),
      which: z.enum(['notebook', 'privy', 'both']).optional().describe('搜索哪一本，默认 notebook'),
      matchAll: z.boolean().optional().describe('是否要求同时包含所有关键词（默认 false，命中任一词即可）'),
      limit: z.number().int().positive().optional().describe('最多返回几条匹配（默认 8，上限 20）'),
      contextLines: z.number().int().nonnegative().optional().describe('每条匹配附带前后几行上下文（默认 1，上限 3）')
    },
    async ({ key, token, query, which, matchAll, limit, contextLines }) => {
      try {
        const payload = { key, query };
        if (which !== undefined) payload.which = which;
        if (matchAll !== undefined) payload.matchAll = matchAll;
        if (limit !== undefined) payload.limit = limit;
        if (contextLines !== undefined) payload.contextLines = contextLines;
        const data = await agentApi('/api/socialV2/diary/search', {
          method: 'POST',
          body: JSON.stringify(payload),
          headers: { 'x-agent-token': token }
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `搜索日记失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  register(
    'qq_diary_write',
    `写入鱼缸日记（整篇覆盖或追加）。which="notebook" 或 "privy"。mode="overwrite" 整篇替换（会先备份旧版本）、mode="append" 追加到末尾（不备份，自动补行尾换行）。文件不存在会自动创建。限额（默认值，可在控制台调整）：单次 1MB、单文件 10MB、每本每北京自然日 10 次写入（append 也算一次）；超限直接拒绝且**不会部分写入**。返回里有 sha256 和 lineCount，可留给后续 edit/delete 做乐观锁。${DIARY_PRIVACY_NOTE}`,
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      which: z.enum(['notebook', 'privy']).describe('写哪一本：notebook = 日常记录，privy = 私密日记'),
      text: z.string().describe('要写入的正文（整篇替换时的完整内容，追加时是要追加的那段）'),
      mode: z.enum(['overwrite', 'append']).optional().describe('overwrite = 整篇替换（默认，先备份）；append = 追加到末尾')
    },
    async ({ key, token, which, text, mode }) => {
      try {
        const payload = { key, which, text };
        if (mode !== undefined) payload.mode = mode;
        const data = await agentApi('/api/socialV2/diary/write', {
          method: 'POST',
          body: JSON.stringify(payload),
          headers: { 'x-agent-token': token }
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `写入日记失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  register(
    'qq_diary_edit',
    `精细编辑鱼缸日记（改一处，不是整篇覆盖）。which="notebook" 或 "privy"。两种模式**二选一**：
① 内容模式（最常用）：给 oldText + newText，把 oldText 换成 newText；oldText 在文件里出现多次会报 ambiguous-match，这时加 replaceAll=true 全换；newText 传空字符串等于删除这段。不做正则。
② 行号模式：op="replaceLines" 配 start/end（1-based，闭区间）+ text；op="insertBefore"/"insertAfter" 配 line + text；op="deleteLines" 配 start/end。
可以给 sha256（来自 read/write/edit 的返回）做乐观锁：文件在此期间被改过就报 stale-snapshot，要求重新读取。会先备份旧版本。${DIARY_PRIVACY_NOTE}`,
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      which: z.enum(['notebook', 'privy']).describe('改哪一本：notebook = 日常记录，privy = 私密日记'),
      sha256: z.string().optional().describe('可选乐观锁：带上 read/write 返回的 sha256，文件被改过就拒绝并报 stale-snapshot'),
      oldText: z.string().optional().describe('内容模式：要被替换的原文（必须精确匹配、非空）。与 op 行号模式二选一'),
      newText: z.string().optional().describe('内容模式：替换成的新文本；传空字符串 = 删除这段'),
      replaceAll: z.boolean().optional().describe('内容模式：oldText 出现多次时是否全部替换（默认 false，多次会报 ambiguous-match）'),
      op: z.enum(['replaceLines', 'insertBefore', 'insertAfter', 'deleteLines', 'replaceText']).optional().describe('行号模式的编辑类型；日常替换请直接用 oldText/newText，不要传 op'),
      start: z.number().int().positive().optional().describe('行号模式：起始行（1-based，闭区间），配 replaceLines / deleteLines'),
      end: z.number().int().positive().optional().describe('行号模式：结束行（1-based，闭区间，含该行），配 replaceLines / deleteLines'),
      line: z.number().int().positive().optional().describe('行号模式：目标行（1-based），配 insertBefore / insertAfter'),
      text: z.string().optional().describe('行号模式：替换或插入的正文（deleteLines 不需要）')
    },
    async ({ key, token, which, sha256, oldText, newText, replaceAll, op, start, end, line, text }) => {
      try {
        const payload = { key, which };
        if (sha256 !== undefined && sha256 !== null) payload.sha256 = sha256;
        if (op !== undefined) payload.op = op;
        if (oldText !== undefined) payload.oldText = oldText;
        if (newText !== undefined) payload.newText = newText;
        if (replaceAll !== undefined) payload.replaceAll = replaceAll;
        if (start !== undefined) payload.start = start;
        if (end !== undefined) payload.end = end;
        if (line !== undefined) payload.line = line;
        if (text !== undefined && text !== null) payload.text = text;
        const data = await agentApi('/api/socialV2/diary/edit', {
          method: 'POST',
          body: JSON.stringify(payload),
          headers: { 'x-agent-token': token }
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `编辑日记失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );

  register(
    'qq_diary_delete',
    `清空一本鱼缸日记（软删除：正文清空，文件保留为空，不删文件本身）。which="notebook" 或 "privy"。可选传 sha256 做乐观锁 —— 只有当前内容和这个快照一致时才清空，避免误删用户刚写的东西。算一次写入额度，清空前会自动留一份备份（正文本来就是空的话没有内容可备份）。工具面没有 restore 工具，但这份备份可以在控制台「鱼缸日记」的备份列表里恢复回原文件；对用户说明时按这个事实讲，别承诺找不回来。执行前先跟用户确认。${DIARY_PRIVACY_NOTE}`,
    {
      key: z.string().describe('会话 key，格式 group:群号 或 private:QQ号'),
      token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
      which: z.enum(['notebook', 'privy']).describe('清空哪一本：notebook = 日常记录，privy = 私密日记'),
      sha256: z.string().optional().describe('可选乐观锁：只有当前内容 sha256 与此一致才清空（不一致报 stale-snapshot）')
    },
    async ({ key, token, which, sha256 }) => {
      try {
        const payload = { key, which };
        if (sha256 !== undefined && sha256 !== null) payload.sha256 = sha256;
        const data = await agentApi('/api/socialV2/diary/delete', {
          method: 'POST',
          body: JSON.stringify(payload),
          headers: { 'x-agent-token': token }
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
      } catch (error) {
        return { content: [{ type: 'text', text: `清空日记失败：${error?.message ?? error}` }], isError: true };
      }
    }
  );


  return registered;
}
