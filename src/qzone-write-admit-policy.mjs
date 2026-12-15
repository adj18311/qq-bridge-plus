// QZone 写入口纯策略；不依赖 permit IPC。

function isPlainRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function ownData(target, key) {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

// ── 写入口开关（C7）────────────────────────────────────────────────────────────────────────
/** `qzone.writeAdmit` 允许的键：只有 `enabled`，多一个都算配置错误。 */
export const QZONE_WRITE_ADMIT_KEYS = Object.freeze(['enabled']);

/**
 * 解读 `cfg.qzone.writeAdmit`。
 *
 * **生产默认关闭**：不写这个键就是关闭，写动作继续 403 write-channel-not-wired（与 C1 一致）。
 * 只有显式 `enabled: true` 才打开写入口。非布尔值一律按关闭处理并给出 reason（不做真值强转：
 * `"false"` / `1` 这种"看起来像开"的值不能被当成开）。
 *
 * @param {unknown} qzone 整个 `cfg.qzone`。
 * @returns {{enabled: boolean, reason?: string}}
 */
export function readQzoneWriteAdmitConfig(qzone) {
  const section = isPlainRecord(qzone) ? ownData(qzone, 'writeAdmit') : undefined;
  if (section === undefined || section === null) return { enabled: false, reason: 'not-configured' };
  if (!isPlainRecord(section)) return { enabled: false, reason: 'invalid-section' };
  for (const key of Reflect.ownKeys(section)) {
    if (typeof key !== 'string' || QZONE_WRITE_ADMIT_KEYS.includes(key) === false) {
      return { enabled: false, reason: 'unknown-field' };
    }
  }
  const enabled = ownData(section, 'enabled');
  if (typeof enabled !== 'boolean') return { enabled: false, reason: 'enabled-not-boolean' };
  return enabled === true ? { enabled: true } : { enabled: false, reason: 'disabled' };
}

/**
 * OneBot 平台 action → 业务 action（`qzone-onebot-write-contract.mjs` 的 FIELDS 键）。
 *
 * 为什么需要它：批准快照里记的是业务 action（publish/comment/reply/like），而端点收到的
 * 是平台 action（send_qzone_msg/comment_qzone/like_qzone）。两者必须能对上，否则
 * 「用 comment 的许可去 reply」这类错配就无从检查。
 *
 * `comment_qzone` 在平台层同时承载 comment 与 reply（两者 payload 形状相同），因此这里
 * 返回 `'comment'` —— 与 host-assembly 的 WRITE_PAYLOAD_KINDS 一致；具体是 comment 还是
 * reply 由 payload 里有没有 `comment_id` 决定，admit 的同族比较已经覆盖这一点。
 *
 * @param {unknown} action
 * @returns {string|null}
 */
export function businessActionOf(action) {
  if (action === 'send_qzone_msg') return 'publish';
  if (action === 'comment_qzone') return 'comment';
  if (action === 'like_qzone') return 'like';
  return null;
}

