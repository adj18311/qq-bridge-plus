import { z } from 'zod';
import { createReminder, listReminders, cancelReminders } from './store.mjs';

export const REMINDERS_TOOL_NAMES = Object.freeze([
  'qq_reminder_set',
  'qq_reminder_list',
  'qq_reminder_cancel',
]);

export async function registerTools({ hostPaths, registerTool } = {}) {
  if (typeof registerTool !== 'function') return;

  registerTool(
    'qq_reminder_set',
    '为当前 QQ 群或私聊设定持久化定时提醒（闹钟/日程记事/按日周月年循环）。到点后会自动往对应会话发送提醒消息；群聊传入 mentionUserId 时会自动 @ 对方。支持相对时间 delayMinutes 或北京时间 triggerAt，支持 none/daily/weekly/weekdays/monthly/yearly 重复。',
    {
      key: z.string().min(1).describe('当前会话 key，如 group:123456789 或 private:10001'),
      content: z.string().min(1).max(300).describe('到点要提醒的具体内容'),
      delayMinutes: z.number().positive().optional().describe('可选：多少分钟后提醒（如 30 表示 30 分钟后，0.5 表示 30 秒后）。与 triggerAt 二选一'),
      triggerAt: z.string().optional().describe('可选：北京时间，支持 "YYYY-MM-DD HH:MM" 或 "HH:MM"（如 "2027-01-01 10:00" 或 "21:30"）。与 delayMinutes 二选一'),
      repeat: z.enum(['none', 'daily', 'weekly', 'weekdays', 'monthly', 'yearly']).optional().describe('可选重复频率：none（单次，默认）/ daily（每天）/ weekly（每周）/ weekdays（工作日）/ monthly（每月固定日期）/ yearly（每年固定月日）'),
      mentionUserId: z.string().optional().describe('可选（群聊推荐）：要 @ 的群友 QQ 号，到点自动 @ 对方'),
      mentionName: z.string().optional().describe('可选：被提醒人昵称备注'),
    },
    async (args) => {
      const res = createReminder(hostPaths, args);
      if (!res.ok) {
        return { isError: true, content: [{ type: 'text', text: `设定提醒失败：${res.error}` }] };
      }
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
  );

  registerTool(
    'qq_reminder_list',
    '查看当前 QQ 群或私聊已设定的定时提醒列表（支持单次及按日/周/月/年重复）。',
    {
      key: z.string().min(1).describe('当前会话 key，如 group:123456789 或 private:10001'),
      includeFired: z.boolean().optional().describe('是否包含已触发/已取消的历史记录（默认 false，仅看待触发）'),
    },
    async ({ key, includeFired }) => {
      const res = listReminders(hostPaths, { key, includeFired: includeFired === true });
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
  );

  registerTool(
    'qq_reminder_cancel',
    '取消当前 QQ 群或私聊中待触发的定时提醒（可按提醒 id 或内容关键词匹配）。',
    {
      key: z.string().min(1).describe('当前会话 key，如 group:123456789 或 private:10001'),
      id: z.string().optional().describe('要取消的提醒 ID（如 rem_a1b2c3d4）'),
      keyword: z.string().optional().describe('按提醒内容关键词模糊匹配取消'),
    },
    async ({ key, id, keyword }) => {
      const res = cancelReminders(hostPaths, { key, id, keyword });
      if (!res.ok) {
        return { isError: true, content: [{ type: 'text', text: `取消提醒失败：${res.error}` }] };
      }
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
    }
  );
}
