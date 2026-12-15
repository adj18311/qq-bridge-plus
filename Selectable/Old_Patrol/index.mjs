import { fileURLToPath } from 'node:url';
import manifest from './manifest.json' with { type: 'json' };
export { manifest };

// This chat-turn trigger is guidance published by the registry. It owns no
// transport, timer, authentication, or platform policy.
/**
 * @param {object} context.staging 宿主暂存区，start 时须提供 prompts 注册函数。
 * @returns {{start: Function}} start 登记清单所声明的提示片段；登记失败异常向调用方传播。
 * 此入口不拥有定时器、传输或平台权限，不提供独立后台巡逻任务。
 */
export function create({ staging }) {
  return {
    start() {
      const [fragment] = manifest.promptFragments;
      staging.prompts({
        heading: manifest.promptHeadings[0],
        presets: fragment.presets,
        fragmentPath: fileURLToPath(new URL(fragment.path, import.meta.url)),
      });
    },
  };
}
