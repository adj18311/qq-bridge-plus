// Offline bundle helper. Validate original archives, then let the standard client installer run npm.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const hash = (alg, bytes) => createHash(alg).update(bytes).digest('hex');
const ensure = (ok, message) => { if (!ok) throw new Error(message); };

function inventory(verifyAll) {
  const rows = new Map();
  const names = new Set();
  const text = readFileSync(join(root, 'SHA256SUMS.txt'), 'utf8').trimEnd();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})  ([^:\\\r\n]+)$/.exec(line);
    ensure(match && match[2].split('/').every(p => p && p !== '.' && p !== '..'), '校验清单格式错误');
    const [, sha, file] = match;
    ensure(!names.has(file.toLowerCase()), '校验清单有重复条目');
    rows.set(file, sha);
    names.add(file.toLowerCase());
  }
  function check(file) {
    const full = join(root, file);
    ensure(rows.has(file) && existsSync(full) && lstatSync(full).isFile(), '文件缺失或不是普通文件：' + file);
    const bytes = readFileSync(full);
    ensure(hash('sha256', bytes) === rows.get(file), '文件内容不符：' + file);
    return bytes;
  }
  if (verifyAll) {
    for (const file of rows.keys()) check(file);
    console.log('文件校验通过，共 ' + rows.size + ' 项。');
  }
  return check;
}

function main(args) {
  const verify = args.length === 1 && args[0] === '--verify';
  ensure(verify || args.length === 0, '用法：install-offline.cmd [--verify]');
  ensure(process.platform === 'win32', '此安装入口仅支持 Windows。');
  const [major, minor] = process.versions.node.split('.').map(Number);
  ensure(major > 22 || major === 22 && minor >= 13, '请使用 Node.js 22.13.0 或更新版。');
  if (!verify) ensure(!existsSync(join(root, 'node_modules')), '检测到已有 node_modules，已停止以保留现有安装。请使用全新解压目录。');
  const check = inventory(verify);
  for (const file of ['package.json', 'scripts/install-client-offline.ps1', 'scripts/patch-snowluma-sdk.mjs', 'scripts/install-bundle.mjs']) check(file);
  const lock = JSON.parse(check('package-lock.json'));
  const required = new Set();
  for (const [path, data] of Object.entries(lock.packages)) {
    if (!path || data.dev) continue;
    ensure(/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(data.integrity), '锁文件缺少完整性摘要：' + path);
    const hex = Buffer.from(data.integrity.slice(7), 'base64').toString('hex');
    ensure(hex.length === 128, '锁文件摘要长度异常');
    required.add(hex);
  }
  const cache = new Map();
  for (const item of JSON.parse(check('offline/index.json'))) {
    ensure(/^[a-f0-9]{64}$/.test(item.sha256), '离线归档名称错误');
    const bytes = check('offline/' + item.sha256 + '.tgz');
    ensure(hash('sha256', bytes) === item.sha256, '归档名称与内容不符');
    const hex = hash('sha512', bytes);
    ensure(required.delete(hex), '离线归档重复或与锁文件不匹配');
    cache.set(hex, bytes);
  }
  ensure(cache.size && !required.size, '离线归档不完整，请核对发行包。');
  console.log('离线依赖校验通过，共 ' + cache.size + ' 个归档。');
  if (verify) return;

  const staging = mkdtempSync(join(tmpdir(), 'qq-bridge-install-'));
  const cacheDir = join(staging, 'cache');
  for (const [hex, bytes] of cache) {
    const dst = join(cacheDir, '_cacache', 'content-v2', 'sha512', hex.slice(0,2), hex.slice(2,4), hex.slice(4));
    mkdirSync(dirname(dst), { recursive: true });
    writeFileSync(dst, bytes, { flag: 'wx' });
  }
  const work = join(staging, 'work');
  console.log('本次工作目录：' + work);
  const ps = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  // A parent PowerShell 7 may export its own modules ahead of Windows PowerShell 5.1.
  // Scope the built-in module path to this installer child only.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'psmodulepath'));
  env.PSModulePath = join(dirname(ps), 'Modules');
  const run = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-File', join(root, 'scripts', 'install-client-offline.ps1'),
    '-CachePath', cacheDir, '-WorkDirectory', work], { cwd: root, env, stdio: 'inherit', windowsHide: true });
  if (run.error) throw run.error;
  ensure(run.status === 0, '客户端依赖安装未完成。请检查上方提示和工作目录中的日志。');
  console.log('桥接客户端依赖已安装。服务尚未启动，请按 Readme.md 配置。');
}

try { main(process.argv.slice(2)); }
catch (err) { console.error('安装检查未通过：' + err.message); process.exitCode = 1; }