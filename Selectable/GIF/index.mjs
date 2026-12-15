import path from 'node:path';
import manifest from './manifest.json' with { type: 'json' };

export { manifest };

/** 返回冻结的预览能力对象；此工厂不启动后台任务。 */
export function create() {
  return Object.freeze({ previewAnimation });
}

// Reuse the host's bounded temp files, media limits and existing local FFmpeg.
/**
 * 用宿主提供的计划、FFmpeg 执行器与临时路径生成静态 JPEG 预览。
 * @param {object} options 包含 info/opts、输入文件 inFile、临时目录 dir、ffmpeg 和 runFfmpeg；
 *   readIfExists、timeoutMs、maxBytes、bytes、plan 及计划/格式化辅助函数均由宿主提供。
 * @returns {Promise<object>} 成功返回 ok、buffer、mimeType、mode、note、plan；
 *   FFmpeg 失败、输出缺失或超限返回 ok:false、reason、error、plan。注入函数抛错会向调用方传播。
 */
export async function previewAnimation({
  info, opts, inFile, dir, ffmpeg, runFfmpeg, readIfExists, timeoutMs,
  maxBytes, bytes, plan, planAnimation, clampInt, MEDIA_DEFAULTS,
  MEDIA_FAILURE_REASONS, mb, kb
}) {
  const layout = planAnimation(info, opts);
  const tileWidth = clampInt(opts.gifTile, 64, 400, MEDIA_DEFAULTS.gifTile);
  const outFile = path.join(dir, 'strip.jpg');
  const vf = `fps=${layout.fps},scale=${tileWidth}:-1:flags=lanczos,` +
    `tile=${layout.cols}x${layout.rows}:padding=4:margin=4:color=white`;
  const run = await runFfmpeg(ffmpeg, [
    '-v', 'error', '-y', '-i', inFile,
    '-filter_complex', `[0:v]${vf}[out]`, '-map', '[out]',
    '-frames:v', '1', '-q:v', '4', outFile
  ], { timeoutMs });
  if (!run.ok) {
    return {
      ok: false,
      reason: run.reason,
      error: `动图 ${layout.totalFrames} 帧 ${mb(bytes)} 生成预览失败：${run.error}`,
      plan
    };
  }
  const out = readIfExists(outFile);
  if (!out) {
    return {
      ok: false,
      reason: MEDIA_FAILURE_REASONS.FFMPEG_EXIT,
      error: `动图 ${layout.totalFrames} 帧 ${mb(bytes)} 生成预览失败：ffmpeg 没产出文件`,
      plan
    };
  }
  if (out.length > maxBytes) {
    return {
      ok: false,
      reason: MEDIA_FAILURE_REASONS.OUTPUT_TOO_LARGE,
      error: `动图 ${layout.totalFrames} 帧拼成 ${layout.cols}×${layout.rows} 网格后仍 ${kb(out.length)}，超过 ${kb(maxBytes)} 的模型上限`,
      plan
    };
  }
  const seconds = (layout.durationMs / 1000).toFixed(1);
  return {
    ok: true,
    buffer: out,
    mimeType: 'image/jpeg',
    mode: 'animate',
    // 这段文字会原样出现在工具结果里，所以**不要用嵌套括号**。
    // 必须说清：这只是给模型的静态预览，时间信息没了；收藏/转存仍用原始 GIF。
    note: `动图 ${layout.totalFrames} 帧/${seconds}s，已抽 ${layout.sampleFrames} 帧拼成 ${layout.cols}×${layout.rows} 网格，行优先 左上→右下`
      + `：这只是给模型的静态预览，时间信息已丢失；收藏与转存仍用原始 GIF，原图 ${mb(bytes)}`,
    plan
  };
}
