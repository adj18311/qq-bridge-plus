import {
  loadBridgeConfig,
  loadStore,
  saveStore,
  computeNextDueAt,
  formatBeijingTime,
} from './store.mjs';

const REPEAT_LABELS = {
  daily: '每天重复',
  weekly: '每周重复',
  weekdays: '工作日重复',
  monthly: '每月重复',
  yearly: '每年重复',
};

export async function sendOneBotReminder(bridgeCfg, item, { fetchImpl = fetch } = {}) {
  const sl = bridgeCfg?.snowluma || {};
  const httpUrl = String(sl.httpUrl || 'http://127.0.0.1:13200').replace(/\/+$/, '');
  const token = String(sl.accessToken || '');
  const repeatNote = item.repeat && item.repeat !== 'none'
    ? `\n（${REPEAT_LABELS[item.repeat] || item.repeat}，下次：${formatBeijingTime(item.dueAt)}）`
    : '';
  const bodyText = `⏰ 提醒时间到啦！\n内容：${item.content}${repeatNote}`;

  const action = item.kind === 'private' ? 'send_private_msg' : 'send_group_msg';
  let message;
  if (item.kind === 'group' && item.mentionUserId) {
    message = [
      { type: 'at', data: { qq: String(item.mentionUserId) } },
      { type: 'text', data: { text: ` ${bodyText}` } },
    ];
  } else {
    message = bodyText;
  }

  const payload = item.kind === 'private'
    ? { user_id: Number(item.targetId), message }
    : { group_id: Number(item.targetId), message };

  const res = await fetchImpl(`${httpUrl}/${action}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.status !== 'ok' || (data.retcode !== 0 && data.retcode != null)) {
    throw new Error(`OneBot ${action} 失败: ${data.wording || data.retcode || res.status}`);
  }
  return data.data?.message_id ?? null;
}

export function createReminderService({ hostPaths, rootDir, log = console.log, pollIntervalMs = 10 * 1000, sendReminder = sendOneBotReminder }) {
  const pathCtx = hostPaths || rootDir;
  let timer = null;
  let ticking = false;

  async function tick(nowMs = Date.now()) {
    if (ticking) return;
    ticking = true;
    try {
      const store = loadStore(pathCtx);
      const dueItems = store.items.filter((i) => i.status === 'pending' && Number(i.dueAt) <= nowMs);
      if (!dueItems.length) return;

      // 先落盘推进状态再发送，避免进程重启导致同一提醒重复推送
      const toSend = [];
      for (const item of dueItems) {
        item.firedCount = (item.firedCount || 0) + 1;
        item.lastFiredAt = nowMs;
        const nextDue = computeNextDueAt(item.dueAt, item.repeat, nowMs, {
          anchorMonth: item.anchorMonth,
          anchorDay: item.anchorDay,
        });
        if (nextDue) {
          item.dueAt = nextDue;
        } else {
          item.status = 'fired';
        }
        toSend.push({ ...item });
      }
      saveStore(pathCtx, store);

      const bridgeCfg = loadBridgeConfig(pathCtx);
      for (const item of toSend) {
        try {
          const msgId = await sendReminder(bridgeCfg, item);
          log(`[reminders] 已推送提醒 ${item.id} -> ${item.key} (mention=${item.mentionUserId || 'none'}, msgId=${msgId}, repeat=${item.repeat})`);
        } catch (e) {
          log(`[reminders] 推送提醒 ${item.id} -> ${item.key} 失败：${e?.message || e}`);
        }
      }
    } catch (e) {
      log(`[reminders] 轮询异常：${e?.message || e}`);
    } finally {
      ticking = false;
    }
  }

  return {
    tick,
    start() {
      if (timer) return;
      timer = setInterval(() => { tick(); }, pollIntervalMs);
      if (typeof timer.unref === 'function') timer.unref();
      tick();
      log(`[reminders] 定时提醒调度器已启动（${Math.round(pollIntervalMs / 1000)}s 轮询）`);
    },
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      log('[reminders] 定时提醒调度器已停止');
    },
  };
}
