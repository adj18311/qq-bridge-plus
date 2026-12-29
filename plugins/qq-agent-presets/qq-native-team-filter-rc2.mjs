// Native Team adapter for the Desktop and Web builds allowed by scripts/dsh-021-team-patch.mjs.
import z from '@deepseek-ai/schemastery';
import { qqFilteredRc2TeamContext } from './qq-team-tools-context.mjs';

export const name = 'qq-native-team-filter';
const nativeServices = ['agentTeams', 'subagents', 'tools', 'systemPrompt', 'agents'];
export const inject = ['loader', ...nativeServices, 'agentPresets', 'sessionProjections'];
export const Config = z.object({});

export async function apply(ctx, config = {}) {
  if (!config || typeof config !== 'object' || Array.isArray(config) || Object.keys(config).length) {
    throw new Error('qq-native-team-filter RC2 requires empty config; recheck the managed Team fragment');
  }
  const required = {
    loader: ['import'], agents: ['list', 'get'], agentTeams: ['isEnabled', 'createTask', 'getTask', 'updateTask', 'listTasks'],
    subagents: ['rootOf', 'resolveName'], tools: ['include', 'guard'], systemPrompt: ['section', 'getSectionOrder'],
    agentPresets: ['presetForSession'], sessionProjections: [],
  };
  for (const [service, methods] of Object.entries(required)) {
    if (!ctx[service] || methods.some((method) => typeof ctx[service][method] !== 'function')) {
      throw new Error('qq-native-team-filter RC2 missing or incompatible service: ' + service);
    }
  }
  const namespace = await ctx.loader.import('@deepseek-ai/dsh-tool-agent-team');
  const native = namespace?.default ?? namespace;
  if (native?.name !== 'tool-agent-team' || typeof native.apply !== 'function'
      || !Array.isArray(native.inject) || native.inject.length !== nativeServices.length
      || !nativeServices.every((key) => native.inject.includes(key))) {
    throw new Error('qq-native-team-filter RC2 incompatible @deepseek-ai/dsh-tool-agent-team');
  }
  return native.apply(qqFilteredRc2TeamContext(ctx), {});
}
