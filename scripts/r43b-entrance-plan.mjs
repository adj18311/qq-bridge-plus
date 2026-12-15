/**
 * R4-3b-② 入口计划生成器 —— **纯函数，零副作用**。
 *
 * ── 为什么是「计划」而不是「启动器」──────────────────────────────────────
 * 前一版 `R4-3b-candidate/launch-basic.mjs`（sha256 731fca3d…）会**真的写盘并 spawn**，
 * 造成 INC-III：真实 `config.json` 被合成内容覆盖。Codex 裁决改变验证形态：
 * 候选代码不再负责「执行」，只负责**算出该给什么**。
 *
 * 因此本文件**不 import node:fs、不 import node:child_process**：
 *   · 不 mkdir            · 不写配置            · 不建登记文件
 *   · 不探测端口          · 不 spawn            · 不做任何 I/O
 * 调用方拿到计划后自行决定怎么用；本文件**不为任何写入背书**。
 *
 * ── 授权边界（Codex 明确）──────────────────────────────────────────────
 *   · 不写也不读 RUNTIME-REGISTER —— 生成器**不能靠自己刚写出的文件给自己授权**
 *   · `runtimeDir` 只被写进计划，**绝不创建**
 *   · 不接触真实工作副本的 config/state；测试也只用合成路径
 *
 * ── 路径解析复用 ────────────────────────────────────────────────────────
 * host 路径仍走 `src/app/paths.mjs` 的 `resolveHostPaths`（唯一受审实现），
 * 本文件不另写一套优先级规则。`configFile` / `stateDir` 由 `runtimeDir` 派生后
 * **作为显式入参**交给同一个解析器校验（「必须绝对路径」的断言由它负责）。
 *
 * ── 三 MCP 入口的 entry 策略（沿用已定，不改）──────────────────────────
 *   mcp-snowluma-safe    → hostPathsEntry: "mcp"
 *   mcp-host-server      → hostPathsEntry: "bridge"
 *   mcp-web-search-safe  → hostPathsEntry: "bridge"
 * 这里只把它**记录进计划**当元数据：本函数不解析 env、不调用带 entry 的解析分支。
 */
import path from 'node:path';
import { resolveHostPaths } from '../src/app/paths.mjs';

/** 计划结构版本；字段变化时递增，供消费方判断兼容性。 */
export const PLAN_SCHEMA_VERSION = 1;

/** 合成控制台令牌：写死常量，**不**从任何真实配置派生。 */
export const SYNTHETIC_CONSOLE_TOKEN = 'r4-3b-plan-token';

/** 默认 consolePort = 0 表示「由调用方/运行时决定」，本函数不探测端口。 */
export const DEFAULT_CONSOLE_PORT = 0;

/**
 * 三个 MCP 入口的静态描述。
 *
 * `hostPathsEntry` 是**该入口自身**的解析策略（各进程内部硬编码），
 * 不属于本计划的可变部分 —— 记进来是为了让消费方知道它会怎么读 env。
 */
export const MCP_ENTRIES = Object.freeze([
  Object.freeze({ id: 'mcp-snowluma', file: 'mcp-snowluma-safe.js', hostPathsEntry: 'mcp', serverName: 'snowluma' }),
  Object.freeze({ id: 'mcp-snowluma-host', file: 'mcp-host-server.js', hostPathsEntry: 'bridge', serverName: 'snowluma-host' }),
  Object.freeze({ id: 'mcp-web-search-safe', file: 'mcp-web-search-safe.js', hostPathsEntry: 'bridge', serverName: 'web-search-safe' })
]);

/**
 * 注入前要从 baseEnv 里**删掉**的键。
 *
 * 理由：这些都可能从父进程继承到「指向别处」的值。计划必须自洽 ——
 * 不能一边声明「config/state 在 runtimeDir」，一边又让继承来的旧值溜进子进程。
 * 尤其 `QQ_BRIDGE_ROOT`：它是旧 MCP 接缝，生产启动不应依赖。
 */
const STRIP_KEYS = Object.freeze([
  'QQ_BRIDGE_ROOT',
  'QQ_BRIDGE_PROJECT_ROOT',
  'QQ_BRIDGE_BASIC_ROOT',
  'QQ_BRIDGE_SELECTABLE_ROOT',
  'QQ_BRIDGE_MODULES_CONFIG',
  'QQ_BRIDGE_DIARY_ROOT',
  'QQ_BRIDGE_DIARY_STATE_DIR',
  'DSH_HOME',
  // ── CONFIG_FILE / STATE_DIR 必须在这里（Codex P1-3 缺口 B）──────────────
  // 事故形态：父进程若带着这两个变量（例如从上一个候选跑到一半的环境里继承），
  // 它们会**原样溜进子进程**，把计划里的合成 runtime 路径覆盖成外来的真实路径。
  // 所以：先在这里清掉，再由 buildEnv 用合成值**无条件覆盖**——
  // 两步都要，缺任一步都可能留下外来值。
  'QQ_BRIDGE_CONFIG_FILE',
  'QQ_BRIDGE_STATE_DIR'
]);

/**
 * 组装注入给某个入口的 env（纯函数：只读 baseEnv 副本，不改入参）。
 *
 * ── 四条路径变量全部**无条件覆盖**（Codex P1-3 缺口 B）──────────────────
 *   QQ_BRIDGE_PROJECT_ROOT / _BASIC_ROOT / _CONFIG_FILE / _STATE_DIR
 * 前两个是代码根，后两个是合成数据根。四个都必须由本函数**直接赋值**，
 * 不能写成「父 env 没有才补」——那样父进程带着外来 CONFIG_FILE/STATE_DIR 时，
 * 合成路径就被覆盖掉了，计划与实际要跑的东西不一致。
 *
 * 实现上做了两道：STRIP_KEYS 先删（清掉继承值），再无条件赋值（写入合成值）。
 * 只做其中一道都能被绕过：只删不赋值 → 缺键；只赋值不删 → 若赋值逻辑将来加了
 * 条件分支，继承值就会复活。
 *
 * 不注入 SELECTABLE_ROOT / MODULES_CONFIG：它们有默认推导，写死会把默认值钉死、
 * 掩盖推导缺陷（这条口径在 R4-2/R4-3a 已定）。
 */
function buildEnv(hostPaths, baseEnv) {
  const env = { ...(baseEnv ?? {}) };
  // Windows 合并环境时忽略变量名大小写。先去除所有旧拼写，保留无关的显式参数。
  for (const k of Object.keys(env)) {
    if (STRIP_KEYS.includes(process.platform === 'win32' ? k.toUpperCase() : k)) delete env[k];
  }
  env.QQ_BRIDGE_PROJECT_ROOT = hostPaths.projectRoot;
  env.QQ_BRIDGE_BASIC_ROOT = hostPaths.basicRoot;
  // 无条件覆盖：runtimeDir 已在前置校验里保证有效，解析器保证这两个是绝对路径字符串
  env.QQ_BRIDGE_CONFIG_FILE = hostPaths.configFile;
  env.QQ_BRIDGE_STATE_DIR = hostPaths.stateDir;
  return env;
}

/**
 * 生成合成 config.json 的**文本**（不落盘）。
 *
 * 全部字段为常量：dsh / snowluma 指向 127.0.0.1:1 的不可达地址（不联网），
 * 白名单为空，ownerQQ 为 null，token 是写死常量。
 * **无时间戳**，保证同一入参多次调用得到逐字节相同的文本（可测试、可复现）。
 */
function buildConfigText({ consolePort }) {
  const cfg = {
    dsh: { baseUrl: 'http://127.0.0.1:1', authToken: '', autoDiscoverDesktop: false },
    snowluma: {
      wsUrl: 'ws://127.0.0.1:1',
      httpUrl: 'http://127.0.0.1:1',
      accessToken: '',
      followDiscoveredEndpoint: false
    },
    ownerQQ: null,
    allow: { private: [], groups: [] },
    deny: { private: [], groups: [] },
    consolePort,
    consoleToken: SYNTHETIC_CONSOLE_TOKEN,
    socialV2: { enabled: false, tools: {} }
  };
  return JSON.stringify(cfg, null, 2) + '\n';
}

/**
 * 计划里的警告：不影响结构，但消费方必须看见。
 *
 * 注意：**这里不再有「缺 runtimeDir」的警告**。
 * 缺 runtime 已改为**直接抛 TypeError**（Codex P1-3 缺口 A：缺 runtime 直接拒绝，
 * 不新增生产/绕过模式）。给一条 warning 却仍返回可执行入口，等于让调用方
 * 在"有警告也照样能跑"的状态下把 config/state 落到真实数据位置。
 */
function collectWarnings() {
  return ['本函数不创建任何目录/文件、不探测端口、不 spawn；计划中的路径需要由调用方自行准备。'];
}

/**
 * **纯函数**：算出「bridge + 三个 MCP 入口」各自的 command / args / cwd / env。
 *
 * @param {object} input
 * @param {string} input.projectRoot  Basic 与 Selectable 的共同父（必填，绝对路径）
 * @param {string} [input.basicRoot]  基础代码/资源根（省略 = projectRoot，交给解析器决定）
 * @param {string} input.runtimeDir  **必填**；合成运行目录（绝对路径）。只写进计划，不创建。
 *   缺失 / 非字符串 / 空串 / 相对路径 → 抛 TypeError（Codex P1-3 缺口 A）
 * @param {number} [input.consolePort]      写进合成 config 的端口；默认 0 = 由调用方决定
 * @param {object} [input.baseEnv]          要继承的父 env（默认 {}，**不读** process.env）
 * @returns {{schemaVersion:number, projectRoot:string, basicRoot:string,
 *           hostPaths:object, runtime:object, bridge:object, mcp:object[],
 *           configText:string, warnings:string[]}}
 */
export function buildEntrancePlan(input = {}) {
  const {
    projectRoot,
    basicRoot,
    // ⚠ 刻意**不给默认值**：缺 runtimeDir 是普通漏参场景，必须拒绝而不是补 null。
    runtimeDir,
    consolePort = DEFAULT_CONSOLE_PORT,
    baseEnv = {}
  } = input ?? {};

  // ── 入参校验：绝对性/空串的判定**交给解析器**，这里只做它管不到的语义检查 ──
  if (typeof projectRoot !== 'string' || projectRoot === '') {
    throw new TypeError('buildEntrancePlan: projectRoot 必填（绝对路径字符串）');
  }
  if (!Number.isInteger(consolePort) || consolePort < 0 || consolePort > 65535) {
    throw new TypeError('buildEntrancePlan: consolePort 必须是 0..65535 的整数（收到 ' + String(consolePort) + '）');
  }
  if (baseEnv !== null && typeof baseEnv !== 'object') {
    throw new TypeError('buildEntrancePlan: baseEnv 必须是对象');
  }

  // ── runtimeDir **必填**（Codex P1-3 缺口 A）──────────────────────────────
  // 为什么不能"缺了就只给警告"：本函数的产物是**可执行入口**（command/args/env）。
  // 缺 runtime 时 config/state 只能走默认推导 → 落到 projectRoot 下的真实数据位置。
  // 给一条 warning 却照样返回可执行入口，等于把"要不要写真实数据"这个决定
  // 悄悄推给调用方。所以这里直接拒，不提供任何生产/绕过模式。
  if (typeof runtimeDir !== 'string' || runtimeDir === '') {
    throw new TypeError('buildEntrancePlan: runtimeDir 必填（合成运行目录的绝对路径字符串）；'
      + '缺省/空串/非字符串一律拒绝 —— 本函数不提供"无 runtime"的可执行计划。'
      + '（收到 ' + (runtimeDir === null ? 'null' : typeof runtimeDir) + '）');
  }
  // 绝对性仍交给解析器判定（不在此另写规则）；这里只挡"明显是相对路径"之前的空/类型。
  // 解析器会在 path.join 后的 configFile/stateDir 上拒绝相对值，错误消息会带 '必须绝对路径'。

  // ── 由 runtimeDir 派生 config/state，再**交给同一个解析器**校验 ──────────
  // 不在这里自己判「是不是绝对路径」——那是路径解析器的职责（唯一受审实现）。
  // runtimeDir 已在上面校验为非空字符串，所以这里**永远**派生出两个非空路径。
  const configFile = path.join(runtimeDir, 'config.json');
  const stateDir = path.join(runtimeDir, 'state');

  const hostPaths = resolveHostPaths({
    projectRoot,
    ...(basicRoot !== undefined && basicRoot !== null ? { basicRoot } : {}),
    configFile,
    stateDir
  });

  // ── 纯字符串边界断言：防止把合成数据「计划」进真实位置（不触碰任何真实文件）──
  // 这不是路径优先级逻辑，只是一条安全断言：计划不该指示任何人往真实数据根写。
  const problems = [];
  const realCfg = path.join(hostPaths.projectRoot, 'config.json');
  const realState = path.join(hostPaths.projectRoot, 'state');
  // configFile/stateDir 由必填的 runtimeDir 派生，恒非 null，这里直接比
  if (path.relative(realCfg, hostPaths.configFile) === '') {
    problems.push('configFile 等于真实 projectRoot/config.json：' + realCfg);
  }
  if (path.relative(realState, hostPaths.stateDir) === '') {
    problems.push('stateDir 等于 projectRoot/state：' + realState);
  }
  if (problems.length > 0) {
    throw new Error('buildEntrancePlan: 边界断言未通过（未产生任何文件）：\n  - ' + problems.join('\n  - '));
  }

  const env = buildEnv(hostPaths, baseEnv);
  const srcDir = path.join(hostPaths.basicRoot, 'src');

  // bridge：cwd 用 projectRoot（与真实 start.bat 的 `cd /d %~dp0` 一致）
  const bridge = {
    id: 'bridge',
    command: process.execPath,
    args: [path.join(srcDir, 'bridge.js')],
    cwd: hostPaths.projectRoot,
    env: { ...env }
  };

  // 三个 MCP 入口：同一套 env（Codex 要求「同一套显式根」）
  const mcp = MCP_ENTRIES.map((entry) => ({
    id: entry.id,
    // serverName 是 DSH 侧标识，属入口计划的一部分（渲染方不另建映射表）。
    serverName: entry.serverName,
    command: process.execPath,
    args: [path.join(srcDir, entry.file)],
    cwd: hostPaths.projectRoot,
    env: { ...env },
    hostPathsEntry: entry.hostPathsEntry,
    // 三个入口都不设超时；bridge 段由调用方按需加（当前仅 snowluma 需要 725000）。
    toolCallTimeoutMs: entry.id === 'mcp-snowluma' ? 725000 : null
  }));

  return {
    schemaVersion: PLAN_SCHEMA_VERSION,
    projectRoot: hostPaths.projectRoot,
    basicRoot: hostPaths.basicRoot,
    hostPaths,
    runtime: {
      // runtimeDir 必填 ⇒ kind 恒为 'synthetic'，不再有 'unset' 分支
      kind: 'synthetic',
      runtimeDir: path.resolve(runtimeDir),
      configFile: hostPaths.configFile,
      stateDir: hostPaths.stateDir,
      // 明确写死：本函数不创建、不写入、不登记
      createdByPlanner: false
    },
    bridge,
    mcp,
    configText: buildConfigText({ consolePort }),
    warnings: collectWarnings()
  };
}

export default buildEntrancePlan;
