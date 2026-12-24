// 页面渲染与裁剪、插图拼接（浏览器端）。
const MAX_IMAGE = 600 * 1024; // 后端单张图片上限约 0.6 MB
const MAX_HEIGHT = 1.8; // 片段图片最高为宽的多少倍，再长就缩小

export async function pageCanvas(doc, number, longSide) {
  if (doc.canvas) return doc.canvas(number, longSide); // PPTX，见 pptx.js
  const page = await doc.getPage(number);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: longSide / Math.max(base.width, base.height) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: '#fff' }).promise;
  return canvas;
}

function toGray(canvas) {
  const { width, height } = canvas;
  const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) gray[i] = (data[i * 4] * 77 + data[i * 4 + 1] * 150 + data[i * 4 + 2] * 29) >> 8;
  return { gray, width, height };
}

export async function grayPage(doc, number) {
  const canvas = await pageCanvas(doc, number, 1000);
  const out = toGray(canvas);
  canvas.width = canvas.height = 0;
  return out;
}

/** 有内容的行区间；长空白（答题留白）压缩掉。 */
function inkRuns({ gray, width, height }) {
  const counts = new Uint32Array(256);
  for (const v of gray) counts[v]++;
  let background = 255;
  for (let v = 255, sum = 0; v >= 0; v--) { sum += counts[v]; if (sum >= gray.length / 2) { background = v; break; } }
  const keep = Math.round(width * 0.02), runs = [];
  for (let y = 0; y < height; y++) {
    let dark = 0;
    for (let x = y * width, end = x + width; x < end; x++) if (gray[x] < background - 50) dark++;
    if (dark < Math.max(2, width * 0.002)) continue;
    const last = runs.at(-1);
    if (last && y - last[1] <= keep * 2) last[1] = y + 1;
    else runs.push([y, y + 1]);
  }
  return runs.map(([a, b]) => [Math.max(0, a - keep), Math.min(height, b + keep)]);
}

// 同一页会裁出好几个片段，扫描页解码又慢：留住最近渲染的两页
const recent = [];
async function sharedPage(doc, number, width) {
  const hit = recent.find(r => r.doc === doc && r.number === number && r.width === width);
  if (hit) return hit.canvas;
  const entry = { doc, number, width, canvas: (async () => {
    const page = await doc.getPage(number);
    const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvasContext: canvas.getContext('2d', { willReadFrequently: true }), viewport, background: '#fff' }).promise;
    return canvas;
  })() };
  recent.push(entry);
  entry.canvas.catch(() => recent.splice(recent.indexOf(entry), 1));
  if (recent.length > 2) recent.shift();
  return entry.canvas;
}

/** 把一个片段（可能跨栏、跨页）的各块裁下来，竖着拼成一张宽 width 的 JPEG。 */
export async function cropImage(doc, pieces, width) {
  const strips = [];
  for (const p of pieces) {
    const part = p.x1 - p.x0;
    const full = await sharedPage(doc, p.page, Math.round(part > 0.7 ? width : width / Math.max(0.3, Math.floor(part * 10) / 10)));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = Math.max(1, Math.round((p.y1 - p.y0) * full.height * width / (part * full.width)));
    canvas.getContext('2d', { willReadFrequently: true }).drawImage(full,
      p.x0 * full.width, p.y0 * full.height, part * full.width, (p.y1 - p.y0) * full.height, 0, 0, canvas.width, canvas.height);
    strips.push({ canvas, runs: inkRuns(toGray(canvas)) });
  }
  const height = Math.max(40, strips.reduce((s, x) => s + x.runs.reduce((a, [from, to]) => a + to - from, 0), 0));
  const shrink = Math.min(1, width * MAX_HEIGHT / height);
  const out = document.createElement('canvas');
  out.width = Math.round(width * shrink);
  out.height = Math.round(height * shrink);
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, out.width, out.height);
  let y = 0;
  for (const { canvas, runs } of strips) {
    for (const [from, to] of runs) {
      ctx.drawImage(canvas, 0, from, width, to - from, 0, y * shrink, out.width, (to - from) * shrink);
      y += to - from;
    }
    canvas.width = canvas.height = 0;
  }
  return fitJpeg(out);
}

function fitJpeg(canvas) {
  let url;
  for (const quality of [0.7, 0.55, 0.4, 0.25]) {
    url = canvas.toDataURL('image/jpeg', quality);
    if (url.length <= MAX_IMAGE) break;
  }
  canvas.width = canvas.height = 0;
  return url;
}

/** 一个文字片段里的插图拼成一张 JPEG，每张上面标“图N”，和文字里的 [图N] 对应。读不出来的跳过，一张都没有时返回 null。 */
export async function figureSheet(figures, media, width) {
  const loaded = [];
  for (const f of figures) {
    const url = URL.createObjectURL(await media(f)), image = new Image();
    image.src = url;
    try { await image.decode(); } catch { URL.revokeObjectURL(url); continue; }
    const w = image.naturalWidth || 600, h = image.naturalHeight || 400;
    const drawn = Math.min(width, Math.max(40, f.width ? f.width * width : w)); // 按文档里的显示大小，行内小公式不放大
    loaded.push({ no: f.no, image, url, w: drawn, h: drawn * h / w });
  }
  if (!loaded.length) return null;
  const tag = 26, gap = 14;
  const height = loaded.reduce((s, x) => s + x.h + tag + gap, 0), shrink = Math.min(1, width * MAX_HEIGHT / height);
  const out = document.createElement('canvas');
  out.width = Math.round(width * shrink);
  out.height = Math.max(40, Math.round(height * shrink));
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.scale(shrink, shrink);
  let y = 0;
  for (const { no, image, url, w, h } of loaded) {
    ctx.fillStyle = '#c33';
    ctx.font = `600 ${Math.min(tag, 18 / shrink)}px sans-serif`;
    ctx.fillText(`图${no}`, 4, y + tag - 6);
    ctx.drawImage(image, 0, y + tag, w, h);
    URL.revokeObjectURL(url);
    y += h + tag + gap;
  }
  return fitJpeg(out);
}
