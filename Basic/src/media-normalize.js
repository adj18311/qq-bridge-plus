// 媒体归一化层：把「QQ 给我们的原始图片」整理成「DSH 与模型真能吃下的形状」。
//
// ── 来源与授权
// 本文件源自上游 qq-bridge v0.2.1-r1 的 src/media-normalize.js
//   （sha256 95fe20e14719899e…，与 v0.2.2 最终版字节相同；该版本按 MIT 发布）。
// 落本地时按本地结构改写：失败路径不再回塞原图、错误改为可读 reason 码、
// 注释按本地已复核的事实重写。改动点见每节标注的「本地适配」。
//
// ── 为什么需要这一层（上游审计结论，本地未逐条复验）
// ① 体积悬崖：DSH 的 MCP 图片入口会用正则校验 base64。上游报告称 base64 ≥ 4,474,880
//    字符（原始字节 ≈ 3.20 MiB）会抛 RangeError: Maximum call stack size exceeded，
//    而这里会把它降级成一行 [image unavailable: …]，图一个字节都进不了上下文。
//    ⚠ 这条**只是上游报告，本地未复验**。所以「3 MiB 硬顶」是**保守起点**，不是已证的本地硬上限。
// ② 动图变单帧：DSH 对 image/gif 一律交给 sharp 归一化，而 sharp 默认只解 page 0，
//    模型只看到第一帧且不知道这是动图。
//
// ── 三个必须分清的指标（别混）
// · base64 长度：传输/校验规模（≈ 原始字节 × 4/3），决定会不会撞爆正则栈。
// · 原始字节 / 输出字节：本模块真正在管的量（maxModelBytes）。
// · 解码后的像素内存：≈ 宽 × 高 × 4，与 base64 长度**不是同一个指标**；
//   像素炸弹由接线方的 MAX_MEDIA_PIXELS 守，本模块不替代它。
//
// ── 预算分层（本模块只管单张输出）
// 本地是三层上限，不是一层：
//   1) 抓取上限 MAX_MEDIA_BYTES = 8 MiB（bridge.js）——有没有把原图抓下来；
//   2) 模型上限 = **归一化后的输出上限** = 本模块的 maxModelBytes（默认 1 MiB，硬顶 3 MiB）；
//   3) 单消息图片**数量**上限 MAX_MEDIA_COUNT = 5 与**总量**预算 MAX_MEDIA_BYTES。
// 第 3 层是跨图预算，**由接线方守**；本模块不数图、不做跨图累计。
//
// ── 本模块的取舍
// · 只动喂给模型的那一份。收藏表情等出口要原始字节，归一化不接在那里。
// · 动图抽帧拼图而不是发多张图：一条消息 5 张图 = 5 次 admission + 5 份 token。
// · 能不动就不动：小图（≤ maxModelBytes 且长边够小）原样放行，零延迟、零 spawn。
// · 失败就明说，**不回塞原图**（本地适配，见 §失败契约）：宁可回一句可读的
//   「维持不了模型可吃的形态」，也不把一张注定被丢/被误解的字节塞进上下文。
//   要放行原图属于接线方的显式决定（失败结果里带 plan，可由它自行判断）。
//
// 依赖：node 内置 + voice-core 的 resolveFfmpeg（ffmpeg 定位的唯一实现，与语音功能共用）。
// 子进程一律 stdio:'ignore' + 写文件：受限沙箱里 pipe 会 EPERM（voice-core.js 开头有说明）。
//
// 纯函数层（sniffImage / planNormalization / planAnimation / describeImage）**没有任何 I/O**，
// 可同步单测；唯一的异步入口是 normalizeImageForModel。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { resolveFfmpeg } from './voice-core.js';

/** 默认值集中一处，接线方只做 config 覆盖。 */
export const MEDIA_DEFAULTS = Object.freeze({
  // 交给 DSH 的单张图片原始字节上限。
  // 1 MiB 是**上线起点**，不是画质最优的已证结论：它留出了对上游 3.20 MiB 报告的余量，
  // 同时把 token 成本压下来（1 MiB 图 ≈ 1.33 MB base64）。要调就调 config，不要改这里的默认。
  maxModelBytes: 1024 * 1024,
  // 长边上限：手机直出 4000×3000 缩到 1280 后约 150–250 KB，肉眼描述完全够用。
  maxLongEdge: 1280,
  // 动图默认最多抽取 12 帧，按 4 列 3 行拼图。短动图按实际帧数选布局。
  gifFrames: 12,
  // 每格宽度（px）。默认 4×3 布局下，正方形画面含间距和外边距为 980×736。
  gifTile: 240,
  // 单张 ffmpeg 调用的硬超时（与 voice-core 的音频处理同写法：超时就 kill 子进程并 settle）。
  timeoutMs: 25000
});

/**
 * 硬上限：不管 config 怎么写都不允许超过。
 * 取值依据是上游报告的 3.20 MiB 炸栈线下沿（本地未复验），所以这是**保守封顶**。
 */
export const HARD_MAX_MODEL_BYTES = Math.floor(3 * 1024 * 1024);

// ── 失效原因码（可读错误的稳定分类，供接线方决定怎么跟用户说） ──────────────
export const MEDIA_FAILURE_REASONS = Object.freeze({
  EMPTY: 'empty-input',              // 字节为空
  UNRECOGNIZED: 'unrecognized-format', // 认不出格式且超过上限
  FFMPEG_MISSING: 'ffmpeg-missing',   // 找不到 / 无法启动 ffmpeg
  FFMPEG_TIMEOUT: 'ffmpeg-timeout',   // ffmpeg 超时被 kill
  FFMPEG_EXIT: 'ffmpeg-exit-nonzero', // ffmpeg 非 0 退出（输入损坏、格式不支持、编码器缺失）
  OUTPUT_TOO_LARGE: 'output-too-large' // 压缩后仍超模型上限
});

// ── 格式探测（纯函数，可单测） ────────────────────────────────────────────

const clampInt = (value, min, max, fallback) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
};

/** GIF 子块链跳过：每个子块首字节是长度，0 结束。返回新游标（越界返回 -1）。 */
function skipGifSubBlocks(buf, pos) {
  let p = pos;
  let guard = 0;
  while (p < buf.length) {
    const size = buf[p];
    p += 1;
    if (size === 0) return p;
    p += size;
    if (++guard > 1_000_000) return -1;
  }
  return -1;
}

/**
 * 解析 GIF 的帧数与总时长（以及是否有透明帧）。
 *
 * 为什么不直接问 ffprobe：a) ffmpeg 可能没装，而「这是动图，N 帧」这句话就算没 ffmpeg
 * 也要能告诉模型；b) 每次看图都 spawn 一次 ffprobe 是白花的时间（这里纯内存解析）。
 */
function parseGif(buf) {
  if (buf.length < 13) return null;
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  const packed = buf[10];
  let pos = 13;
  if (packed & 0x80) pos += 3 * (2 << (packed & 0x07)); // 全局颜色表
  let frames = 0;
  let durationCs = 0;
  let alpha = false;
  let delayCs = 0;
  let guard = 0;
  while (pos >= 0 && pos < buf.length) {
    if (++guard > 5_000_000) break;
    const block = buf[pos];
    pos += 1;
    if (block === 0x3b) break; // trailer
    if (block === 0x21) {
      if (pos >= buf.length) break;
      const label = buf[pos];
      pos += 1;
      if (label === 0xf9 && pos + 4 <= buf.length) {
        // 块长(1) 打包位(1) delay(2) 透明色索引(1) 终结符(1)
        const size = buf[pos];
        if (size >= 4 && pos + 4 < buf.length) {
          const gcePacked = buf[pos + 1];
          delayCs = buf.readUInt16LE(pos + 2);
          if (gcePacked & 0x01) alpha = true;
        }
      }
      pos = skipGifSubBlocks(buf, pos);
      continue;
    }
    if (block === 0x2c) {
      if (pos + 9 > buf.length) break;
      const descPacked = buf[pos + 8];
      pos += 9;
      if (descPacked & 0x80) pos += 3 * (2 << (descPacked & 0x07)); // 局部颜色表
      pos += 1; // LZW 最小码长
      pos = skipGifSubBlocks(buf, pos);
      frames += 1;
      durationCs += delayCs || 0;
      delayCs = 0;
      continue;
    }
    break; // 解析不了就别硬猜
  }
  return {
    width,
    height,
    frames: Math.max(1, frames),
    durationMs: durationCs > 0 ? durationCs * 10 : 0,
    alpha
  };
}

/** WebP：解析尺寸，并识别动图（ANIM 块 / ANMF 帧块）。 */
function parseWebp(buf) {
  if (buf.length < 30) return null;
  const fourcc = buf.toString('ascii', 12, 16);
  let width = 0;
  let height = 0;
  if (fourcc === 'VP8X') {
    width = 1 + buf[24] + (buf[25] << 8) + (buf[26] << 16);
    height = 1 + buf[27] + (buf[28] << 8) + (buf[29] << 16);
  } else if (fourcc === 'VP8L') {
    const b = [buf[21], buf[22], buf[23], buf[24]];
    width = 1 + (((b[1] & 0x3f) << 8) | b[0]);
    height = 1 + (((b[3] & 0x0f) << 10) | (b[2] << 2) | ((b[1] & 0xc0) >> 6));
  } else if (fourcc === 'VP8 ') {
    width = buf.readUInt16LE(26) & 0x3fff;
    height = buf.readUInt16LE(28) & 0x3fff;
  } else {
    return null;
  }
  // 动图：RIFF 里出现 ANIM（动画头）与若干个 ANMF（帧）。只数块头，不解析负载。
  let frames = 0;
  let pos = 12;
  let guard = 0;
  while (pos + 8 <= buf.length && ++guard < 1_000_000) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'ANMF') frames += 1;
    pos += 8 + size + (size & 1);
  }
  const alpha = fourcc === 'VP8X' ? (buf[20] & 0x10) !== 0 : true;
  return { width, height, frames: Math.max(1, frames), durationMs: 0, alpha };
}

function parsePng(buf) {
  if (buf.length < 26) return null;
  const colorType = buf[25];
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    frames: 1,
    durationMs: 0,
    alpha: colorType === 4 || colorType === 6
  };
}

function parseJpeg(buf) {
  let offset = 2;
  while (offset + 9 < buf.length) {
    if (buf[offset] !== 0xff) { offset += 1; continue; }
    const marker = buf[offset + 1];
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
    const len = buf.readUInt16BE(offset + 2);
    if (len < 2) return null;
    // SOF0–SOF15（排除 DHT C4 / JPG C8 / DAC CC）
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: buf.readUInt16BE(offset + 7), height: buf.readUInt16BE(offset + 5), frames: 1, durationMs: 0, alpha: false };
    }
    offset += 2 + len;
  }
  return null;
}

/**
 * 从字节里认出格式/尺寸/帧数。**纯函数，无 I/O。**
 *
 * @returns null（认不出）或
 *   { format:'gif'|'png'|'jpeg'|'webp', width, height, frames, durationMs, animated, alpha }
 */
export function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  let format = null;
  let parsed = null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    format = 'png'; parsed = parsePng(buf);
  } else if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    format = 'jpeg'; parsed = parseJpeg(buf);
  } else if (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a') {
    format = 'gif'; parsed = parseGif(buf);
  } else if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    format = 'webp'; parsed = parseWebp(buf);
  }
  if (!parsed || !parsed.width || !parsed.height) return null;
  return {
    format,
    width: parsed.width,
    height: parsed.height,
    frames: Math.max(1, parsed.frames || 1),
    durationMs: parsed.durationMs || 0,
    animated: (parsed.frames || 1) > 1,
    alpha: !!parsed.alpha
  };
}

// ── 决策（纯函数，可单测） ────────────────────────────────────────────────

/**
 * 要不要动这张图？返回 null = 原样放行。**纯函数，无 I/O，不 spawn。**
 *
 * @param info sniffImage() 的结果（null 表示认不出 → 交给下游 mimeFromBuffer 兜底）
 * @param bytes 原始字节数
 * @param limits 归一化上限（maxModelBytes 会被硬顶压住，写再大也没用）
 */
export function planNormalization(info, bytes, limits = {}) {
  const maxBytes = clampInt(limits.maxModelBytes, 64 * 1024, HARD_MAX_MODEL_BYTES, MEDIA_DEFAULTS.maxModelBytes);
  const maxLongEdge = clampInt(limits.maxLongEdge, 256, 2048, MEDIA_DEFAULTS.maxLongEdge);
  if (!info) {
    // 认不出的格式：能放就放，太大就拒绝——绝不硬塞。
    return bytes > maxBytes
      ? { action: 'reject', reason: MEDIA_FAILURE_REASONS.UNRECOGNIZED, maxBytes, message: `认不出图片格式且 ${bytes} 字节超过上限 ${maxBytes}` }
      : null;
  }
  if (info.animated) {
    return { action: 'animate', maxBytes, maxLongEdge };
  }
  const longEdge = Math.max(info.width, info.height);
  if (bytes <= maxBytes && longEdge <= maxLongEdge) return null;
  return { action: 'shrink', maxBytes, maxLongEdge, bytes, longEdge };
}

/** 动图拼图布局：帧数 → { cols, rows, fps, sampleFrames }。**纯函数，无 I/O。** */
export function planAnimation(info, limits = {}) {
  const wanted = clampInt(limits.gifFrames, 2, 12, MEDIA_DEFAULTS.gifFrames);
  const frames = Math.max(1, info?.frames || 1);
  // 帧比想要的多才抽帧；帧本来就少就全用上（不重复填充没信息量的格子）。
  const sample = Math.min(wanted, frames);
  // 布局偏好：6→3×2、9→3×3、8→4×2（都填满），其余按接近正方形算。
  const layout = { 2: [2, 1], 3: [3, 1], 4: [2, 2], 5: [3, 2], 6: [3, 2], 7: [4, 2], 8: [4, 2], 9: [3, 3], 10: [5, 2], 11: [4, 3], 12: [4, 3] }[sample]
    ?? [Math.ceil(Math.sqrt(sample)), Math.ceil(sample / Math.ceil(Math.sqrt(sample)))];
  const [cols, rows] = layout;
  // fps 必须让 ffmpeg 恰好产出 sample 帧；时长未知时按每帧 100 ms 估（QQ 表情的常见默认）。
  const durationMs = info?.durationMs > 0 ? info.durationMs : frames * 100;
  const seconds = Math.max(0.05, durationMs / 1000);
  const fps = Math.min(30, Math.max(0.05, Number((sample / seconds).toFixed(4))));
  return { cols, rows, fps, sampleFrames: sample, totalFrames: frames, durationMs };
}

// ── ffmpeg 调用（复用 voice-core 的既有写法，不另做进程管理层） ─────────────

/**
 * 跑一次 ffmpeg：输入/输出都走文件，stdio 全 ignore。
 *
 * 写法与 voice-core.js 的 processAudioVolume 同源：spawn(windowsHide, stdio:'ignore')
 * → setTimeout 到点 kill 并 settle → 'error'/'close' 里 settle，**且只 settle 一次**。
 * 为什么不用管道：受限沙箱里 spawn + stdio:'pipe' 会直接 EPERM（voice-core.js 开头有同样记录）。
 * 代价是拿不到 ffmpeg 的 stderr —— 所以只报「原因 + 退出码」，不假装能诊断具体原因。
 */
function runFfmpeg(ffmpeg, args, { timeoutMs = MEDIA_DEFAULTS.timeoutMs } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      // Windows 上还能**同步**抛（例如 EFTYPE：文件不是可执行文件），所以必须包 try。
      child = spawn(ffmpeg, args, { windowsHide: true, stdio: 'ignore' });
    } catch (error) {
      resolve({ ok: false, reason: MEDIA_FAILURE_REASONS.FFMPEG_MISSING, error: `ffmpeg 启动失败：${error?.message ?? error}` });
      return;
    }
    let settled = false;
    let timer = null;
    const settle = (outcome) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(outcome);
    };
    timer = setTimeout(() => {
      try { child.kill(); } catch {}
      settle({
        ok: false,
        reason: MEDIA_FAILURE_REASONS.FFMPEG_TIMEOUT,
        error: `ffmpeg 超时（${Math.round(timeoutMs / 1000)}s 内没跑完，已终止）`
      });
    }, timeoutMs);
    child.on('error', (error) => settle({
      ok: false,
      reason: MEDIA_FAILURE_REASONS.FFMPEG_MISSING,
      error: error?.code === 'ENOENT'
        ? '找不到 ffmpeg（设置 FFMPEG_PATH 或 config.json 的 socialV2.voice.ffmpegPath）'
        : `ffmpeg 不可用：${error?.message ?? error}`
    }));
    child.on('close', (code) => settle(code === 0
      ? { ok: true }
      : {
        ok: false,
        reason: MEDIA_FAILURE_REASONS.FFMPEG_EXIT,
        error: `ffmpeg 退出码 ${code}（输入可能已损坏、格式不受支持，或缺少编码器）`
      }));
  });
}

function makeTempWorkspace(tmpDir) {
  const base = tmpDir ? path.resolve(tmpDir) : os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, 'qqb-media-'));
}

function cleanupWorkspace(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

/** 按扩展名挑输出容器：有 alpha 用 PNG（保透明），否则 JPEG（体积小得多）。 */
function pickOutputExt(info) {
  return info?.alpha ? '.png' : '.jpg';
}

function readIfExists(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size === 0) return null;
    return fs.readFileSync(file);
  } catch { return null; }
}

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)}MB`;
const kb = (bytes) => `${(bytes / 1024).toFixed(0)}KB`;

// ── 主入口（唯一 async） ─────────────────────────────────────────────────

/**
 * 把一张图整理成「可以安全交给 DSH / 模型」的形态。
 *
 * 失败契约（本地适配，**四种失败都回可读原因，且不回塞原图**）：
 *   empty-input / unrecognized-format / ffmpeg-missing / ffmpeg-timeout /
 *   ffmpeg-exit-nonzero / output-too-large
 * 失败结果里只有 error（人话）+ reason（稳定码）+ plan（原决策，便于接线方自行决定），
 * **没有 buffer**。要放行原图必须由接线方显式做。
 *
 * @param buf       原始字节
 * @param mimeType  调用方已知的 MIME（可能与实际不符，以字节探测为准）
 * @param opts      { maxModelBytes, maxLongEdge, gifFrames, gifTile, enabled, ffmpegPath, tmpDir, timeoutMs }
 * @returns {Promise<{ok:boolean, buffer?:Buffer, mimeType?:string, note?:string, mode?:string,
 *                    passThrough?:string, error?:string, reason?:string, plan?:object}>}
 */
export async function normalizeImageForModel(buf, mimeType, opts = {}) {
  // enabled=false 必须排在最前面：连字节数都不看，直接原样放行（应急开关）。
  if (opts && opts.enabled === false) {
    return { ok: true, buffer: buf, mimeType, note: '', mode: 'passthrough', passThrough: 'disabled' };
  }
  const bytes = Buffer.isBuffer(buf) ? buf.length : 0;
  if (!bytes) {
    return { ok: false, reason: MEDIA_FAILURE_REASONS.EMPTY, error: '图片字节为空' };
  }

  const info = sniffImage(buf);
  const plan = planNormalization(info, bytes, opts);
  if (!plan) {
    // 原样放行：这是绝大多数情况（小图），零额外延迟、零 spawn。
    return {
      ok: true,
      buffer: buf,
      mimeType: mimeType || (info ? `image/${info.format}` : 'image/jpeg'),
      note: '',
      mode: 'passthrough',
      passThrough: info ? 'within-budget' : 'unrecognized',
      plan: null
    };
  }
  if (plan.action === 'reject') {
    return {
      ok: false,
      reason: plan.reason,
      error: `${mb(bytes)} 的字节认不出是什么图片格式，超过 ${kb(plan.maxBytes)} 的模型上限，按原样发也没法被模型读出来`,
      plan
    };
  }

  if (plan.action === 'animate' && typeof opts.animationPreview !== 'function') {
    // A host without GIF preview preserves the original within the model budget.
    // This does not affect original attachments, sticker saving or forwarding.
    if (bytes <= plan.maxBytes && Math.max(info.width, info.height) <= plan.maxLongEdge) {
      return {
        ok: true, buffer: buf, mimeType: mimeType || 'image/' + info.format,
        note: '', mode: 'passthrough', passThrough: 'animation-preview-unavailable', plan
      };
    }
    return {
      ok: false, reason: 'animation-preview-unavailable',
      error: '动图超过模型图片限制，未启用动图预览；原文件仍可转存或发送', plan
    };
  }
  const ffmpeg = resolveFfmpeg({ ffmpegPath: opts.ffmpegPath ?? null });
  const maxBytes = plan.maxBytes;
  const maxLongEdge = plan.maxLongEdge;
  const timeoutMs = clampInt(opts.timeoutMs, 1, 600000, MEDIA_DEFAULTS.timeoutMs);

  // 临时目录：mkdtempSync 一个专用目录，finally 一定清掉（成功/失败/异常都一样）。
  const dir = makeTempWorkspace(opts.tmpDir);
  try {
    const inExt = info.format === 'jpeg' ? '.jpg' : `.${info.format}`;
    const inFile = path.join(dir, `in${inExt}`);
    fs.writeFileSync(inFile, buf);

    if (plan.action === 'animate') {
      return await opts.animationPreview({
        info, opts, inFile, dir, ffmpeg, runFfmpeg, readIfExists, timeoutMs,
        maxBytes, bytes, plan, planAnimation, clampInt, MEDIA_DEFAULTS,
        MEDIA_FAILURE_REASONS, mb, kb
      });
    }

    // action === 'shrink'：静态图降采样 + 重编码，最多试三轮（逐步缩小尺寸/降质量）。
    const outExt = pickOutputExt(info);
    let edge = maxLongEdge;
    let lastFailure = { reason: MEDIA_FAILURE_REASONS.OUTPUT_TOO_LARGE, error: '压缩后仍超限' };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const scale = Math.min(1, edge / Math.max(info.width, info.height));
      const width = Math.max(2, Math.round(info.width * scale) & ~1);
      const height = Math.max(2, Math.round(info.height * scale) & ~1);
      const outFile = path.join(dir, `out-${attempt}${outExt}`);
      const args = ['-v', 'error', '-y', '-i', inFile, '-vf', `scale=${width}:${height}:flags=lanczos`];
      if (outExt === '.jpg') args.push('-q:v', String(3 + attempt * 3));
      args.push(outFile);
      const run = await runFfmpeg(ffmpeg, args, { timeoutMs });
      if (!run.ok) {
        lastFailure = { reason: run.reason, error: run.error };
      } else {
        const out = readIfExists(outFile);
        if (out && out.length <= maxBytes) {
          return {
            ok: true,
            buffer: out,
            mimeType: outExt === '.jpg' ? 'image/jpeg' : 'image/png',
            mode: 'shrink',
            note: `原图 ${info.width}×${info.height} ${kb(bytes)} → ${width}×${height} ${kb(out.length)}`,
            plan
          };
        }
        lastFailure = { reason: MEDIA_FAILURE_REASONS.OUTPUT_TOO_LARGE, error: '压缩后仍超限' };
      }
      edge = Math.max(320, Math.round(edge * 0.7));
    }
    return {
      ok: false,
      reason: lastFailure.reason,
      error: `${info.width}×${info.height} ${mb(bytes)} 压不到 ${kb(maxBytes)} 以内：${lastFailure.error}`,
      plan
    };
  } finally {
    cleanupWorkspace(dir);
  }
}

/** 供日志/提示用的一句话摘要（不含 base64）。**纯函数，无 I/O。** */
export function describeImage(buf) {
  const info = sniffImage(buf);
  if (!info) return `未知格式 ${buf?.length ?? 0}B`;
  const parts = [`${info.format} ${info.width}×${info.height}`, kb(buf.length)];
  if (info.animated) parts.push(`动图 ${info.frames} 帧${info.durationMs ? `/${(info.durationMs / 1000).toFixed(1)}s` : ''}`);
  return parts.join(' ');
}
