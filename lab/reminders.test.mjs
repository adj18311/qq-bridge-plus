import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  manifest,
  create,
  parseDueTime,
  computeNextDueAt,
  createReminder,
  listReminders,
  cancelReminders,
  createReminderService,
} from '../Selectable/Reminders/index.mjs';
import {
  WEB_SEARCH_TOOL_NAMES,
  REMINDERS_TOOL_NAMES,
} from '../plugins/qq-agent-presets/qq-tool-restrict.mjs';

function makeTempHost(cfg = { allowedGroups: ['123456'], allowedPrivateUsers: ['10001'], ownerQQ: '10001' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qbp-reminders-test-'));
  const configFile = path.join(dir, 'config.json');
  const stateDir = path.join(dir, 'state');
  fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2), 'utf8');
  return {
    dir,
    hostPaths: { projectRoot: dir, basicRoot: dir, configFile, stateDir },
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('parseDueTime supports delayMinutes, Beijing HH:MM, YYYY-MM-DD HH:MM, and rejects invalid/past times', () => {
  const now = Date.parse('2027-01-10T02:00:00Z');

  const r1 = parseDueTime({ delayMinutes: 30 }, now);
  assert.equal(r1.ok, true);
  assert.equal(r1.dueAt, now + 30 * 60 * 1000);

  const r2 = parseDueTime({ triggerAt: '20:30' }, now);
  assert.equal(r2.ok, true);
  assert.equal(r2.dueAt, Date.parse('2027-01-10T12:30:00Z'));

  const r3 = parseDueTime({ triggerAt: '09:00' }, now);
  assert.equal(r3.ok, true);
  assert.equal(r3.dueAt, Date.parse('2027-01-11T01:00:00Z'));

  const r4 = parseDueTime({ triggerAt: '2027-02-01 08:15' }, now);
  assert.equal(r4.ok, true);
  assert.equal(r4.dueAt, Date.parse('2027-02-01T00:15:00Z'));

  assert.equal(parseDueTime({ triggerAt: '2027-01-09 10:00' }, now).ok, false);
  assert.equal(parseDueTime({ triggerAt: '2027-02-30 10:00' }, now).ok, false);
});

test('computeNextDueAt handles weekdays skip, monthly anchor clamping, and leap-year yearly clamping', () => {
  const fri = Date.parse('2027-01-08T01:00:00Z');
  assert.equal(computeNextDueAt(fri, 'weekdays', fri), Date.parse('2027-01-11T01:00:00Z'));

  const jan31 = Date.parse('2027-01-31T01:00:00Z');
  const feb28 = computeNextDueAt(jan31, 'monthly', jan31, { anchorDay: 31 });
  assert.equal(feb28, Date.parse('2027-02-28T01:00:00Z'));
  const mar31 = computeNextDueAt(feb28, 'monthly', feb28, { anchorDay: 31 });
  assert.equal(mar31, Date.parse('2027-03-31T01:00:00Z'));

  const leap2028 = Date.parse('2028-02-29T01:00:00Z');
  assert.equal(computeNextDueAt(leap2028, 'yearly', leap2028, { anchorMonth: 2, anchorDay: 29 }), Date.parse('2029-02-28T01:00:00Z'));
});

test('createReminder, listReminders, cancelReminders enforce whitelist and persist atomically', () => {
  const { hostPaths, cleanup } = makeTempHost();
  try {
    const now = Date.parse('2027-01-10T02:00:00Z');
    assert.equal(createReminder(hostPaths, { key: 'group:999999', content: 'test', delayMinutes: 10 }, { nowMs: now }).ok, false);

    const created = createReminder(hostPaths, {
      key: 'group:123456',
      content: '喝水休息',
      delayMinutes: 15,
      repeat: 'daily',
      mentionUserId: '10001',
    }, { nowMs: now });
    assert.equal(created.ok, true);
    assert.equal(created.reminder.mentionUserId, '10001');

    const listed = listReminders(hostPaths, { key: 'group:123456', nowMs: now });
    assert.equal(listed.count, 1);
    assert.equal(listed.reminders[0].content, '喝水休息');

    const cancelled = cancelReminders(hostPaths, { key: 'group:123456', keyword: '喝水' });
    assert.equal(cancelled.ok, true);
    assert.equal(cancelled.cancelledCount, 1);

    assert.equal(listReminders(hostPaths, { key: 'group:123456', nowMs: now }).count, 0);
  } finally {
    cleanup();
  }
});

test('service.tick fires due reminders once, advances recurring reminders, and marks one-shot as fired', async () => {
  const { hostPaths, cleanup } = makeTempHost();
  try {
    const now = Date.parse('2027-01-10T02:00:00Z');
    createReminder(hostPaths, { key: 'group:123456', content: '单次任务', delayMinutes: 1 }, { nowMs: now });
    createReminder(hostPaths, { key: 'private:10001', content: '每日打卡', delayMinutes: 1, repeat: 'daily' }, { nowMs: now });

    const sent = [];
    const svc = createReminderService({
      hostPaths,
      log: () => {},
      sendReminder: async (_cfg, item) => {
        sent.push(item);
        return 42;
      },
    });

    await svc.tick(now + 2 * 60 * 1000);
    assert.equal(sent.length, 2);

    const pending = listReminders(hostPaths, { nowMs: now + 2 * 60 * 1000 });
    assert.equal(pending.count, 1);
    assert.equal(pending.reminders[0].content, '每日打卡');
    assert.equal(pending.reminders[0].firedCount, 1);
  } finally {
    cleanup();
  }
});

test('module create(ctx) registers prompts/routes cleanly and qq-tool-restrict exports intact allowlists', async () => {
  assert.deepEqual([...WEB_SEARCH_TOOL_NAMES], ['web_fetch', 'web_search']);
  assert.deepEqual([...REMINDERS_TOOL_NAMES], ['qq_reminder_set', 'qq_reminder_list', 'qq_reminder_cancel']);
  assert.equal(manifest.id, 'reminders');

  const { hostPaths, cleanup } = makeTempHost();
  try {
    const prompts = [];
    const routes = [];
    const mod = create({
      hostPaths,
      log: () => {},
      staging: {
        prompts: (p) => prompts.push(p),
        routes: (r) => routes.push(r),
      },
    });
    await mod.start();
    assert.equal(prompts.length, 2);
    assert.equal(routes.length, 1);
    assert.equal(routes[0].prefix, '/api/reminders/');
    await mod.stop();
  } finally {
    cleanup();
  }
});
