// 扫描页识别的上限和提示。页面、后端、上传框文案共用这里的数字，不依赖 DOM。
// 飞桨自己的上限是每天 20000 页（全站共用一个令牌）；页面逐页提交图片，碰不到它单个文件 50 MB、1000 页的限制。

export const SCAN_PAGES = 200; // 每份文件最多识别多少个扫描页
export const SCAN_HOURLY = 600; // 每个 IP 每小时最多识别多少页

const MAX_RANGES = 5;

/** [1,2,3,7] → “第 1–3、7 页”；太零散时只报页数。 */
export function pageRanges(numbers) {
  const ranges = [];
  for (const n of [...numbers].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last && n === last[1] + 1) last[1] = n; else ranges.push([n, n]);
  }
  if (ranges.length > MAX_RANGES) return `共 ${numbers.length} 页`;
  return `第 ${ranges.map(([a, b]) => a === b ? a : `${a}–${b}`).join('、')} 页`;
}

/** 识别出错时给同学看的原因。 */
export const scanError = error => error instanceof TypeError ? '网络连接失败' : String(error?.message || '识别失败').replace(/。$/, '');

/** 哪些扫描页没能识别、为什么。files 为 [{ file, pages: [{ page, read, rough, why }] }]，都识别了就返回空字符串。 */
export function scanReport(files) {
  return files.map(({ file, pages }) => {
    const rough = pages.filter(p => p.rough);
    if (!rough.length) return '';
    const reasons = new Map();
    for (const p of rough) reasons.set(p.why, [...(reasons.get(p.why) || []), p.page]);
    const detail = [...reasons].map(([why, list]) => `${pageRanges(list)}：${why}`).join('；');
    return `${file} 识别了 ${pages.filter(p => p.read).length} 个扫描页，另有 ${rough.length} 页没能识别，改按空白行切割，请看一下预览（${detail}）。`;
  }).join('');
}
