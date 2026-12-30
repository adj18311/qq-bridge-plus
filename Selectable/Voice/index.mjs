import path from 'node:path';
import { fileURLToPath } from 'node:url';
import manifest from './manifest.json' with { type: 'json' };

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const CONSOLE_DIR = path.join(MODULE_DIR, 'console');

export const CONSOLE_COLUMN = Object.freeze({
  id: 'voice',
  title: '语音',
  note: '云端TTS',
  icon: '声',
  subtitle: '云端实时语音、火山凭据、费用统计与触发白名单。',
  description: '管理语音总开关、火山 AppID/密钥、每日合成字数与费用统计、按群/按人语音触发白名单，以及试听与实发测试。',
  sectionId: 'section-voice'
});

export { manifest };

export function create(ctx = {}) {
  const staging = ctx.staging;
  return {
    async start() {
      if (staging && typeof staging.console === 'function') {
        staging.console({
          column: CONSOLE_COLUMN,
          sectionId: CONSOLE_COLUMN.sectionId,
          assets: [
            { path: 'section.html', file: path.join(CONSOLE_DIR, 'section.html'), type: 'text/html; charset=utf-8' },
            { path: 'panel.js', file: path.join(CONSOLE_DIR, 'panel.js'), type: 'text/javascript; charset=utf-8' }
          ],
          endpoints: [
            '/api/voice/tts/status',
            '/api/voice/tts/config',
            '/api/voice/tts/volcano',
            '/api/voice/tts/voices',
            '/api/voice/tts/usage/reset',
            '/api/voice/tts/start',
            '/api/voice/tts/restart',
            '/api/voice/tts/preview',
            '/api/voice/send'
          ]
        });
      }
    },
    async stop() {}
  };
}
