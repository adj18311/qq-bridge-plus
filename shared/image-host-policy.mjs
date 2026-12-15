// 图床白名单与"取图请求头"的**基础共享**策略（中性命名，不带 Tieba）。
//
// 为什么单独抽出来：这条策略同时被两个互不相干的场景使用 ——
//   · 贴吧抓取：从帖子页里认出可用的楼层图片地址；
//   · QQ 发图（qq_send_image）：模型给一个 URL，桥接决定能不能去下载再发进群。
// 两边必须用**同一张表**：一旦各存一份，就会出现"贴吧能提取、发图却判成非白名单"
// 这种只有真发图时才暴露的漂移。所以这里只留一份，其余位置一律引用它。
//
// 本文件是**纯模块**：不 import 任何东西、不读写文件、不联网、无副作用。
//
// ⚠ 本文件原从 tieba-lib 原样搬出（阶段 A），现在是**唯一实现源**：
//   7 条后缀逐字未改、匹配逻辑逐字未改、UA 字节逐字未改。**不是**重新设计。

/**
 * 允许被提取/发送的图床**后缀**。
 *
 * 语义是「域名后缀」而不是「主机名」：`host === suffix || host.endsWith('.' + suffix)`，
 * 所以 `imgsa.baidu.com` 命中，而 `evil-baidu.com` / `baidu.com.evil.test` 都不命中。
 *
 * 2026-10-24 追加的小黑盒（Xiaoheihe）三条是**精确主机**：只放行图片 CDN 子域，
 * 不放行 `max-c.com` 整域（视频/接口域名不在发图面；仿冒域由精确后缀匹配挡住）。
 */
export const IMAGE_HOST_SUFFIXES = [
  'baidu.com', 'bdstatic.com', 'bdimg.com', 'bcebos.com',
  'imgheybox.max-c.com', 'imgheybox1.max-c.com', 'cdn.max-c.com',
];

/**
 * 主机名是不是受信图床（后缀匹配，子域也算）。
 *
 * 逐字等价于原 `tieba-lib.js` 的 `isTiebaImageHost`：
 *   ① 先 `String(hostname ?? '')`（null/undefined → 空串，数字等也能安全处理）；
 *   ② 小写化；
 *   ③ **去掉一个末尾点**（`imgsa.baidu.com.` 这种 FQDN 写法与不带点等价）；
 *   ④ 空串直接 false（不做任何默认放行）；
 *   ⑤ 后缀匹配：完全相等**或**以 `.` + 后缀结尾。
 *
 * @param {unknown} hostname
 * @returns {boolean}
 */
export function isImageHost(hostname) {
  const host = String(hostname ?? '').toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  return IMAGE_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/**
 * 向图床**取图**时用的 User-Agent（移动版）。
 *
 * 为什么必须是这一条：贴吧图床与页面入口对 UA 有校验，桌面 UA / 裸默认 UA 会被挡；
 * 实测能过的是这条移动版串。它同时用于贴吧页面抓取与 QQ 发图的图片下载，
 * 保证两处请求头**逐字节相同**（否则会出现"抓得到却发不出"这类只在真机复现的问题）。
 *
 * 值与原 `tieba-lib.js` 的 `TIEBA_MOBILE_UA` **字节相同**（117 字符）。
 */
export const IMAGE_REQUEST_USER_AGENT = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Mobile Safari/537.36';
