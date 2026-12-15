/**
 * 统一**宿主路径上下文**（R4-1）。
 *
 * ── 设计要点（Codex 契约 1 / 2 裁决）──────────────────────────────────────
 *   projectRoot    Basic 与 Selectable 的**共同父目录**
 *   basicRoot      当前基础代码/资源根。过渡期 == projectRoot；
 *                  目标态 == projectRoot/Basic
 *   selectableRoot 默认 projectRoot/Selectable，可由宿主显式覆盖
 *   modulesFile    默认 basicRoot/config/modules.jsonc
 *   configFile     独立于 basicRoot 的**运行配置**定位（默认留空 = 未提供）
 *   stateDir       独立的**基础状态**定位（默认留空 = 未提供）
 *
 * ── 硬纪律 ───────────────────────────────────────────────────────────────
 *   · 纯函数：**不读盘、不建目录、不读真实配置、不向上搜索**
 *   · 先验证**原始字符串是不是绝对路径**，再收敛（不能先 resolve 再声称验证成功）
 *   · 不根据 cwd 推导，不"看到 Basic 存在就自动切布局"
 *   · 可选根不存在是**合法的空组合**，不自动 mkdir
 *   · 显式非法值**明确报错**，不悄悄退到较低优先级
 *
 * ── 数据根**不在这里推导** ────────────────────────────────────────────────
 *   diaryRoot / diaryStateDir 属于模块数据，绝不从 codeRoot 顺手推出来。
 *   它们的解析优先级（Codex 契约 2）：
 *     显式宿主参数 > 既有 QQ_BRIDGE_* 覆盖 > config.paths.data > 未提供
 *   本轮（R4-1）**不实施** business config 的 paths.data 解析与控制台设置。
 */

import path from 'node:path';

/** 路径必须是非空字符串、不含 NUL、且**原始形态**就是绝对路径。 */
function assertAbsolute(raw, label) {
  if (typeof raw !== 'string') {
    throw new TypeError(`paths: ${label} 必须是字符串（收到 ${typeof raw}）`);
  }
  if (raw.trim() === '') {
    // 显式空串/空白串**不是**"未提供"：静默回默认会掩盖调用方错误。
    throw new TypeError(`paths: ${label} 不能是空串或空白串（省略该参数才是"未提供"）`);
  }
  if (raw.includes('\0')) {
    // 含 NUL 的路径下游 existsSync 会静默变成 false，包装成"空组合"——必须先拒。
    throw new TypeError(`paths: ${label} 含 NUL 字符，不是合法路径`);
  }
  if (!path.isAbsolute(raw)) {
    // 先判原始形态：`path.resolve('rel')` 永远绝对，用 resolve 后再判等于没判。
    throw new TypeError(`paths: ${label} 必须是绝对路径（收到相对路径）`);
  }
  return path.normalize(raw);
}

/**
 * 可选绝对路径。
 *
 * **只有两种"未提供"**：`undefined` 与明确的 `null`（契约里已写 null 表示未提供）。
 * 空串 / 空白串 / 非字符串 / 相对路径 / 含 NUL 一律**拒绝**，不回默认。
 * 若将来确有旧调用需要别的 sentinel，必须**逐字段**列明并配测试，不能把空串当 sentinel。
 */
function optionalAbsolute(raw, label) {
  if (raw === undefined || raw === null) return null;
  return assertAbsolute(raw, label);
}

/** 必填路径：省略时由调用方给默认值，这里只校验"给了就必须合法"。 */
function orDefault(raw, fallback, label) {
  if (raw === undefined) return fallback;
  return assertAbsolute(raw, label);
}

/**
 * 组装宿主路径上下文。
 *
 * @param {object} [input]
 * @param {string} [input.projectRoot]    Basic 与 Selectable 的共同父目录（必填）
 * @param {string} [input.basicRoot]      基础根；省略 = projectRoot
 * @param {string} [input.selectableRoot] 模块根；省略 = projectRoot/Selectable
 * @param {string} [input.modulesFile]    接入清单；省略 = basicRoot/config/modules.jsonc
 * @param {string} [input.configFile]     运行配置定位；省略 = null（未提供）
 * @param {string} [input.stateDir]       基础状态定位；省略 = null（未提供）
 * @returns {{
 *   projectRoot: string, basicRoot: string, selectableRoot: string,
 *   modulesFile: string, configFile: string|null, stateDir: string|null,
 *   isTransitionLayout: boolean
 * }}
 */
export function resolveHostPaths(input = {}) {
  const projectRoot = assertAbsolute(input.projectRoot, 'projectRoot');

  // basicRoot 省略时等于**本次生效的** projectRoot（过渡期布局）。
  // 注意：调用方**不能**在传进来之前先用 `?? 全局常量` 兜底，那会让这条规则失效。
  const basicRoot = orDefault(input.basicRoot, projectRoot, 'basicRoot');

  // selectableRoot 省略时等于 projectRoot/Selectable。
  // **注意**：不是 basicRoot/Selectable —— 目标布局下 basicRoot 是 projectRoot/Basic，
  // 若跟着 basicRoot 走会误定位到 Basic/Selectable。
  const selectableRoot = orDefault(input.selectableRoot, path.join(projectRoot, 'Selectable'), 'selectableRoot');

  // modulesFile 省略时等于 basicRoot/config/modules.jsonc。
  const modulesFile = orDefault(input.modulesFile, path.join(basicRoot, 'config', 'modules.jsonc'), 'modulesFile');

  const configFile = optionalAbsolute(input.configFile, 'configFile');
  const stateDir = optionalAbsolute(input.stateDir, 'stateDir');

  return {
    projectRoot,
    basicRoot,
    selectableRoot,
    modulesFile,
    configFile,
    stateDir,
    // 过渡期判定：basicRoot 与 projectRoot 同一目录
    isTransitionLayout: basicRoot === projectRoot
  };
}

export default resolveHostPaths;


/**
 * 从**环境变量**解析桥接/MCP 共用的宿主路径上下文（唯一受审实现）。
 *
 * 为什么单独一个函数：bridge 与 MCP 是两个进程，必须看到**同一份**判定；
 * 各写一份 env 解析是分叉之源。两处都调这个函数。
 *
 * 优先级（与 assembleModules 一致）：
 *   显式宿主参数（若调用方给） > 明确设置的 env > 旧布局默认
 *
 * `QQ_BRIDGE_ROOT` 的语义**由 `options.entry` 决定**（见下），**不是**统一的：
 *   · `entry: 'bridge'`（默认）→ **完全忽略**该变量（绝对/相对/空都不看）
 *   · `entry: 'mcp'`        → 保留旧 MCP 语义：未设/空串回落；非空绝对值规范化；
 *                              非空相对值按旧 `path.resolve` 以当时 cwd 解析
 * 之所以分入口：R4-1 时 bridge 根本不读这个变量，共用解析器后若让 bridge 也读
 * 就等于**改变行为**。这里保留差异，由调用方声明身份。
 *
 * 新增的可选变量只有下面这几个，都只描述路径上下文：
 *   QQ_BRIDGE_PROJECT_ROOT   Basic 与 Selectable 的共同父
 *   QQ_BRIDGE_BASIC_ROOT     基础代码/资源根（省略 = projectRoot）
 *   QQ_BRIDGE_SELECTABLE_ROOT 原有，模块根
 *   QQ_BRIDGE_MODULES_CONFIG  原有，接入清单
 *   QQ_BRIDGE_CONFIG_FILE     运行配置的绝对路径
 *   QQ_BRIDGE_STATE_DIR       基础状态的绝对路径
 *
 * 未设 `QQ_BRIDGE_PROJECT_ROOT` 时一律用 `fallbackRoot`。
 * **不**把 `QQ_BRIDGE_ROOT` 提升为 projectRoot —— 它只补旧 MCP 那组运行配置/状态落点
 * （configFile / stateDir），不影响 projectRoot / basicRoot / selectableRoot / modulesFile。
 *
 * @param {object} [options]
 * @param {string} options.fallbackRoot 旧布局默认根（调用方按自身部署位置给）
 * @param {object} [options.env]        便于测试注入；默认 process.env
 * @returns {{projectRoot:string,basicRoot:string,selectableRoot:string,modulesFile:string,configFile:string|null,stateDir:string|null,isTransitionLayout:boolean}}
 */
export function resolveBridgeHostPaths(options = {}) {
  const env = options.env ?? process.env;
  const fallbackRoot = assertAbsolute(options.fallbackRoot, 'fallbackRoot');
  // ── 入口类型决定 QQ_BRIDGE_ROOT 的兼容策略（Codex 裁决，R4-2）──────────
  // 同一个解析器，由调用方声明自己是哪个入口：
  //   'mcp'    → 尊重 QQ_BRIDGE_ROOT（旧 MCP 语义）：空/未设回落 fallback；
  //              非空绝对值规范化；非空**相对值**按旧 `path.resolve` 以当时 cwd 解析
  //   'bridge' → **完全忽略** QQ_BRIDGE_ROOT（旧 bridge 就是不读），
  //              包括绝对/相对/空；不得因它非法而启动失败
  const entry = options.entry === 'mcp' ? 'mcp' : 'bridge';

  // 旧布局根：**只有 entry='mcp'** 才看这个变量，且按旧语义（不做绝对性校验）。
  let legacyRoot = null;
  if (entry === 'mcp') {
    const rawLegacy = env.QQ_BRIDGE_ROOT;
    // 旧 MCP 是 truthiness：未设与空串都回落；非空才用。
    if (typeof rawLegacy === 'string' && rawLegacy !== '') {
      // 旧入口用 path.resolve：绝对值原样规范化，相对值按**当时 cwd** 解析。
      // 这条兼容**仅限这个旧变量**；下面新增的部署变量仍然要求原始绝对路径。
      legacyRoot = path.resolve(rawLegacy);
    }
  }

  // projectRoot **不**由 legacyRoot 决定：旧 MCP 的清单/模块根在 R4-1 由
  // `QQ_BRIDGE_MODULES_CONFIG` / `QQ_BRIDGE_SELECTABLE_ROOT` 独立确定，
  // 并不随 QQ_BRIDGE_ROOT 变动（Codex 第 3 条）。
  const projectRoot = env.QQ_BRIDGE_PROJECT_ROOT !== undefined
    ? assertAbsolute(env.QQ_BRIDGE_PROJECT_ROOT, 'QQ_BRIDGE_PROJECT_ROOT')
    : fallbackRoot;

  return resolveHostPaths({
    projectRoot,
    // basicRoot：显式给了才覆盖，否则随 projectRoot。
    // legacyRoot 同样**不**参与 —— 它只影响下面那组旧落点。
    ...(env.QQ_BRIDGE_BASIC_ROOT !== undefined
      ? { basicRoot: assertAbsolute(env.QQ_BRIDGE_BASIC_ROOT, 'QQ_BRIDGE_BASIC_ROOT') }
      : {}),
    ...(env.QQ_BRIDGE_SELECTABLE_ROOT !== undefined
      ? { selectableRoot: env.QQ_BRIDGE_SELECTABLE_ROOT } : {}),
    ...(env.QQ_BRIDGE_MODULES_CONFIG !== undefined
      ? { modulesFile: env.QQ_BRIDGE_MODULES_CONFIG } : {}),
    // configFile / stateDir：新变量优先（要求原始绝对路径）；
    // 未给时由 legacyRoot 补上**旧 MCP 原本就控制的那组落点**。
    // 注意：新变量已明示时**不再校验** legacyRoot —— 不验证一个被完全覆盖的低优先级值。
    ...(env.QQ_BRIDGE_CONFIG_FILE !== undefined
      ? { configFile: env.QQ_BRIDGE_CONFIG_FILE }
      : (legacyRoot !== null && env.QQ_BRIDGE_PROJECT_ROOT === undefined
        ? { configFile: path.join(legacyRoot, 'config.json') }
        : {})),
    ...(env.QQ_BRIDGE_STATE_DIR !== undefined
      ? { stateDir: env.QQ_BRIDGE_STATE_DIR }
      : (legacyRoot !== null && env.QQ_BRIDGE_PROJECT_ROOT === undefined
        ? { stateDir: path.join(legacyRoot, 'state') }
        : {}))
  });
}

