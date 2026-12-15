#!/usr/bin/env node
// build-agent-preset-patches.mjs — 把 dsh/agent-presets/<preset>/ 的 preset 源文件
// 渲染成 DSH 0.1.7 的 bundle patch 文件（plugins/qq-agent-presets/presets/<preset>.patch.yml）。
//
// 分工（A 方案第一步，2026-11-27）：
//   渲染逻辑（源 → patch 文本）已经下沉到 src/preset-patch.js —— 因为控制台在 bundle 形态下
//   也要「重新渲染」才能把提示词改动真正装进 DSH，而 runtime 只能引用 src/，不能反向 import scripts/。
//   本脚本只保留**构建侧**职责：落盘路径（BUNDLE_DIR / patchFileFor）、批量生成与 --check 的 CLI 外壳。
//   渲染器不知道「装在哪」，安装位置由这里决定 —— 这是刻意的边界。
//
// 背景（为什么需要「生成」这一步）：
//   0.1.5：preset = ~/.dsh/.agent-presets/<preset>/{preset.yml,agent.cordis.yml} 目录，DSH 扫目录。
//   0.1.7：注册表既不扫目录也不接受 preset 路径，preset 变成一条普通 loader 行
//          （@deepseek-ai/dsh-agent-preset），它的 config.plugins 必须是**内联的行列表**，
//          只能由 bundle 的 patch 文件插入。于是同一份行列表必然存在两种表示：
//            源（人写/控制台改）：dsh/agent-presets/<preset>/{preset.yml,agent.cordis.yml}
//            装（DSH 读）：      plugins/qq-agent-presets/presets/<preset>.patch.yml
//          本脚本是两者之间**唯一**的转换器：源是唯一权威，产物是纯生成物（文件头写明「请勿手工编辑」）。
//          setup-dsh.mjs 在安装时会重新生成；test-agent-preset-patches.mjs 用 --check 钉住不漂移。
//
// 用法：
//   node scripts/build-agent-preset-patches.mjs           # 生成/刷新 patch 文件
//   node scripts/build-agent-preset-patches.mjs --check    # 只校验产物与源一致（不一致 exit 1）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// 渲染器与常量全部来自 src/：**只有这一份实现**，CLI 与运行时用的是同一个函数。
// 注意：src/preset-patch.js 没有任何顶层副作用（不读盘、不写盘），import 它不会触发构建。
import { GUARD_SPECIFIER, PRESETS, presetRowId, renderPatch, REPO_ROOT } from '../src/preset-patch.js';
// 清单解析/校验**直接复用基础层实现**：构建期看到的组合必须与运行期同一条规则，
// 不能各自拼一套宽松/严格的版本（Codex 已复现重复 id、entry 类型、非法语法等差异）。
import { describeModulesStatic, loadModulesConfig } from '../src/app/assemble.mjs';
// 宿主路径解析器：buildPatches 与 collectBuildTimePromptFragments 共用同一份。
// 顶层静态 import 而非函数内动态 import —— 后者只在那个函数作用域可见，
// 导致 buildPatches 里 resolveBridgeHostPaths 未定义（Codex 复核发现的接线断裂）。
import { resolveBridgeHostPaths } from '../src/app/paths.mjs';

// 既有导出原样透传：setup-dsh.mjs / test-agent-preset-patches.mjs / test-xiaoheihe-preset.mjs /
// verify-dsh-020-adaptation.mjs 都据这份清单取用，改名或漏导会直接打断安装链。
export { GUARD_SPECIFIER, PRESETS, presetRowId, renderPatch, REPO_ROOT };

/** bundle 目录：**安装/仓库**侧路径，只属于构建脚本，渲染器不需要知道。 */
export const BUNDLE_DIR = path.join(REPO_ROOT, 'plugins', 'qq-agent-presets');

/**
 * 某个 preset 的产物路径。
 *
 * 为什么接受 bundleRoot：早期实现写死 BUNDLE_DIR，于是 `buildPatches({repoRoot: 临时根})`
 * 只会**读**临时根、却把产物**写**回真实工作区 —— 那让"临时构建"变成"污染工作区"。
 * 现在输出根可显式给出；省略时退回仓库默认（CLI 走这条）。
 *
 * @param {string} name preset 名
 * @param {{bundleRoot?: string}} [options]
 */
export function patchFileFor(name, { bundleRoot = BUNDLE_DIR } = {}) {
  return path.join(bundleRoot, 'presets', `${name}.patch.yml`);
}

/**
 * 收集**已接入模块**贡献的提示片段（构建期）。
 *
 * 与运行期 collectModulePromptFragments() 用**同一套契约**：
 *   · 读 config/modules.jsonc（可选根可用 QQ_BRIDGE_MODULES_CONFIG 覆盖）
 *   · 只看 enabled !== false 的条目
 *   · 模块的 manifest.json 里声明 promptFragments（相对模块目录的路径列表）
 *
 * 为什么不复刻运行期代码：这里只需要"清单 + 静态声明"，不需要 import 模块实现；
 * 而运行期的片段正文来自已就绪模块的 staging.prompts。两者读的文件是同一批。
 *
 * @returns {string[]} 片段原文
 */
export async function collectBuildTimePromptFragments({
  repoRoot = REPO_ROOT,
  preset = null,
  manifestFile,
  basicRoot,
  projectRoot,
  selectableRoot
} = {}) {
  // ── 路径解析与运行期同源（R4-2 Codex 第 6 条）────────────────────────
  // 旧写法两个问题：
  //   ① env 用 **truthiness** 判定 —— 空串会被当成"没设"而静默回默认
  //   ② `path.resolve(env)` 接受**相对值**，与运行期"必须绝对路径"冲突
  //   ③ 目标布局下 Basic 与 Selectable 是兄弟目录，`path.join(repoRoot,'Selectable')`
  //      会看错（repoRoot 若指 Basic 就找不到模块根）
  //
  // 现在统一走 resolveHostPaths / resolveBridgeHostPaths：
  //   · 保留 `repoRoot` 参数的既有语义（= 项目共同父根，默认 REPO_ROOT）
  //   · env 存在性判定，相对/空/NUL 由解析器拒绝
  //   · 目标布局由 QQ_BRIDGE_PROJECT_ROOT / _BASIC_ROOT / _SELECTABLE_ROOT 表达
  // （resolveBridgeHostPaths 已在文件顶层静态 import —— 与 buildPatches 共用同一份，
  //   不再在这里动态 import，否则两个函数会各拿一个作用域，接线容易断）
  // Codex B2/B3：`repoRoot` 必须**保留原始形态**交解析器 ——
  // 旧代码先 `path.resolve(repoRoot)` 会把相对值静默按 cwd 解析，
  // 与"必须绝对路径"的规则相反，且空串也被吞掉。
  //
  // 另外：目标布局下 Basic 与 Selectable 是兄弟目录，`repoRoot` 单独一个
  // 参数无法同时表达二者。因此新增可选 `basicRoot`：
  //   · 不传 → 保持旧语义（repoRoot 既是项目根也是基础根）
  //   · 传了 → repoRoot 作 projectRoot，basicRoot 显式给出
  const hostEnv = {};
  if (basicRoot !== undefined) {
    if (typeof basicRoot !== 'string' || basicRoot.trim() === '' || !path.isAbsolute(basicRoot)) {
      throw new Error('buildAgentPresetPatches: basicRoot 必须是非空绝对路径');
    }
    hostEnv.QQ_BRIDGE_BASIC_ROOT = basicRoot;
  }
  // ── 三个根必须能分开（R4-2 C3）────────────────────────────────────────
  //   projectRoot     Basic 与 Selectable 的共同父（模块根从这里推）
  //   basicRoot       预设**源**所在（basicRoot/dsh/agent-presets）
  //   repoRoot        只是**默认来源**；构建器输出根由调用方另行决定
  // 若只给 repoRoot（旧用法），三者合一，行为与改动前完全一致。
  if (projectRoot !== undefined) {
    if (typeof projectRoot !== 'string' || projectRoot.trim() === '' || !path.isAbsolute(projectRoot)) {
      throw new Error('collectBuildTimePromptFragments: projectRoot 必须是非空绝对路径');
    }
    hostEnv.QQ_BRIDGE_PROJECT_ROOT = projectRoot;
  }
  if (selectableRoot !== undefined) {
    if (typeof selectableRoot !== 'string' || selectableRoot.trim() === '' || !path.isAbsolute(selectableRoot)) {
      throw new Error('collectBuildTimePromptFragments: selectableRoot 必须是非空绝对路径');
    }
    hostEnv.QQ_BRIDGE_SELECTABLE_ROOT = selectableRoot;
  }
  // ⚠ 必须 **process.env 打底、显式入参覆盖**：
  // `resolveBridgeHostPaths` 的 `options.env ?? process.env` 是"有对象就不看 process.env"，
  // 若只传 `{ ...hostEnv }`，等于把 `QQ_BRIDGE_MODULES_CONFIG` /
  // `QQ_BRIDGE_SELECTABLE_ROOT` 等既有 env 通道**整体屏蔽** —— 那是行为变更
  // （verifier 实测：目标布局下设 `QQ_BRIDGE_MODULES_CONFIG` 会静默返回 0 片段，
  //  且因为诊断条件也看这个 env，"设了 env 但没被 honor" 恰好成了唯一不报警的路径）。
  const hostPaths = resolveBridgeHostPaths({
    fallbackRoot: repoRoot,   // 原始值，不预 resolve
    env: { ...process.env, ...hostEnv },   // env 通道保留；显式入参优先覆盖
    entry: 'bridge'           // 构建器不是 MCP，不读 QQ_BRIDGE_ROOT
  });
  const manifestCfg = manifestFile ?? hostPaths.modulesFile;
  const resolvedSelectableRoot = hostPaths.selectableRoot;

  // ── 显式诊断：看起来是目标布局，但调用方没给 basicRoot（Codex B2）───────
  // 目标布局的特征：repoRoot 下有 Basic/ 与 Selectable/ 兄弟目录，
  // 但清单实际在 Basic/config/。只给 repoRoot 时会误定位到 repoRoot/config。
  // 不静默返回 0 片段 —— 那会让"没接入"和"看错路径"长得一样。
  if (manifestFile === undefined
      && process.env.QQ_BRIDGE_MODULES_CONFIG === undefined
      && basicRoot === undefined) {
    const looksTargetLayout = fs.existsSync(path.join(repoRoot, 'Basic'))
      && fs.existsSync(path.join(repoRoot, 'Selectable'))
      && !fs.existsSync(path.join(repoRoot, 'config', 'modules.jsonc'))
      && fs.existsSync(path.join(repoRoot, 'Basic', 'config', 'modules.jsonc'));
    if (looksTargetLayout) {
      throw new Error(
        'buildAgentPresetPatches: 目标布局下必须显式给 basicRoot（或 manifestFile）。'
        + '检测到 repoRoot 下有 Basic/ 与 Selectable/ 兄弟目录，但清单在 Basic/config/；'
        + '只给 repoRoot 会误读 repoRoot/config/modules.jsonc。'
        + '调用示例：collectBuildTimePromptFragments({ repoRoot, basicRoot: <repoRoot>/Basic })'
      );
    }
  }

  // ── 复用运行期的静态装配描述（唯一权威）──────────────────────────────
  // describeModulesStatic 内部走 loadModulesConfig（清单解析/校验）+
  // 与主装配**完全相同**的入口定位、manifest 身份校验和依赖计划（环/硬依赖缺失）。
  // 构建器不再维护第二套近似规则 —— 那正是之前 entry 锚点、entry-missing、
  // id-mismatch、dependency-blocked 四处分叉的根源。
  //
  // 边界（如实说明）：这只看**静态可用性**，不调用 create()/start()。
  // 运行期因缺基础能力或 start() 抛错而 unavailable 的情况，构建期仍会收片段；
  // 这个差异是设计内的，不宣称两侧相等。
  // 传**显式的目标清单路径**，即使它不存在。
  // 传 undefined 会让 loadModulesConfig 回落到默认工作区/环境路径 ——
  // 那等于"临时构建静默读了另一个根的清单"，是 Codex 指出的定位缺陷。
  // loadModulesConfig 对"路径存在但文件不存在"的处理是返回空组合（file:null），
  // 正是我们要的"目标不存在 = 空组合"。
  const { readyEntries } = await describeModulesStatic({
    selectableRoot: resolvedSelectableRoot,
    file: manifestCfg
  });

  const out = [];
  for (const entry of readyEntries.values()) {
    // entryPath 的目录就是模块目录（入口也在其中）
    const moduleDir = path.dirname(entry.entryPath);
    const declFile = path.join(moduleDir, 'manifest.json');
    if (!fs.existsSync(declFile)) continue;
    const decl = JSON.parse(fs.readFileSync(declFile, 'utf8'));
    const list = Array.isArray(decl?.promptFragments) ? decl.promptFragments : [];
    for (const frag of list) {
      const rel = typeof frag === 'string' ? frag : frag?.path;
      const appliesTo = typeof frag === 'string'
        ? null
        : (Array.isArray(frag?.presets) ? frag.presets : null);
      if (typeof rel !== 'string' || rel === '') continue;
      if (preset !== null && appliesTo !== null && !appliesTo.includes(preset)) continue;
      const f = path.join(moduleDir, rel);
      if (!fs.existsSync(f)) continue;
      const body = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n').replace(/\s+$/, '');
      if (body !== '') out.push(body);
    }
  }
  return out;
}

/** 生成（或校验）全部 patch 文件。@returns {{file:string,changed:boolean}[]} */
export async function buildPatches({
  check = false,
  log = () => {},
  // 不设默认值（Codex P1-2）：repoRoot: REPO_ROOT 是正常的显式输入，
  // 必须与「没提供」区分 —— 前者保持「输出根 = <repoRoot>/plugins」契约，
  // 后者才从生效后的 basicRoot 派生。用值相等判定是错的。
  repoRoot,
  basicRoot,
  projectRoot,
  selectableRoot
} = {}) {
  const results = [];

  // ── 先解析出一份**生效后的**宿主上下文（Codex R4-3 P1-1）────────────
  // 旧实现直接看 raw `basicRoot` 参数，于是「只设 env、不传参」时
  // 输出根与源码根都还在旧根上 —— 与 collect 内部已解析的结果分叉。
  // 现在 buildPatches 自己也算一遍（同一个 resolveBridgeHostPaths、
  // 同一套 env 优先级），后续两处都消费它，不另写规则。
  //
  // `repoRoot` **不设默认值**：Codex P1-2 指出「值等于默认常量」不能等同于
  // 「调用方没提供」—— 显式传 `repoRoot: REPO_ROOT` 是正常输入，应保持
  // 「输出根 = <repoRoot>/plugins」的契约。
  const repoRootProvided = repoRoot !== undefined;
  const effectiveRepoRoot = repoRoot ?? REPO_ROOT;

  const buildHostEnv = {};
  if (basicRoot !== undefined) buildHostEnv.QQ_BRIDGE_BASIC_ROOT = basicRoot;
  if (projectRoot !== undefined) buildHostEnv.QQ_BRIDGE_PROJECT_ROOT = projectRoot;
  if (selectableRoot !== undefined) buildHostEnv.QQ_BRIDGE_SELECTABLE_ROOT = selectableRoot;
  const buildHostPaths = resolveBridgeHostPaths({
    fallbackRoot: effectiveRepoRoot,
    env: { ...process.env, ...buildHostEnv },
    entry: 'bridge'
  });
  /** 生效后的基础根 —— 源码根与默认输出根都从它派生。 */
  const effectiveBasicRoot = buildHostPaths.basicRoot;

  // 构建产物必须消费与运行期同源的模块贡献，否则「控制台看到的有效预设」
  // 与「DSH 实际装进去的有效预设」会分叉。
  // 注意 fragments **按预设分别收集**：不同代次的 preset 有不同工具面。
  for (const name of PRESETS) {
    const promptFragments = await collectBuildTimePromptFragments({
      repoRoot: effectiveRepoRoot,
      preset: name,
      basicRoot: effectiveBasicRoot,
      projectRoot: buildHostPaths.projectRoot,
      selectableRoot: buildHostPaths.selectableRoot
    });
    // ── 输出根定位（Codex R4-3 裁决）──────────────────────────────────
    // 优先级：
    //   ① 显式 repoRoot（≠ REPO_ROOT）→ <repoRoot>/plugins/qq-agent-presets
    //      —— 保留既有「显式输出根」契约（含合成 DSH_HOME 构建）
    //   ② 给了 basicRoot → <basicRoot>/plugins/qq-agent-presets
    //      —— 目标布局的默认落点。Codex 明确：默认根从**同一宿主路径上下文的
    //         basicRoot** 取得，不是给路径硬加一段 "Basic"
    //   ③ 都没有 → BUNDLE_DIR（旧布局原落点，行为不变）
    //
    // 三个根**不能合并**：源码根(basicRoot/dsh) / 模块共同父(projectRoot) /
    // 安装输出根(本处)，语义各自独立。
    // ① **调用方显式给了 repoRoot** → <repoRoot>/plugins
    //    —— 注意包括「等于 REPO_ROOT」的情形（P1-2：不能用值相等判定未提供）
    // ② 否则用**已生效的** basicRoot → <basicRoot>/plugins
    //    —— 只设 env 时也生效（P1-1：不能只看 raw 参数）
    // ③ 都没有 → BUNDLE_DIR（旧布局原落点）
    const bundleRoot = repoRootProvided
      ? path.join(effectiveRepoRoot, 'plugins', 'qq-agent-presets')
      : (effectiveBasicRoot !== REPO_ROOT
        ? path.join(effectiveBasicRoot, 'plugins', 'qq-agent-presets')
        : BUNDLE_DIR);
    const file = patchFileFor(name, { bundleRoot });
    // 预设**源**始终在生效后的 basicRoot/dsh/agent-presets
    // （旧布局下它 === REPO_ROOT，行为不变）。
    const content = renderPatch(name, {
      repoRoot: effectiveBasicRoot,
      promptFragments
    });
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    const changed = current !== content;
    if (changed && !check) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content, 'utf8');
    }
    log(`${changed ? (check ? '✗ 需重新生成' : '✓ 已生成') : '· 已是最新'} ${path.relative(REPO_ROOT, file)}`);
    results.push({ file, changed });
  }
  return results;
}

// 直接执行时：默认生成，--check 只校验。
// 这个守卫必须留着：别的模块 import 本文件时**不得**触发任何写盘。
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const results = await buildPatches({ check, log: (line) => console.log(`[preset-patches] ${line}`) });
  const stale = results.filter((r) => r.changed);
  if (check && stale.length > 0) {
    console.error(`[preset-patches] ERROR: ${stale.length} 个 patch 文件与源不一致；请运行 node scripts/build-agent-preset-patches.mjs`);
    process.exit(1);
  }
  console.log('[preset-patches] Done');
}
