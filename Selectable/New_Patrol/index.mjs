import manifest from './manifest.json' with { type: 'json' };

export { manifest };

const PLATFORMS = Object.freeze(['tieba', 'xiaoheihe']);

/**
 * Own the existing scheduler's handle, not the shared host session or platform policy.
 * Registry publication has no timer side effects. A ready host explicitly starts
 * opportunities after publication and the registry owns stop().
 */
/**
 * @param {object} context.services.newPatrol 宿主调度能力：createScheduler、isEnabled、
 *   isPlatformAvailable、getAvailability、dispatchOpportunity；可选 clock、random、
 *   initialNextAt、onPlan、onEvent 透传给调度器。缺必需函数时同步抛 TypeError。
 * @returns {{startOpportunity: Function, stop: Function, snapshot: Function}}
 *   startOpportunity 在宿主启用且至少一个平台可用时启动，启动异常会先停止再抛出；
 *   stop 停止已启动调度器，snapshot 返回调度器快照或 null。宿主负责提供平台策略与会话。
 */
export function create({ services } = {}) {
  const host = services?.newPatrol;
  for (const key of ['createScheduler', 'isEnabled', 'isPlatformAvailable', 'getAvailability', 'dispatchOpportunity']) {
    if (typeof host?.[key] !== 'function') throw new TypeError('new-patrol: missing host capability ' + key);
  }

  let scheduler = null;
  let active = false;
  const canSchedule = platform => host.isEnabled() === true && host.isPlatformAvailable(platform) === true;

  function startOpportunity() {
    if (active) return;
    if (!PLATFORMS.some(canSchedule)) return;
    // Reuse the handle after stop: the existing scheduler owns the unfinished
    // opportunity lease even when its pending timers have been cancelled.
    scheduler ??= host.createScheduler({
      clock: host.clock,
      random: host.random,
      initialNextAt: host.initialNextAt,
      isPlatformEnabled: canSchedule,
      getAvailability: () => host.getAvailability(),
      run: opportunity => host.dispatchOpportunity(opportunity),
      onPlan: typeof host.onPlan === 'function' ? plan => host.onPlan(plan) : undefined,
      onEvent: typeof host.onEvent === 'function' ? event => host.onEvent(event) : undefined,
    });
    active = true;
    try {
      scheduler.start();
    } catch (error) {
      stop();
      throw error;
    }
  }

  function stop() {
    if (!active) return;
    active = false;
    scheduler.stop();
  }

  const snapshot = () => scheduler?.snapshot?.() ?? null;
  return Object.freeze({ startOpportunity, stop, snapshot });
}
