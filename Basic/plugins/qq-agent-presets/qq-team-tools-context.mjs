// Native 0.2.1 Team tools are scope-local, so tools.restrict() cannot hide them.
// Filter only the installation observers, leaving the actual Team service intact.
const QQ_PRESETS = new Set(['qq-chat', 'qq-chat-v2']);

export function qqFilteredTeamContext(ctx) {
  const isQqAgent = (agent) => {
    const preset = ctx.sessionProjections?.stateOf?.(agent.session, 'agentPreset')
      ?? agent.session?.header?.agentPreset;
    return QQ_PRESETS.has(preset);
  };
  const agents = new Proxy(ctx.agents, {
    get(target, key) {
      if (key === 'list') return (...args) => target.list(...args).filter((agent) => !isQqAgent(agent));
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return new Proxy(ctx, {
    get(target, key) {
      if (key === 'agents') return agents;
      if (key === 'on') return (event, listener, ...options) => target.on(event,
        event === 'agent/created'
          ? (...args) => { if (!isQqAgent(args[0].agent)) return listener(...args); }
          : listener, ...options);
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

// RC2 delegates every visibility decision, including team:policy and
// subagent/start, to agentTeams.isEnabled(). Keep the native registry, sync
// listeners and service intact; narrow only this plugin's view of the service.
export function qqFilteredRc2TeamContext(ctx) {
  const nonQq = (agent) => {
    if (!agent?.session) return false;
    const preset = ctx.agentPresets.presetForSession(agent.session);
    // null is a valid unselected ordinary Session. Missing state is not.
    return preset === null || (typeof preset === 'string' && preset !== '' && !QQ_PRESETS.has(preset));
  };
  const permitted = (agent) => {
    try {
      if (!nonQq(agent)) return false;
      const root = ctx.subagents.rootOf(agent);
      return root === agent || nonQq(root);
    } catch {
      // Includes detached descendants without a live root and projection errors.
      return false;
    }
  };
  const names = new Set(['team_task_create', 'team_task_list', 'team_task_get', 'team_task_update']);
  ctx.tools.guard((exec) => {
    if (names.has(exec.name) && !permitted(exec.agent)) return 'QQ Team tools unavailable for this session';
  });
  const agentTeams = new Proxy(ctx.agentTeams, {
    get(target, key) {
      if (key === 'isEnabled') return (agent) => permitted(agent) && target.isEnabled(agent);
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return new Proxy(ctx, {
    get(target, key) {
      if (key === 'agentTeams') return agentTeams;
      if (key === 'on') return (event, listener, ...options) => {
        if (event !== 'session/event') return target.on(event, listener, ...options);
        // RC2's own listener rebuilds all per-agent sets on a mode change.
        // On a preset change request the same local refresh, never emit or
        // persist a mode event, and never change the shared Team setting.
        return target.on(event, (session, record, ...rest) => listener(session,
          record?.type === 'agent-preset/selected' ? { type: 'team/mode' } : record, ...rest), ...options);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
