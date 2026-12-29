#!/usr/bin/env node
// setup-dsh.mjs — 在目标设备上安装 qq-bridge 的 DSH 端配置
//
// 功能：
//   1. 安装两套 agent preset：qq-chat、qq-chat-v2
//      （DSH 0.1.7 机制：作为 qq-agent-presets bundle 的 patch 层插入
//        @deepseek-ai/dsh-agent-preset 行；~/.dsh/.agent-presets/ 目录已不再被读取）
//   2. 在 DSH profile 的 cordis.patch.yml 中挂载三个 MCP server：
//      mcp-snowluma / mcp-snowluma-host / mcp-web-search-safe
//   3. 在 profile package.json 中注册两个 bundle：qq-mode-console、qq-agent-presets
//   4. 根据 Desktop / Web 的宿主版本部署 Team 适配（含 0.3.0-rc.2、rc.3、rc.5 和 0.4.0-rc.1，
//      未知版本、缺包和非管理配置冲突时在写入前停止）
//
// 用法：
//   node scripts/setup-dsh.mjs [profile]
//
// 默认 profile 为 web；可用环境变量 DSH_HOME 指定 DSH 根目录。
// 不允许以旧的 SKIP/FORCE 开关越过 Team 适配检查。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { PRESETS, buildPatches, patchFileFor } from './build-agent-preset-patches.mjs';
import { TEAM_FRAGMENT_PATH, prepareTeamPatchDeployment, repairBareRootArray } from './dsh-021-team-patch.mjs';
import { backupBeforeOverwrite, writeFileAtomic } from './file-io.mjs';
import { checkDshCliVersion, checkWebPackageManager, defaultDshCliDeps, formatDshPluginInstallReport, resolveDshCli, runDshPluginInstall } from './dsh-cli.mjs';
// 宿主路径解析器：候选布局开关要用**同一份**实现，不另写环境优先级。
import { resolveBridgeHostPaths } from '../src/app/paths.mjs';
// 候选入口计划：**同一份**纯函数，setup 只渲染不另拼（Codex R4-3b）。
import { buildEntrancePlan } from './r43b-entrance-plan.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
// PROFILE 是**位置参数**，但要排除候选开关（Codex：不能把 --basic-root 当 profile 名）。
// 规则：取第一个不以 `--` 开头的参数；没有则 'web'（旧行为不变）。
const PROFILE = (() => {
  const args = process.argv.slice(2);
  // 已知开关及其“吃掉一个值”的形态：跳过开关本身和它的值。
  const VALUE_SWITCHES = new Set(['--basic-root', '--project-root', '--config-file', '--state-dir', '--runtime-dir']);
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a.startsWith('--')) {
      if (VALUE_SWITCHES.has(a)) i += 1;   // 跳过它的值
      continue;
    }
    return a;
  }
  return 'web';
})();

// A profile is a directory name, never a path (same boundary as DSH itself).
if (!PROFILE || PROFILE === '.' || PROFILE === '..' || /^node_modules$/i.test(PROFILE)
    || /[\\/\x00-\x1f<>:"|?*]/.test(PROFILE) || /[. ]$/.test(PROFILE)) {
  fatal(`invalid profile name: ${JSON.stringify(PROFILE)}`);
}

function log(msg) {
  console.log(`[setup-dsh] ${msg}`);
}

function fatal(msg) {
  console.error(`[setup-dsh] ERROR: ${msg}`);
  process.exit(1);
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

// ── agent preset：DSH 0.1.7 机制 ─────────────────────────────────────────────
//
// 0.1.5：preset 是 ~/.dsh/.agent-presets/<preset>/ 下的目录，DSH 启动时扫目录装载。
// 0.1.7：注册表既不扫目录也不接受 preset 路径；preset 是一条普通 loader 行
//        （@deepseek-ai/dsh-agent-preset，config.plugins 内联子行列表），
//        由 bundle 的 patch 文件插入。因此这里做两件事：
//          ① 把 qq-agent-presets bundle 注册进 profile（link: 依赖 + bundles + junction）；
//          ② 从仓库权威源（dsh/agent-presets/<preset>/）重新生成 patch 文件。
//        旧目录不再写入、也不删除（见 reportLegacyPresetDir）。
const BUNDLE_NAMES = ['qq-mode-console', 'qq-agent-presets'];

/**
 * 从仓库源重新生成 bundle 里的 patch 文件（人格正文/工具面改了就必须重跑）。
 *
 * **必须是 async**：buildPatches 现在要 await describeModulesStatic（复用运行期的
 * 入口定位/身份/依赖计划），所以它是异步的。漏了 await 会拿到 Promise，
 * for-of 直接 TypeError: results is not iterable —— 这是 Codex 独立复现过的。
 */
async function regeneratePresetPatches() {
  const results = await buildPatches({ log: () => {} });
  for (const { file, changed } of results) {
    log(`preset patch ${changed ? '已生成' : '已是最新'}: ${path.relative(REPO_ROOT, file)}`);
  }
  for (const name of PRESETS) {
    const file = patchFileFor(name, { bundleRoot: presetBundle });
    if (!fs.existsSync(file)) fatal(`preset patch 未生成：${file}`);
  }
}

/**
 * 旧机制的安装目录：0.1.7 起 DSH 完全不再读它。
 *
 * 这里**只报告、不删除**——里面可能是用户手改过的人设（仓库源文件救不回来）。
 * 顺带对比仓库源：一致说明没丢东西，不一致说明用户改的那份已不再生效，需要人工合并。
 */
function reportLegacyPresetDir() {
  const legacy = path.join(DSH_HOME, '.agent-presets');
  if (!fs.existsSync(legacy)) return;
  log(`注意：${legacy} 是 DSH 0.1.5 的 preset 安装目录，0.1.7 起不再被读取（保留未删，可自行备份后清理）`);
  for (const name of PRESETS) {
    const installed = path.join(legacy, name, 'agent.cordis.yml');
    if (!fs.existsSync(installed)) continue;
    const source = path.join(REPO_ROOT, 'dsh', 'agent-presets', name, 'agent.cordis.yml');
    const same = fs.existsSync(source) && fs.readFileSync(installed, 'utf8') === fs.readFileSync(source, 'utf8');
    log(same
      ? `  · ${name}：旧目录副本与仓库源一致（无内容丢失）`
      : `  ⚠️ ${name}：旧目录副本与仓库源**不一致**——那份手改内容不会再生效，请人工合并到 dsh/agent-presets/${name}/agent.cordis.yml`);
  }
}

function yamlSingleQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

// 由桥接托管的 MCP 条目 id：脚本对这三个 id 拥有所有权，可安全地按 id 增删。
const MANAGED_MCP_IDS = ['mcp-snowluma', 'mcp-snowluma-host', 'mcp-web-search-safe'];

/**
 * 解析候选布局开关（R4-3b）。
 *
 * 设计约束（Codex 裁决 a）：
 *   · 不传 `--basic-root` ⇒ 全部返回 null，旧布局行为**逐字不变**
 *   · 传了则必须同时给合成 `--config-file` / `--state-dir`，否则拒绝
 *     （只注入代码根会让数据回落真实 config/state）
 *   · 只做参数解析，**不碰文件系统**
 *
 * @param {string[]} argv 已去掉 node 与脚本名的参数表
 * @returns {{basicRoot:string|null, projectRoot:string|null, configFile:string|null, stateDir:string|null, print:boolean}}
 */
/**
 * 解析候选布局开关（R4-3b）。
 *
 * 三个要点（Codex 复核指出）：
 *  1. **任何候选开关出现都必须进入候选模式** —— 不能只给 `--print-mcp-entries`
 *     而不给 `--basic-root` 就静默回落安装主流程（那会真的改仓库）。
 *  2. 参数值**保留原始字符串**交解析器做绝对性校验，不在这里先 `path.resolve`
 *     吞掉相对值（否则非法输入被静默规范化）。
 *  3. 只解析参数，**不碰文件系统**。
 *
 * @param {string[]} argv 已去掉 node 与脚本名的参数表
 * @returns {{mode:'install'|'candidate', basicRoot:string|null, projectRoot:string|null,
 *            configFile:string|null, stateDir:string|null, print:boolean}}
 */
const LAYOUT_SWITCHES = ['--basic-root', '--project-root', '--config-file', '--state-dir', '--runtime-dir', '--print-mcp-entries'];

function parseLayoutArgs(argv) {
  const out = {
    mode: 'install',
    basicRoot: null, projectRoot: null, configFile: null, stateDir: null, runtimeDir: null, print: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    // 保留原始字符串（不 path.resolve）：绝对性由 resolveBridgeHostPaths 统一校验。
    const take = () => {
      const v = argv[i + 1];
      if (typeof v !== 'string' || v === '' || v.startsWith('--')) fatal(arg + ' 需要一个路径值');
      i += 1;
      return v;
    };
    if (arg === '--basic-root') out.basicRoot = take();
    else if (arg === '--project-root') out.projectRoot = take();
    else if (arg === '--config-file') out.configFile = take();
    else if (arg === '--state-dir') out.stateDir = take();
    else if (arg === '--runtime-dir') out.runtimeDir = take();
    else if (arg === '--print-mcp-entries') out.print = true;
  }
  // **任何**候选开关出现 ⇒ 进入候选模式（绝不静默回落安装）。
  const anySwitch = LAYOUT_SWITCHES.some((s) => argv.includes(s));
  if (anySwitch) out.mode = 'candidate';
  return out;
}

function mcpEntries({ basicRoot = REPO_ROOT, env = null } = {}) {
  const node = process.execPath;
  // 基路根可覆盖（R4-3b）：目标布局下 MCP 脚本在 Basic/src，而不是仓库根 src。
  // 默认仍 REPO_ROOT —— 旧布局行为逐字不变。
  const servers = {
    'mcp-snowluma': { serverName: 'snowluma', script: path.join(basicRoot, 'src', 'mcp-snowluma-safe.js'), toolCallTimeoutMs: 725000 },
    'mcp-snowluma-host': { serverName: 'snowluma-host', script: path.join(basicRoot, 'src', 'mcp-host-server.js') },
    'mcp-web-search-safe': { serverName: 'web-search-safe', script: path.join(basicRoot, 'src', 'mcp-web-search-safe.js') },
  };
  let out = '# === qq-bridge MCP BEGIN ===\n';
  out += '# 由 scripts/setup-dsh.mjs 维护；这段区块会被整体替换，请勿手工编辑内部条目。\n';
  for (const [id, s] of Object.entries(servers)) {
    out += `- insert:\n`;
    out += `    - id: ${id}\n`;
    out += `      name: '@deepseek-ai/dsh-mcp-client'\n`;
    out += `      config:\n`;
    out += `        serverName: ${s.serverName}\n`;
    out += `        transport: stdio\n`;
    out += `        command: ${yamlSingleQuote(node)}\n`;
    out += `        args:\n`;
    out += `          - ${yamlSingleQuote(s.script)}\n`;
    // 目标布局：MCP 进程也需要知道两个根，否则它自己解析出的根是 Basic/。
    // 旧布局 env 为 null ⇒ 不输出 env 段，行为逐字不变。
    if (env !== null && typeof env === 'object') {
      const entryEnv = process.platform === 'linux' && id === 'mcp-web-search-safe' ? { ...env, DSH_PROFILE: PROFILE } : env;
      const envKeys = Object.keys(entryEnv).sort();
      if (envKeys.length > 0) {
        out += `        env:\n`;
        for (const k of envKeys) out += `          ${k}: ${yamlSingleQuote(String(entryEnv[k]))}\n`;
      }
    }
    // qq_wait_for_messages 最长可等 10 分钟；DSH 默认 60s 会提前掐断工具调用。
    if (s.toolCallTimeoutMs) out += `        toolCallTimeoutMs: ${s.toolCallTimeoutMs}\n`;
  }
  out += '# === qq-bridge MCP END ===\n';
  return out;
}

/**
 * Build the final profile patch text.
 *
 * `sourceText` is what gets parsed (possibly already containing the merged 0.2.1
 * Team fragment); `originalText` is the exact file content used for the
 * unchanged-check and for the backup. Splitting them lets setup combine the Team
 * merge and the MCP sync into a single atomic write.
 */
/**
 * 把 buildEntrancePlan 的纯结果渲染成 cordis.patch.yml 的 MCP 段。
 *
 * **只做字符串拼接**，不写盘、不 spawn、不探测。
 * 与 mcpEntries() 的区别：那个自己拼 env/路径，这个**消费计划**——
 * 保证候选模式下 setup 与计划函数用的是同一份判定。
 *
 * @param {object} plan buildEntrancePlan 的返回值
 * @returns {string} YAML 文本
 */
function renderPlanAsMcpEntries(plan) {
  let out = '# === qq-bridge MCP BEGIN ===\n';
  out += '# 由 scripts/setup-dsh.mjs 维护；这段区块会被整体替换，请勿手工编辑内部条目。\n';
  for (const entry of plan.mcp) {
    out += '- insert:\n';
    out += `    - id: ${entry.id}\n`;
    out += "      name: '@deepseek-ai/dsh-mcp-client'\n";
    out += '      config:\n';
    out += `        serverName: ${entry.serverName}\n`;
    out += '        transport: stdio\n';
    out += `        command: ${yamlSingleQuote(entry.command)}\n`;
    out += '        args:\n';
    for (const a of entry.args) out += `          - ${yamlSingleQuote(a)}\n`;
    const entryEnv = process.platform === 'linux' && entry.id === 'mcp-web-search-safe'
      ? { ...entry.env, DSH_HOME, DSH_PROFILE: PROFILE } : entry.env;
    const envKeys = Object.keys(entryEnv).sort();
    if (envKeys.length > 0) {
      out += '        env:\n';
      for (const k of envKeys) out += `          ${k}: ${yamlSingleQuote(String(entryEnv[k]))}\n`;
    }
    if (entry.toolCallTimeoutMs) out += `        toolCallTimeoutMs: ${entry.toolCallTimeoutMs}\n`;
  }
  out += '# === qq-bridge MCP END ===\n';
  return out;
}

function prepareCordisPatch(sourceText, originalText, { basicRoot = REPO_ROOT, env = null } = {}) {
  const profileDir = path.join(DSH_HOME, 'profiles', PROFILE);
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  const original = originalText ?? (fs.existsSync(patchFile) ? fs.readFileSync(patchFile, 'utf8') : '');
  const source = sourceText ?? original;
  // Repair only the historical invalid *root* [] followed by block operations.
  // A nested [] or a line inside a literal scalar is user data and must survive.
  const repaired = repairBareRootArray(source);
  let doc;
  try { doc = yaml.load(repaired) ?? []; }
  catch (error) { fatal(`failed to parse ${patchFile}; file unchanged: ${error.message}`); }
  if (!Array.isArray(doc)) fatal(`${patchFile} must contain a YAML array; file unchanged`);
  let removed = 0;
  const kept = [];
  for (const operation of doc) {
    if (!operation || typeof operation !== 'object' || Array.isArray(operation)) {
      fatal(`invalid patch operation in ${patchFile}; file unchanged`);
    }
    if (!Object.hasOwn(operation, 'insert')) { kept.push(operation); continue; }
    if (!Array.isArray(operation.insert)) fatal(`insert must be an array in ${patchFile}; file unchanged`);
    const entries = operation.insert.filter((entry) => {
      if (!MANAGED_MCP_IDS.includes(entry?.id)) return true;
      removed++;
      return false;
    });
    // Retain shared insert parents and their selectors/other operation fields.
    if (entries.length || Object.keys(operation).length > 1) kept.push({ ...operation, insert: entries });
  }
  const text = (kept.length ? `${yaml.dump(kept, { lineWidth: -1, noRefs: true })}\n` : '') + mcpEntries({ basicRoot, env });
  return { patchFile, original, text, removed };
}

function patchCordis({ patchFile, original, text, removed }) {
  ensureDir(path.dirname(patchFile));
  // Nothing to do when the file already holds the exact target text (second setup run).
  if (original === text) {
    log(`cordis.patch.yml: 已是目标内容（清理旧条目 ${removed} 条），未改写`);
    return { written: false, backupFile: null };
  }
  const backupFile = backupBeforeOverwrite(patchFile, { log });
  if (backupFile) log(`备份：${backupFile}`);
  else log('备份：无（原文件不存在，无需备份）');
  writeFileAtomic(patchFile, text);
  log(`cordis.patch.yml: MCP 条目已同步（清理旧条目 ${removed} 条，写入 ${MANAGED_MCP_IDS.length} 条）`);
  return { written: true, backupFile };
}

/**
 * 建一个指向本仓库的目录链接（Windows 用 junction，免管理员权限）。
 *
 * 链接已存在时校验指向：指向本仓库 ⇒ 跳过（幂等）；指向别处/悬空 ⇒ 重建。
 * 指向别处说明用户手工挪过文件，这里按"重装"处理并明确打印。
 */
function ensureDirLink(linkPath, targetDir, label) {
  if (!fs.existsSync(targetDir)) fatal(`${label} 源目录不存在: ${targetDir}`);
  ensureDir(path.dirname(linkPath));

  let existing = null;
  try {
    existing = fs.lstatSync(linkPath);
  } catch (error) {
    if (error?.code !== 'ENOENT') fatal(`failed to inspect ${label}: ${error?.message ?? error}`);
  }

  if (existing) {
    // Some Node/Windows builds report Global junctions as plain directories.
    // Compare the native final path with the resolved parent plus leaf name.
    let junction = false;
    try {
      if (sameDir(linkPath, targetDir)) {
        log(`${label} 已存在且指向本仓库: ${linkPath}`);
        return linkPath;
      }
      if (process.platform === 'win32' && existing.isDirectory()) {
        const leaf = path.join(fs.realpathSync.native(path.dirname(linkPath)), path.basename(linkPath));
        junction = path.relative(leaf, fs.realpathSync.native(linkPath)) !== '';
      }
    } catch { /* a dangling symbolic link can still be unlinked */ }
    if (!existing.isSymbolicLink() && !junction) {
      fatal(`${label} 已存在且不是符号链接/junction: ${linkPath}。请先核对原目录后再重跑。`);
    }
    log(`${label} 存在但指向别处/失效，重建: ${linkPath}`);
    if (junction) fs.rmdirSync(linkPath);
    else fs.unlinkSync(linkPath);
  }

  try {
    if (process.platform === 'win32') {
      fs.symlinkSync(targetDir, linkPath, 'junction');
    } else {
      fs.symlinkSync(targetDir, linkPath, 'dir');
    }
    log(`${label} 已创建: ${linkPath}`);
  } catch (e) {
    fatal(`failed to create ${label}: ${e.message}`);
  }
  return linkPath;
}

/**
 * 把仓库里的 bundle 包接进 profile。
 *
 * 两层链接，与 `dsh plugin install`（pnpm）物化出的形态一致：
 *   ~/.dsh/plugins/<name>  → 仓库目录（人工可读的"安装位"）
 *   <profile>/node_modules/<name> → ~/.dsh/plugins/<name>（Node 解析路径）
 * 第二层必须自己建：preset 子行按 profile 目录解析裸说明符
 * （qq-agent-presets/qq-tool-restrict.mjs），缺了它 preset 会整条挂载失败。
 */
function ensureBundle(name) {
  const repoDir = name === 'qq-agent-presets' ? presetBundle : path.join(installBasic, 'plugins', name);
  const linkDir = ensureDirLink(path.join(DSH_HOME, 'plugins', name), repoDir, `bundle ${name} link`);
  ensureDirLink(path.join(DSH_HOME, 'profiles', PROFILE, 'node_modules', name), linkDir, `bundle ${name} node_modules link`);
  return linkDir;
}

function patchProfilePackage(links) {
  const profileDir = path.join(DSH_HOME, 'profiles', PROFILE);
  const pkgFile = path.join(profileDir, 'package.json');
  ensureDir(profileDir);
  const initialBundles = PROFILE === 'web' ? ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] : [];
  let pkg = { name: `dsh-profile-${PROFILE}`, private: true, dependencies: {}, dsh: { profile: { bundles: initialBundles } } };
  if (fs.existsSync(pkgFile)) {
    try {
      pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
    } catch (e) {
      fatal(`failed to parse ${pkgFile}: ${e.message}`);
    }
  }
  pkg.name = pkg.name || `dsh-profile-${PROFILE}`;
  pkg.private = pkg.private !== false;
  if (!pkg.dependencies || typeof pkg.dependencies !== 'object' || Array.isArray(pkg.dependencies)) pkg.dependencies = {};
  pkg.dsh = pkg.dsh || {};
  pkg.dsh.profile = pkg.dsh.profile || {};
  if (!Array.isArray(pkg.dsh.profile.bundles)) pkg.dsh.profile.bundles = [];
  for (const [name, linkDir] of Object.entries(links)) {
    // 两处都在 DSH_HOME 内。使用相对路径，避免 pnpm 把含空格的绝对路径当成版本去远端解析。
    const linkVal = `link:${path.relative(profileDir, linkDir).split(path.sep).join('/')}`;
    if (pkg.dependencies[name] !== linkVal) {
      pkg.dependencies[name] = linkVal;
      log(`package.json dependency ${name} -> ${linkVal}`);
    }
    if (!pkg.dsh.profile.bundles.includes(name)) {
      pkg.dsh.profile.bundles.push(name);
      log(`package.json bundle added: ${name}`);
    }
  }
  const next = `${JSON.stringify(pkg, null, 2)}\n`;
  if (!fs.existsSync(pkgFile) || fs.readFileSync(pkgFile, 'utf8') !== next) {
    backupBeforeOverwrite(pkgFile, { log });
    writeFileAtomic(pkgFile, next);
  }
  log(`profile package.json ensured: ${pkgFile}`);
}

function ensureLocalModeFile() {
  const stateDir = layout.stateDir ?? path.join(REPO_ROOT, 'state');
  const modeFile = path.join(stateDir, 'mode.json');
  if (fs.existsSync(modeFile)) {
    log(`state/mode.json already exists; leave as-is (current mode may be user-configured)`);
    return;
  }
  ensureDir(stateDir);
  // DSH 0.1.5 起不再有 'router-standard' preset；留空表示「用 DSH 自己声明的默认 preset」，
  // 由 bridge.js 的 resolvePresetName() 兜底（硬编码已下线的名字只会换来每次启动的误导性告警）。
  fs.writeFileSync(modeFile, `${JSON.stringify({ mode: 'reserved2', closedAgentPreset: '' }, null, 2)}\n`, 'utf8');
  log(`state/mode.json created with mode=reserved2 (fallback if DSH settings are not available)`);
}

function resolveInstallCli(plan) {
  if (process.env.QQ_BRIDGE_SKIP_DSH_INSTALL === '1') return null;
  if (plan.webHost) return { path: plan.webHost.cli, kind: 'web' };
  const deps = defaultDshCliDeps();
  const resolution = resolveDshCli({ ...deps, asarPath: plan.archive ?? deps.asarPath });
  if (resolution.kind === 'none' || (process.env.DSH_CLI && resolution.kind !== 'env')) {
    fatal('无法定位所选宿主的 DSH CLI，请核对 DSH_CLI。未写入配置。');
  }
  return resolution;
}

function autoInstallProfileBundles(resolution) {
  if (!resolution) return;
  log(`DSH CLI 来源=${resolution.kind}（${resolution.path}）`);
  const outcome = runDshPluginInstall({ cliPath: resolution.path, profile: PROFILE,
    env: { ...process.env, DSH_HOME } });
  for (const line of formatDshPluginInstallReport(outcome, { kind: resolution.kind, profile: PROFILE })) log(line);
  if (!outcome.ok) fatal('DSH 插件安装未完成。配置已写入，请检查 CLI 输出和 profile 后再重试。');
}

function verifyInstallation(patch, links) {
  const actual = fs.readFileSync(patch.patchFile, 'utf8');
  if (actual !== patch.text) throw new Error('cordis.patch.yml 与安装计划不一致');
  const entries = yaml.load(actual).flatMap(op => op.insert ?? []);
  for (const id of MANAGED_MCP_IDS) {
    const matches = entries.filter(entry => entry.id === id);
    if (matches.length !== 1 || !fs.statSync(matches[0].config.args[0]).isFile()) {
      throw new Error('MCP 注册或脚本异常 ' + id);
    }
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(profileDir, 'package.json'), 'utf8'));
  for (const [name, link] of Object.entries(links)) {
    const installed = path.join(profileDir, 'node_modules', name);
    const source = path.join(installBasic, 'plugins', name);
    if (pkg.dsh?.profile?.bundles?.filter(x => x === name).length !== 1 ||
        pkg.dependencies?.[name] !== 'link:' + path.relative(profileDir, link).split(path.sep).join('/') ||
        [installed, link].some(p => !sameDir(source, p))) {
      throw new Error('插件注册或目录指向错误 ' + name);
    }
    const meta = JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8'));
    const resolve = createRequire(path.join(fs.realpathSync.native(installed), 'package.json')).resolve;
    resolve(name === 'qq-mode-console' ? 'qq-mode-schema-rc2' : '@deepseek-ai/schemastery');
    const patches = [meta.dsh?.bundle?.patch].flat();
    if (meta.name !== name || !patches.length || patches.some(p => !Array.isArray(yaml.load(
        fs.readFileSync(path.join(installed, p), 'utf8'))))) throw new Error('插件补丁无效 ' + name);
  }
}

// ── 候选布局开关必须在**任何**文件系统读写之前处理（R4-3b）──────────
// 它只解析参数 + 生成候选条目，然后 exit(0)。
// 放在这里而不是后面：确保候选模式零副作用（不读真实 profile、不写仓库产物、
// 不碰仓库 state、不建 bundle 链接）。
const LAYOUT_ARGS = parseLayoutArgs(process.argv.slice(2));
// **任何**候选开关出现都进候选模式（Codex：不能只给 --print-mcp-entries
// 就静默回落安装主流程 —— 那会真的改仓库）。
if (LAYOUT_ARGS.mode === 'candidate') {
  // 缺项即拒，绝不静默补默认。
  // ── Codex 裁决：候选数据位置**唯一输入是 runtimeDir** ──────────────
  // config/state 一律由计划**派生**，不要求用户必填；
  // 若兼容解析了 --config-file/--state-dir，必须验证与计划派生值**一致**，
  // 不允许「接收后忽略」或「另成一套路径」。
  const missing = [];
  if (LAYOUT_ARGS.projectRoot === null) missing.push('--project-root');
  if (LAYOUT_ARGS.basicRoot === null) missing.push('--basic-root');
  if (LAYOUT_ARGS.runtimeDir === null) missing.push('--runtime-dir');
  if (missing.length > 0) {
    fatal('候选模式缺少必需参数：' + missing.join(' ')
      + '（runtimeDir 是候选数据位置的唯一输入；config/state 由计划派生）');
  }
  // ── 消费**同一份** buildEntrancePlan（Codex：不再独立拼第二套入口计划）──
  // 计划函数是纯的：不写文件、不建登记、不探端口、不 spawn。
  // setup 只负责把它的结果渲染成 YAML。
  const plan = buildEntrancePlan({
    projectRoot: LAYOUT_ARGS.projectRoot,
    basicRoot: LAYOUT_ARGS.basicRoot,
    runtimeDir: LAYOUT_ARGS.runtimeDir,
    // 预览只输出计划派生的桥接路径。不要把父进程变量写入每一份 MCP 配置。
    baseEnv: {}
  });
  // 兼容参数若给了，必须与计划派生值**一致**（不允许接收后忽略）。
  const derivedConfig = String(plan.runtime.configFile);
  const derivedState = String(plan.runtime.stateDir);
  if (LAYOUT_ARGS.configFile !== null && path.relative(derivedConfig, LAYOUT_ARGS.configFile) !== '') {
    fatal('--config-file 与计划派生值不一致：给了 ' + LAYOUT_ARGS.configFile
      + '，派生 ' + derivedConfig + '（runtimeDir 是唯一数据位置输入）');
  }
  if (LAYOUT_ARGS.stateDir !== null && path.relative(derivedState, LAYOUT_ARGS.stateDir) !== '') {
    fatal('--state-dir 与计划派生值不一致：给了 ' + LAYOUT_ARGS.stateDir
      + '，派生 ' + derivedState + '（runtimeDir 是唯一数据位置输入）');
  }
  // 派生值若落在工作副本内一律拒绝。
  for (const [label, value] of [['config', derivedConfig], ['state', derivedState]]) {
    const rel = path.relative(REPO_ROOT, value);
    if (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)) {
      fatal('派生的 ' + label + ' 路径不得指向工作副本内：' + value);
    }
  }
  const candidateEntries = renderPlanAsMcpEntries(plan);
  if (LAYOUT_ARGS.print) {
    process.stdout.write(candidateEntries);
    process.stderr.write('（--basic-root 模式：只输出候选 MCP 条目，未执行安装主流程）\n');
  } else {
    process.stderr.write('（--basic-root 模式：已生成候选条目；未写安装注册，未执行安装主流程）\n');
  }
  process.exit(0);
}

// Validate the existing YAML before changing any presets or configuration.
if (!path.isAbsolute(DSH_HOME)) fatal('DSH_HOME must be an absolute path');
const layout = resolveBridgeHostPaths({ fallbackRoot: REPO_ROOT });
const sameDir = (a, b) => path.relative(fs.realpathSync.native(a), fs.realpathSync.native(b)) === '';
if (!sameDir(layout.projectRoot, REPO_ROOT) ||
    ![REPO_ROOT, path.join(REPO_ROOT, 'Basic')].some(p => sameDir(p, layout.basicRoot))) {
  fatal('请使用当前项目的根入口或 Basic 入口。');
}
const installBasic = layout.basicRoot;
const presetBundle = path.join(installBasic, 'plugins', 'qq-agent-presets');
const profileDir = path.join(DSH_HOME, 'profiles', PROFILE);
const profilePatchFile = path.join(profileDir, 'cordis.patch.yml');
const rawProfilePatch = fs.existsSync(profilePatchFile) ? fs.readFileSync(profilePatchFile, 'utf8') : '';

// F.2：Windows Team 片段。这里只做版本门控和内存合并；写入与 MCP 同步合并成一次
// 原子替换，避免一次 setup 写两次 profile、产生两份冗余备份。
let teamPatch;
try {
  teamPatch = prepareTeamPatchDeployment({
    patchFile: profilePatchFile,
    fragmentFile: path.join(installBasic, TEAM_FRAGMENT_PATH),
    text: rawProfilePatch,
    log,
  });
} catch (error) {
  fatal(`DSH Team 片段部署失败，profile 未改动：${error.message}`);
}

const cli = resolveInstallCli(teamPatch.plan);
if (cli && teamPatch.plan.adapter === 'rc2') {
  try {
    checkDshCliVersion(cli.path, teamPatch.plan.version);
    if (teamPatch.plan.webHost) checkWebPackageManager();
  } catch (err) { fatal(err.message + '。未写入插件配置。'); }
}
if (PROFILE === 'desktop' && !fs.existsSync(path.join(profileDir, 'package.json'))) {
  fatal('请先打开一次 DSH Desktop 初始化 desktop 配置，完全退出后再安装。');
}
const installMcp = { basicRoot: installBasic, env: {
  QQ_BRIDGE_PROJECT_ROOT: layout.projectRoot, QQ_BRIDGE_BASIC_ROOT: installBasic,
  QQ_BRIDGE_CONFIG_FILE: layout.configFile ?? path.join(REPO_ROOT, 'config.json'),
  QQ_BRIDGE_STATE_DIR: layout.stateDir ?? path.join(REPO_ROOT, 'state'),
  QQ_BRIDGE_MODULES_CONFIG: layout.modulesFile, QQ_BRIDGE_SELECTABLE_ROOT: layout.selectableRoot,
  DSH_HOME,
} };
const cordisPatch = prepareCordisPatch(teamPatch.text, rawProfilePatch, installMcp);
// 顶层 await：漏了就会在安装链上拿到未决 Promise 而失败。
await regeneratePresetPatches();
const cordisWrite = patchCordis(cordisPatch);
if (teamPatch.deployed) {
  if (teamPatch.changed) {
    const backup = cordisWrite.backupFile ? `；备份 ${cordisWrite.backupFile}` : '；原文件不存在，无需备份';
    log(`DSH Team 片段：已随本次 profile 写入部署${backup}`);
  } else {
    log('DSH Team 片段：已存在（未改动，未产生备份）');
  }
}
const links = {};
for (const name of BUNDLE_NAMES) links[name] = ensureBundle(name);
patchProfilePackage(links);
reportLegacyPresetDir();
ensureLocalModeFile();
autoInstallProfileBundles(cli);
try { verifyInstallation(cordisPatch, links); }
catch (err) { fatal('安装后复核失败，请检查已写入的配置和链接。' + err.message); }
log(cli ? '安装及文件复核通过。请重启所选 DSH 配置并核对预设和工具列表。'
  : '仅完成配置及链接复核。已显式跳过 CLI，未验证插件安装。');
