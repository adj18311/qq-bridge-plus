// 仿真 preset 的 bundle patch 渲染器（DSH 0.1.7+ 的 preset 装配形态）。
//
// 为什么这份实现在 src/ 而不是 scripts/：
//   仓库的分层方向是「runtime 引用 src、scripts 引用 src」，**不允许** src 反向 import scripts。
//   控制台在 bundle 形态下改提示词时，要走「重新渲染 → 写进 DSH_HOME 的 bundle 目录」这条路
//   （A 方案），也就是 src/bridge.js 在运行时要用同一个渲染器。渲染器只能下沉到这里。
//   scripts/build-agent-preset-patches.mjs 因此退化成薄壳：CLI + 落盘路径 + --check。
//
// 背景（为什么需要「生成」这一步）：
//   0.1.5：preset = ~/.dsh/.agent-presets/<preset>/{preset.yml,agent.cordis.yml} 目录，DSH 扫目录。
//   0.1.7：注册表既不扫目录也不接受 preset 路径，preset 变成一条普通 loader 行
//          （@deepseek-ai/dsh-agent-preset），它的 config.plugins 必须是**内联的行列表**，
//          只能由 bundle 的 patch 文件插入。于是同一份行列表必然存在两种表示：
//            源（人写/控制台改）：<repo>/dsh/agent-presets/<preset>/{preset.yml,agent.cordis.yml}
//            装（DSH 读）：      <DSH_HOME>/plugins/qq-agent-presets/presets/<preset>.patch.yml
//          本模块是两者之间**唯一**的转换器：源是唯一权威，产物是纯生成物（文件头写明「请勿手工编辑」）。
//
// 职责边界（重要）：本模块只**渲染**，不写盘、不知道「装在哪」。
//   bundle 目录由调用方决定 —— 构建脚本写仓库里的 plugins/qq-agent-presets/presets/，
//   运行时则写 DSH_HOME 下同名位置。把 BUNDLE_DIR 搬进来会让这个模块同时知道两个安装位置，
//   那正是「产物写错地方、DSH 读不到」这类静默失效的来源。
//
// 依赖闭包刻意保持极小：fs / path / url / js-yaml。无网络、无全局态、同步、确定性 ——
// 同样的源必然渲染出同样的字节（渲染产物有逐字节契约，测试用 --check 钉住）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * 默认仓库根：本文件在 src/ 下，上一级即仓库根。
 *
 * 几乎所有调用方都在仓库里跑，用默认值即可；需要指向别处的调用方（夹具仓库、DSH_HOME 侧）
 * 显式传 { repoRoot } —— 注入的是**根**，不是各子目录，避免出现「一半路径可注入」的半吊子状态。
 */
export const REPO_ROOT = path.resolve(__dirname, '..');

/** 由桥接托管的两个 preset（顺序即 patch 层顺序）。 */
export const PRESETS = ['qq-chat', 'qq-chat-v2'];

/** preset 行 id：与 config.id（桥接解析的 preset 名）区分开，方便在 profile patch 里按行定位。 */
export function presetRowId(name) {
  return `preset-${name}`;
}

/**
 * 守卫行的引用方式：从 profile 目录可解析的裸说明符。
 *
 * 子行 name 按声明它的 loader 上下文解析（profile 目录），不是按 patch 文件或 preset 目录；
 * bundle patch 的「相对路径锚定」只作用于 insert 行自身（见 dsh-app-boot 的
 * anchorInsertedPluginNames），走不进 preset 行的 config.plugins。因此这里用
 * `<bundle 包名>/<子路径>`：profile package.json 以 link: 依赖声明该包，
 * node_modules junction 由 setup-dsh.mjs 或 dev_heal_links 维护。
 */
export const GUARD_SPECIFIER = 'qq-agent-presets/qq-tool-restrict.mjs';

/** 源里允许出现的相对行名 → 新机制下的等价引用。其它相对名一律报错（避免静默装不上）。 */
export const RELATIVE_ROW_REWRITES = new Map([
  ['./qq-tool-restrict.mjs', GUARD_SPECIFIER],
]);

/** 某个 preset 的**源**目录（仓库里人写的那份）。 */
export function sourceDirFor(name, { repoRoot = REPO_ROOT } = {}) {
  return path.join(repoRoot, 'dsh', 'agent-presets', name);
}

export function readYaml(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`读取失败 ${file}：${error?.message ?? error}`);
  }
  return parseYaml(text, file);
}

/**
 * 解析一段 YAML 文本（不读盘）。错误文案带上来源标签，便于把「候选内容解析失败」
 * 与「磁盘上的源文件坏了」区分开 —— 前者是用户输入问题，后者是仓库状态问题。
 */
export function parseYaml(text, label = 'YAML 文本') {
  try {
    return yaml.load(text);
  } catch (error) {
    throw new Error(`${label} 不是合法 YAML：${error?.message ?? error}`);
  }
}

/**
 * 校验并改写行列表：只允许已知的相对行名（守卫），其余相对名视为错误。
 * @param {unknown} rows agent.cordis.yml 解析出的行列表
 * @param {string} preset preset 名（诊断用）
 * @returns {object[]} 可写进 patch 的行列表（深拷贝后的新对象）
 */
export function normalizeRows(rows, preset) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(`${preset}: agent.cordis.yml 必须是「非空的插件行列表」（顶层数组）`);
  }
  const seen = new Set();
  const walk = (list, at) => list.map((row, index) => {
    const label = `${preset}: ${at} 第 ${index + 1} 行`;
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`${label} 不是插件行（应为带 name 的映射）`);
    if (typeof row.name !== 'string' || row.name === '') throw new Error(`${label} 缺少 name`);
    if (typeof row.id !== 'string' || row.id === '') throw new Error(`${label} 缺少 id`);
    if (seen.has(row.id)) throw new Error(`${preset}: 行 id 重复：${row.id}`);
    seen.add(row.id);
    const next = { ...row };
    if (next.name.startsWith('.') || path.isAbsolute(next.name)) {
      const rewrite = RELATIVE_ROW_REWRITES.get(next.name);
      if (rewrite === undefined) {
        throw new Error(`${label}: 相对/绝对插件名 ${JSON.stringify(next.name)} 在 0.1.7 下会按 profile 目录解析，`
          + '必须改写为「bundle 包名/子路径」或去掉；请在本文件顶部的 RELATIVE_ROW_REWRITES 里显式登记改写规则');
      }
      next.name = rewrite;
    }
    if (row.group === true) {
      if (!Array.isArray(row.config)) throw new Error(`${label} 是 group 行但 config 不是行列表`);
      next.config = walk(row.config, `${at}/${row.id}`);
    }
    return next;
  });
  const normalized = walk(rows, 'plugins');
  for (const required of ['persona', 'qq-tool-restrict']) {
    if (!seen.has(required)) throw new Error(`${preset}: 行列表缺少 ${required} 行（安全/人格边界不允许缺失）`);
  }
  return normalized;
}

/**
 * 渲染一个 preset 的 patch 文件**内容**（不写盘）。
 *
 * `source` 是「候选源文本」：控制台保存提示词时，新内容还没落盘，必须先按**新内容**渲染出
 * bundle 产物并校验通过，才能去备份、写源文件、写 bundle。只传 repoRoot 是不够的 ——
 * 那会读到磁盘上的**旧**源，渲染出旧产物，把「改完没生效」重新做成静默失效。
 * 给了 source 就**完全不读** agent.cordis.yml；preset.yml（name/description/order 元数据）仍读磁盘，
 * 因为改提示词不改这些字段。
 *
 * @param {string} name preset 名
 * @param {{repoRoot?: string, source?: string, promptFragments?: string[]}} [options]
 *   repoRoot        默认仓库根（夹具仓库/别处的源树显式传入）
 *   source          候选 agent.cordis.yml 文本，给了就替代磁盘上的那一份
 *   promptFragments 可选模块贡献的提示片段（与运行期**同一套契约**）。
 *                   构建产物必须与运行期给出同样的有效预设，否则"GET 能看到、
 *                   DSH 实际装进去却看不到"就是分叉。
 * @returns {string} 可直接写进 <bundle>/presets/<name>.patch.yml 的文本
 */
export function renderPatch(name, { repoRoot = REPO_ROOT, source, promptFragments = [] } = {}) {
  const dir = sourceDirFor(name, { repoRoot });
  const meta = readYaml(path.join(dir, 'preset.yml'));
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error(`${name}: preset.yml 必须是映射`);
  for (const field of ['name', 'description', 'order']) {
    if (meta[field] === undefined) throw new Error(`${name}: preset.yml 缺少 ${field}`);
  }
  const plugins = normalizeRows(
    source === undefined || source === null
      ? readYaml(path.join(dir, 'agent.cordis.yml'))
      : parseYaml(String(source), `${name}: 候选 agent.cordis.yml`),
    name,
  );
  // 模块片段注入：与运行期 collectModulePromptFragments() 用同一份原文，
  // 追加在 persona.prefix 末尾（与 GET 时的合成顺序一致），保证
  // 「控制台看到的有效预设」与「DSH 实际装进去的有效预设」逐字相同。
  const fragments = Array.isArray(promptFragments)
    ? promptFragments.map((f) => String(f ?? '').replace(/\r\n/g, '\n').replace(/\s+$/, '')).filter((f) => f !== '')
    : [];
  if (fragments.length > 0 && Array.isArray(plugins)) {
    // persona 正文在**插件行**的 config.prefix 里（不是 config.persona.prefix）——
    // 结构由 normalizeRows 决定，改这里前先跑 node scripts/dbg-struct.mjs 看真实形状。
    let injected = 0;
    for (const row of plugins) {
      const cfg = row && row.config;
      if (!cfg || typeof cfg.prefix !== 'string') continue;
      // 只往 persona 那一行注入（它带 suffix，是人格层）
      if (typeof cfg.suffix !== 'string') continue;
      cfg.prefix = cfg.prefix.replace(/\s+$/, '') + '\n\n' + fragments.join('\n\n') + '\n';
      injected += 1;
    }
    if (injected === 0) {
      // 找不到 persona 行说明结构变了：宁可失败也不静默丢片段
      throw new Error(`${name}: 找不到 persona 插件行，无法注入模块片段（结构可能已变化）`);
    }
  }
  const row = {
    id: presetRowId(name),
    name: '@deepseek-ai/dsh-agent-preset',
    config: {
      id: name,
      name: meta.name,
      description: meta.description,
      order: meta.order,
      plugins,
    },
  };
  // 产物带头注释，且**逐字节**是对外契约（test-agent-preset-patches.mjs 的 --check 依赖它）：
  // 迁移到 src/ 时刻意保留原来的文案与行序，一个字都别顺手改。
  const header = [
    `# 本文件由 scripts/build-agent-preset-patches.mjs 生成，请勿手工编辑。`,
    `# 源：dsh/agent-presets/${name}/preset.yml + agent.cordis.yml（人格正文与工具面都在那里改）。`,
    `# 作用：把 ${name} 作为一条 @deepseek-ai/dsh-agent-preset 行插入 profile（DSH 0.1.7+ 的 preset 机制）。`,
    `# 守卫行 qq-tool-restrict 用裸说明符 ${GUARD_SPECIFIER}：子行 name 按 profile 目录解析，`,
    `# 该包以 link: 依赖注册在 profile package.json（node_modules junction 由 setup-dsh.mjs 维护）。`,
    '',
  ].join('\n');
  // lineWidth: -1 —— 长行不折行，产物与源逐字对应，diff 只反映真实改动。
  return `${header}${yaml.dump([{ insert: [row] }], { lineWidth: -1, noRefs: true })}`;
}
