export function wrapTiebaCreate(moduleCreate, { moduleNamespace, validateTiebaApi } = {}) {
  if (typeof moduleCreate !== 'function') throw new TypeError('tieba: create() 必须是函数');
  return (context) => {
    const api = Reflect.apply(moduleCreate, moduleNamespace, [context]);
    if (api === null || typeof api !== 'object') throw new Error('tieba: create() 未返回模块 API 对象');
    const descriptors = Object.getOwnPropertyDescriptors(api);
    const originalStart = api.start;
    if (typeof originalStart !== 'function') throw new Error('tieba: 模块 API 缺少 start()');
    const wrappedApi = Object.create(Object.getPrototypeOf(api), descriptors);
    Object.defineProperty(wrappedApi, 'start', {
      configurable: true,
      enumerable: descriptors.start?.enumerable ?? true,
      writable: true,
      value: async function (...args) {
        const result = await Reflect.apply(originalStart, api, args);
        const hook = api.patrolHook;
        if (hook === null || typeof hook !== 'object' || typeof hook.markPatrolSpoke !== 'function') {
          throw new Error('tieba: patrolHook 缺失或 markPatrolSpoke 不可用');
        }
        if (typeof validateTiebaApi === 'function') validateTiebaApi(api, hook);
        return result;
      }
    });
    return wrappedApi;
  };
}
