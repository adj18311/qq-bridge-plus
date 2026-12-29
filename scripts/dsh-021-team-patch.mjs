// Choose a verified Team adapter before editing the profile. Keep the legacy file
// name for setup/import compatibility. Merge in memory before the combined
// MCP/profile write. A managed upgrade must never replace user Team config.
import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { discoverDshAsar, readDshVersionFromAsar, readDshAsarEntry } from './dsh-asar.mjs';
import { backupBeforeOverwrite, writeFileAtomic } from './file-io.mjs';

export const TEAM_ENTRY_ID = 'tool-agent-team';
export const FILTER_ENTRY_ID = 'qq-native-team-filter';
export const TEAM_FRAGMENT_PATH = 'plugins/qq-agent-presets/compat/dsh-021-team.patch.yml';
export const SKIP_ENV = 'QQ_SKIP_021_TEAM_PATCH';
export const FORCE_ENV = 'QQ_FORCE_021_TEAM_PATCH';
export const DSH_021_MINIMUM = Object.freeze({ major: 0, minor: 2, patch: 1 });

const VERSION_PATTERN = /^\s*v?(\d+)\.(\d+)\.(\d+)(?:[+-][0-9A-Za-z.-]+)?\s*$/;

/**
 * Parse a DSH version string.
 *
 * Only the numeric major.minor.patch takes part in the gate: the deployed desktop
 * build is `0.2.1-rc.2`, and strict SemVer precedence would rank that *below* 0.2.1,
 * which is the exact build this fragment targets. Prerelease/build suffixes of the
 * same numeric version are therefore treated as that version on purpose.
 */
export function parseDshVersion(raw) {
  if (typeof raw !== 'string') return null;
  const match = VERSION_PATTERN.exec(raw);
  if (!match) return null;
  const version = {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    raw: raw.trim(),
  };
  if (![version.major, version.minor, version.patch].every(Number.isSafeInteger)) return null;
  return version;
}

export function compareDshVersions(a, b) {
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] - b[key];
  }
  return 0;
}

export function isDshAtLeast(version, minimum = DSH_021_MINIMUM) {
  return Boolean(version) && compareDshVersions(version, minimum) >= 0;
}

/**
 * Read the installed DSH version from the desktop ASAR.
 * Never guesses: an unreadable archive/metadata yields `{ status: 'unavailable', reason }`.
 */
export function detectDshVersion({ archive, env = process.env } = {}) {
  const asar = archive ?? env.DSH_INSTALL_ASAR ?? discoverDshAsar();
  if (!asar) {
    return {
      status: 'unavailable',
      reason: '找不到 DSH 安装包 app.asar（DSH 未运行、非 Windows 桌面版，或未设置 DSH_INSTALL_ASAR）',
    };
  }
  let read;
  try {
    read = readDshVersionFromAsar(asar);
  } catch (error) {
    return { status: 'unavailable', reason: `无法读取 ASAR：${error.message}`, archive: asar };
  }
  if (!read.version) {
    return { status: 'unavailable', reason: `ASAR 里没有版本信息（${read.problem}）`, archive: asar };
  }
  const parsed = parseDshVersion(read.version);
  if (!parsed) {
    return { status: 'unavailable', reason: `版本号无法解析：${JSON.stringify(read.version)}`, archive: asar };
  }
  return { status: 'detected', version: read.version, parsed, source: read.source, archive: asar };
}

function envEnabled(env, name) {
  const value = String(env?.[name] ?? '').trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'yes';
}

// Version enables a candidate adapter, not deployment. The ASAR package and
// plugin file are checked separately before any profile change.
// Keep the existing managed ID / filter filename on upgrades. The official
// Exact releases with the same Team API. The host, CLI and Team package must still match.
const RC_TEAM = /^(?:0\.3\.0-rc\.?[235]|0\.4\.0-rc\.?1)$/;
const LEGACY_PACKAGE = '@deepseek-ai/dsh-experimental-tool-agent-team';
const RC2_PACKAGE = '@deepseek-ai/dsh-tool-agent-team';
const BLOCKED = (reason) => ({ deploy: false, blocked: true, forced: false, reason });
export function planTeamPatchDeployment({ versionInfo, archive, env = process.env } = {}) {
  const info = versionInfo ?? detectDshVersion({ archive, env });
  const parsed = info?.status === 'detected' && parseDshVersion(info.version);
  if (!parsed) return BLOCKED('无法确认 DSH 版本：' + (info?.reason ?? '版本不可用'));
  const version = parsed.raw.replace(/^v/, '');
  if (/^0\.(?:1\.(?:[7-9]|[1-9]\d+)|2\.0)(?:[-+].*)?$/.test(version)) {
    return { deploy: false, forced: false, version, reason: 'DSH ' + version + ' 早于此 Team 适配' };
  }
  const rc2 = RC_TEAM.test(version);
  if (!rc2 && !/^0\.2\.[12](?:[-+].*)?$/.test(version)) return BLOCKED('未支持的 DSH Team 版本 ' + version);
  if (envEnabled(env, SKIP_ENV) || envEnabled(env, FORCE_ENV)) {
    return BLOCKED('不允许跳过或强制覆盖 Team 适配；请取消 ' + SKIP_ENV + ' 和 ' + FORCE_ENV);
  }
  const packageName = rc2 ? RC2_PACKAGE : LEGACY_PACKAGE;
  return { deploy: true, forced: false, version, source: info.source, packageName,
    adapter: rc2 ? 'rc2' : 'legacy', archive: info.archive ?? archive ?? env.DSH_INSTALL_ASAR,
    reason: 'DSH ' + version + ' → ' + packageName };
}

function checkAdapter(plan, fragmentFile) {
  if (!plan.archive) throw new Error('Team 适配：缺少 ASAR，无法确认 ' + plan.packageName);
  const base = 'dsh/node_modules/' + plan.packageName + '/';
  const meta = JSON.parse(readDshAsarEntry(plan.archive, base + 'package.json') ?? 'null');
  if (meta?.name !== plan.packageName || meta.version !== plan.version) {
    throw new Error('Team 适配：缺包或身份不符，需要 ' + plan.packageName + '@' + plan.version);
  }
  if (!plan.webHost && plan.adapter === 'rc2' &&
      (meta.main?.replace(/^\.\//, '') !== 'lib/index.js' ||
       !readDshAsarEntry(plan.archive, base + 'lib/index.js')?.trim())) {
    throw new Error('Team 适配：桌面端原生插件入口缺失或不匹配');
  }
  const file = plan.adapter === 'rc2'
    ? path.join(path.dirname(fragmentFile), 'dsh-030rc2-team.patch.yml') : fragmentFile;
  const text = readTeamFragment(file);
  const fragment = parseTeamFragment(text);
  if (!isDeepStrictEqual(fragment.filterEntry, managedFilter(plan.adapter))) {
    throw new Error('Team 适配：片段与所选宿主不匹配');
  }
  for (const plugin of [path.basename(fragment.filterEntry.name), 'qq-team-tools-context.mjs']) {
    if (!fs.statSync(path.join(path.dirname(file), '..', plugin)).isFile()) {
      throw new Error('Team 适配：插件文件无效 ' + plugin);
    }
  }
  return text;
}

export function stripBom(text) {
  return String(text ?? '').replace(/^\uFEFF/, '');
}

/**
 * Remove the historical invalid root `[]` when block operations follow it.
 * A nested `[]` or a line inside a literal scalar is user data and must survive.
 */
export function repairBareRootArray(text) {
  const source = stripBom(text);
  const lines = source.split(/\r?\n/);
  const first = lines.findIndex((line) => line.trim() && !line.trimStart().startsWith('#'));
  if (first >= 0 && lines[first].trim() === '[]'
      && lines.slice(first + 1).some((line) => /^-\s/.test(line))) {
    // Only normalize line endings when the repair itself is needed; otherwise the
    // caller's bytes (including mixed endings) stay untouched.
    const newline = source.includes('\r\n') ? '\r\n' : '\n';
    lines.splice(first, 1);
    return lines.join(newline);
  }
  return source;
}

function parsePatchArray(text, label) {
  let doc;
  try {
    doc = yaml.load(text);
  } catch (error) {
    throw new Error(`${label} 不是合法 YAML：${error.message}`);
  }
  const operations = doc ?? [];
  if (!Array.isArray(operations)) throw new Error(`${label} 顶层必须是 YAML 数组`);
  for (const operation of operations) {
    if (!operation || typeof operation !== 'object' || Array.isArray(operation)) {
      throw new Error(`${label} 含非对象条目：${JSON.stringify(operation)}`);
    }
    if (Object.hasOwn(operation, 'insert') && !Array.isArray(operation.insert)) {
      throw new Error(`${label} 的 insert 必须是数组`);
    }
  }
  return operations;
}

/**
 * Read the two facts that decide the merge: is `tool-agent-team` already disabled,
 * and is `qq-native-team-filter` already inserted? Throws on malformed patches so a
 * bad profile is never "repaired" by guessing.
 */
export function inspectTeamPatch(text) {
  const operations = parsePatchArray(stripBom(text), 'profile patch');
  let hasDisable = false;
  let filterCount = 0;
  let filterEntry = null;
  for (const operation of operations) {
    if (operation.id === TEAM_ENTRY_ID && operation.disabled === true) hasDisable = true;
    for (const entry of operation.insert ?? []) {
      if (entry?.id !== FILTER_ENTRY_ID) continue;
      filterCount += 1;
      filterEntry ??= entry;
    }
  }
  return { operations: operations.length, hasDisable, hasFilter: filterCount > 0, filterCount, filterEntry };
}

/** Parse the checked-in fragment and extract the two operations appended on demand. */
export function parseTeamFragment(fragmentText) {
  const operations = parsePatchArray(stripBom(fragmentText), 'Team 片段');
  const disableOp = operations.find((operation) => operation.id === TEAM_ENTRY_ID && operation.disabled === true);
  if (!disableOp) throw new Error(`Team 片段缺少 "${TEAM_ENTRY_ID}" 的 disabled: true 操作`);
  const insertOp = operations.find((operation) => Array.isArray(operation.insert)
    && operation.insert.some((entry) => entry?.id === FILTER_ENTRY_ID));
  if (!insertOp) throw new Error(`Team 片段缺少插入 ${FILTER_ENTRY_ID} 的操作`);
  const filterEntry = insertOp.insert.find((entry) => entry?.id === FILTER_ENTRY_ID);
  const clone = (value) => JSON.parse(JSON.stringify(value));
  return { disableOp: clone(disableOp), insertOp: clone(insertOp), filterEntry: clone(filterEntry) };
}

function managedFilter(adapter) {
  const rc2 = adapter === 'rc2';
  return {
    id: FILTER_ENTRY_ID,
    name: rc2 ? 'qq-agent-presets/qq-native-team-filter-rc2.mjs' : 'qq-agent-presets/qq-native-team-filter.mjs',
    config: rc2 ? {} : { freshProvider: 'spawn', forkProvider: 'fork' },
  };
}

const exactDisable = { id: TEAM_ENTRY_ID, disabled: true };
const conflict = (why) => { throw new Error('Team 适配归属不明，暂停迁移：' + why); };
function managedState(operations) {
  let disabled = -1;
  let filter = -1;
  for (const [index, op] of operations.entries()) {
    if (op.id === TEAM_ENTRY_ID) {
      if (disabled >= 0 || !isDeepStrictEqual(op, exactDisable)) conflict('重复或自定义 tool-agent-team 操作');
      disabled = index;
    }
    if (op.id === FILTER_ENTRY_ID) conflict('额外的过滤器覆盖项');
    for (const entry of op.insert ?? []) {
      const name = entry?.name;
      if (entry?.id !== FILTER_ENTRY_ID) {
        if (entry?.id === TEAM_ENTRY_ID || [RC2_PACKAGE, LEGACY_PACKAGE, managedFilter('rc2').name,
          managedFilter('legacy').name].includes(name)) conflict('另有团队工具或过滤器');
        continue;
      }
      if (filter >= 0 || !isDeepStrictEqual(op, { insert: [entry] })
          || !['legacy', 'rc2'].some((key) => isDeepStrictEqual(entry, managedFilter(key)))) {
        conflict('重复过滤器，或插件路径、配置、插入位置存在自定义差异');
      }
      filter = index;
    }
  }
  if (filter >= 0 && filter !== disabled + 1 || filter >= 0 && disabled < 0) {
    conflict('过滤器不在桥接管理的相邻操作内');
  }
  return { disabled, filter };
}

// Old setup re-dumps the profile, stripping comments. Only its exact pair of
// adjacent operations identifies the managed adapter. Never rewrite mixed ops.
export function mergeTeamPatch(originalText, fragmentText) {
  const source = stripBom(originalText);
  const repaired = repairBareRootArray(source);
  const fragment = parseTeamFragment(fragmentText);
  const template = parsePatchArray(fragmentText, 'Team 片段');
  if (template.length !== 2 || managedState(template).filter !== 1) conflict('片段操作不完整');
  const operations = parsePatchArray(repaired, 'profile patch');
  const { disabled, filter } = managedState(operations);
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const render = (ops) => yaml.dump(ops, { lineWidth: -1, noRefs: true }).replace(/\n/g, newline);
  let text = repaired;
  let action = 'unchanged';
  if (filter >= 0) {
    if (!isDeepStrictEqual(operations[filter], fragment.insertOp)) {
      const pair = operations.slice(disabled, filter + 1);
      const block = render(pair).trimEnd();
      const at = repaired.indexOf(block);
      const after = repaired.slice(at + block.length);
      if (at < 0 || (at && repaired[at - 1] !== '\n') || repaired.lastIndexOf(block) !== at
          || (after && !after.startsWith(newline))) conflict('桥接片段格式、注释或内容不符');
      text = repaired.slice(0, at) + render(template).trimEnd() + after;
      operations[filter] = fragment.insertOp;
      action = 'migrated';
    }
  } else {
    // A standalone disable may have been intentional: never commandeer it.
    if (disabled >= 0) conflict('仅有原生工具禁用项，未确认由桥接管理');
    if (!operations.length) text = text.replace(/^[ \t]*\[\][ \t]*$/m, '');
    const separator = !text ? '' : text.endsWith(newline) ? newline : newline + newline;
    text += separator + '# === qq-bridge Team adaptation (managed by scripts/setup-dsh.mjs) ===' + newline + render(template);
    operations.push(...template);
    action = 'inserted';
  }
  if (!isDeepStrictEqual(parsePatchArray(text, 'merged profile'), operations)) conflict('合并后出现预期外差异');
  return { text, changed: text !== source, diagnostics: {
    action, addedDisable: disabled < 0, addedFilter: filter < 0,
    alreadyDisabled: disabled >= 0, alreadyFiltered: filter >= 0,
    filterCount: filter >= 0 ? 1 : 0,
    operationsBefore: operations.length - (filter < 0 ? 2 : 0), operationsAfter: operations.length,
  } };
}

function readPatchIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return '';
    throw new Error(`无法读取 profile patch：${file}（${error?.code ?? error?.message}）`, { cause: error });
  }
}

function readTeamFragment(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`DSH Team 片段文件缺失或不可读：${file}（${error?.code ?? error?.message}）；拒绝静默跳过`, { cause: error });
  }
}

/**
 * Gate + read + merge, but never write. setup-dsh.mjs combines `text` with the MCP
 * sync so one setup run rewrites the profile at most once.
 */
export function prepareTeamPatchDeployment({
  patchFile,
  fragmentFile,
  text,
  versionInfo,
  archive,
  env = process.env,
  log = () => {},
} = {}) {
  if (typeof patchFile !== 'string' || !patchFile) throw new Error('prepareTeamPatchDeployment: patchFile 必填');
  if (typeof fragmentFile !== 'string' || !fragmentFile) throw new Error('prepareTeamPatchDeployment: fragmentFile 必填');
  const plan = planTeamPatchDeployment({ versionInfo, archive, env });
  if (plan.blocked) throw new Error(plan.reason);
  if (!plan.deploy) {
    log(`DSH Team 片段：跳过（${plan.reason}）`);
    return { deployed: false, changed: false, plan, text: text ?? readPatchIfExists(patchFile), diagnostics: null };
  }
  log(`DSH Team 片段：${plan.reason}`);
  const fragmentText = checkAdapter(plan, fragmentFile);
  const original = text ?? readPatchIfExists(patchFile);
  const merge = mergeTeamPatch(original, fragmentText);
  if (merge.changed) {
    const parts = merge.diagnostics.action === 'migrated' ? ['managed filter → ' + plan.adapter] : [];
    if (merge.diagnostics.addedDisable) parts.push(`disabled: true（${TEAM_ENTRY_ID}）`);
    if (merge.diagnostics.addedFilter) parts.push(FILTER_ENTRY_ID);
    log(`DSH Team 片段：需要部署（更新 ${parts.join(' + ')}）`);
  } else {
    log('DSH Team 片段：已部署且完整（disable + filter 均在），未改动（幂等）');
  }
  return { deployed: true, changed: merge.changed, plan, text: merge.text, diagnostics: merge.diagnostics };
}

/**
 * Standalone deployment: same gate/merge as prepare, plus timestamped backup and
 * atomic replacement. setup-dsh.mjs uses prepare + its combined write instead, so a
 * single run does not rewrite the profile twice.
 */
export function deployTeamPatch(options = {}) {
  const { patchFile, log = () => {} } = options;
  const prepared = prepareTeamPatchDeployment(options);
  if (!prepared.deployed || !prepared.changed) {
    return { ...prepared, written: false, backupFile: null };
  }
  fs.mkdirSync(path.dirname(patchFile), { recursive: true });
  const backupFile = backupBeforeOverwrite(patchFile, { log });
  if (backupFile) log(`备份：${backupFile}`);
  else log('备份：无（原文件不存在，无需备份）');
  writeFileAtomic(patchFile, prepared.text);
  log(`DSH Team 片段：已写入 ${patchFile}`);
  return { ...prepared, written: true, backupFile };
}
