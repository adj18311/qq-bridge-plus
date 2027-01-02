import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDiaryRoutes } from '../Selectable/Diary/src/routes.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeHarness({ readEnabled = true, diaryEnabled = true, files = {} } = {}) {
  const store = {
    read(which, { offset = 0 } = {}) {
      if (offset > 0) return { text: '', hasMore: false, nextOffset: offset };
      return { text: String(files[which] ?? ''), hasMore: false, nextOffset: 0 };
    }
  };
  const service = {
    readConfig: () => ({ config: { enabled: diaryEnabled, tools: { read: readEnabled } } }),
    buildStore: () => store,
    diaryWhichOf: (w) => {
      if (w === 'privy') return 'privy';
      if (w === 'notebook' || !w) return 'notebook';
      throw Object.assign(new Error('invalid which'), { code: 'bad-which', statusCode: 400 });
    }
  };
  const services = {
    agentTokenOk: (_k, tok) => tok === 'tok-ok',
    v2SessionAllowed: () => true,
    v2ToolEnabled: () => true,
    isConsoleAdminRequestV2: () => false
  };
  const routes = createDiaryRoutes({ service, services });
  async function post(pathname, body, token = 'tok-ok') {
    let result = null;
    const req = { method: 'POST', headers: token ? { 'x-agent-token': token } : {} };
    const url = new URL(`http://127.0.0.1${pathname}`);
    await routes.handleAgent(req, {}, url, {
      readBody: async () => body,
      sendJson: (payload, status = 200) => { result = { status, body: payload }; }
    });
    return result;
  }
  return { post };
}

test('qq_diary_search is registered in Diary tools and preset whitelists', () => {
  const toolsSrc = fs.readFileSync(path.join(REPO_ROOT, 'Selectable', 'Diary', 'tools.mjs'), 'utf8');
  assert.match(toolsSrc, /'qq_diary_search'/);
  for (const rel of [
    'Basic/plugins/qq-agent-presets/qq-tool-restrict.mjs',
    'plugins/qq-agent-presets/qq-tool-restrict.mjs'
  ]) {
    const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    const matches = src.match(/'qq_diary_search'/g) || [];
    assert.equal(matches.length, 2, `${rel} should include qq_diary_search in both allowlists`);
  }
});

test('POST /api/socialV2/diary/search returns matching snippets with line numbers and context', async () => {
  const { post } = makeHarness({
    files: {
      notebook: [
        '2026-12-01 今天去喝了热可可',
        '2026-12-02 群里聊到了周末计划',
        '2026-12-03 晚上一起打了游戏',
        '2026-12-04 又聊到热可可和蛋糕'
      ].join('\n'),
      privy: '私密记录：今天写了一段悄悄话'
    }
  });

  const res = await post('/api/socialV2/diary/search', {
    key: 'private:10001',
    query: '热可可',
    contextLines: 1
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.count, 2);
  assert.equal(res.body.hits[0].which, 'notebook');
  assert.equal(res.body.hits[0].line, 1);
  assert.match(res.body.hits[0].snippet, /热可可/);
  assert.equal(res.body.hits[1].line, 4);
});

test('POST /api/socialV2/diary/search supports matchAll and which=both', async () => {
  const { post } = makeHarness({
    files: {
      notebook: '苹果 香蕉\n只有苹果',
      privy: '私密 苹果 香蕉'
    }
  });

  const res = await post('/api/socialV2/diary/search', {
    key: 'private:10001',
    query: '苹果 香蕉',
    which: 'both',
    matchAll: true,
    contextLines: 0
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.count, 2);
  assert.deepEqual(res.body.hits.map((h) => h.which), ['notebook', 'privy']);
});

test('POST /api/socialV2/diary/search rejects empty query and respects read gate', async () => {
  const h1 = makeHarness({ files: { notebook: 'hello' } });
  const bad = await h1.post('/api/socialV2/diary/search', { key: 'private:10001', query: '   ' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'bad-query');

  const h2 = makeHarness({ readEnabled: false, files: { notebook: 'hello' } });
  const denied = await h2.post('/api/socialV2/diary/search', { key: 'private:10001', query: 'hello' });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, 'diary-disabled');
});
