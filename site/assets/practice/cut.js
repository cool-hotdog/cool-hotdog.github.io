// 连续文档（笔记、试卷）的切割逻辑，不依赖 DOM。
// 三种来源先统一成“小段” { x0, y0, x1, y1, text, title }（坐标是占页宽、页高的比例），再排成行、切成片段：
//   文字层（textSegments）、飞桨版面识别（后端返回）、空白行（inkSegments，识别不可用时的退路）。
// Word、md、txt 没有页面，office.js 直接给出行（page 为 0），从 cutRows 进来，切法和分段标准相同。

export const KINDS = { slides: 'PPT 课件', notes: '笔记 / 讲义', exam: '试卷' };

const TARGET = 0.6; // 片段的理想高度，以栏宽为 1
const LONG = 1.2; // 超过就必须再切
const STRONG = /^\s*(?:第\s*([0-9一二三四五六七八九十]+)\s*题|(?:Question|Problem|Exercise)\s*([0-9]+))/i;
const NUMBER = /^\s*([0-9]{1,2})\s*(?:[.．、](?![0-9])|[（(]\s*[0-9]+\s*分)/;
const SECTION = /^\s*[一二三四五六七八九十]{1,3}\s*[、.．]\s*\S/;
const SUB = /^\s*[（(]\s*(?:[0-9]{1,2}|[a-z]|[ivx]+)\s*[)）]/i;
const HEADING = /^\s*(?:第\s*[0-9一二三四五六七八九十]+\s*[章节讲]|[0-9]{1,2}(?:\.[0-9]{1,2})+\s+\S|[一二三四五六七八九十]{1,3}\s*、)/;
const EXAM = /试卷|试题|考试|满分|\bexam(?:ination)?\b|mid-?term|\bquiz\b|problem set/i;

const median = list => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] || 0;
const overlap = (a, b) => Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);

/** pdf.js 的 getTextContent().items → 小段。viewport 为 scale 1。 */
export function textSegments(items, viewport) {
  const { width, height } = viewport, out = [];
  for (const item of items) {
    if (!item.str?.trim()) continue;
    const [a, b, c, d, e, f] = item.transform;
    const size = Math.hypot(c, d);
    const [x, y] = viewport.convertToViewportPoint(e, f);
    const [ex, ey] = viewport.convertToViewportPoint(e + a / (Math.hypot(a, b) || 1) * item.width, f + b / (Math.hypot(a, b) || 1) * item.width);
    if (Math.abs(ey - y) > Math.abs(ex - x) && item.str.trim().length > 1) continue; // 竖排水印之类
    const seg = { x0: Math.min(x, ex) / width, x1: Math.max(x, ex) / width, y0: (y - size * 0.85) / height, y1: (y + size * 0.25) / height, text: item.str.normalize('NFKC'), size }; // 有的 PDF 用部首字符代替“一”“二”
    const last = out.at(-1);
    const gap = last ? (seg.x0 - last.x1) * width : 0;
    if (last && Math.abs(last.y1 - seg.y1) * height < size * 0.3 && gap > -size && gap < size * 1.5) {
      last.text += (gap > size * 0.15 ? ' ' : '') + seg.text;
      last.x1 = Math.max(last.x1, seg.x1);
      last.y0 = Math.min(last.y0, seg.y0);
      last.size = Math.max(last.size, size);
    } else out.push(seg);
  }
  return out;
}

/** 灰度图 → 小段（没有文字）：先找中缝分栏，再按空白行分行。 */
export function inkSegments(gray, w, h) {
  const background = median(Array.from({ length: 2000 }, (_, i) => gray[Math.floor(i * gray.length / 2000)]));
  const dark = (x, y) => gray[y * w + x] < background - 60;
  const left = Math.floor(w * 0.02), right = w - left, top = Math.floor(h * 0.02), bottom = h - top;
  const columnInk = new Array(w).fill(0);
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) if (dark(x, y)) columnInk[x]++;
  const total = columnInk.reduce((a, b) => a + b, 0);
  let split = null;
  for (let x = Math.floor(w * 0.35), run = 0; x < w * 0.65; x++) {
    run = columnInk[x] <= h * 0.002 ? run + 1 : 0;
    if (run > w * 0.015 && run > (split?.run || 0)) split = { run, x: x - Math.floor(run / 2) };
  }
  if (split) {
    const leftInk = columnInk.slice(0, split.x).reduce((a, b) => a + b, 0);
    if (leftInk < total * 0.15 || leftInk > total * 0.85) split = null;
  }
  const out = [];
  for (const [from, to] of split ? [[left, split.x], [split.x, right]] : [[left, right]]) {
    let start = -1, x0 = to, x1 = from;
    for (let y = top; y <= bottom; y++) {
      let count = 0;
      if (y < bottom) for (let x = from; x < to; x++) if (dark(x, y)) { count++; if (x < x0) x0 = x; if (x > x1) x1 = x; }
      if (count > (to - from) * 0.002) { if (start < 0) start = y; }
      else if (start >= 0) {
        if (y - start > 2) out.push({ x0: x0 / w, x1: x1 / w, y0: start / h, y1: y / h, text: '' });
        start = -1; x0 = to; x1 = from;
      }
    }
  }
  return out;
}

/** 去掉各页重复出现的页眉页脚。pages: [{ segments }] */
export function dropRunning(pages) {
  const key = s => s.text.replace(/[0-9]+/g, '#').replace(/\s+/g, '');
  const edge = s => s.y1 < 0.13 || s.y0 > 0.88;
  const seen = new Map();
  for (const p of pages) for (const k of new Set(p.segments.filter(s => s.text && edge(s)).map(key))) seen.set(k, (seen.get(k) || 0) + 1);
  const limit = Math.max(3, pages.length * 0.5);
  const running = s => s.skip || (s.text && edge(s) && (seen.get(key(s)) >= limit
    || /^[-–—\s]*(?:第?\s*[0-9]+\s*页?(?:\s*[,，/]?\s*共?\s*[0-9]+\s*页?)?|Page\s*[0-9]+(\s*of\s*[0-9]+)?)[-–—\s]*$/i.test(s.text)));
  return pages.map(p => {
    const gone = p.segments.filter(running), segments = p.segments.filter(s => !running(s));
    // 裁剪范围也避开页眉页脚
    const top = Math.max(0, ...gone.filter(s => s.y1 < 0.2 && segments.every(o => o.y0 >= s.y1 - 0.01)).map(s => s.y1));
    const bottom = Math.min(1, ...gone.filter(s => s.y0 > 0.8 && segments.every(o => o.y1 <= s.y0 + 0.01)).map(s => s.y0));
    return { ...p, segments, top, bottom };
  });
}

/** 竖向空白带把一页分成几栏，返回各栏的 [左, 右]。 */
function columns(segments) {
  const bins = 200, cover = new Array(bins).fill(0);
  for (const s of segments) for (let i = Math.max(0, Math.floor(s.x0 * bins)); i < Math.min(bins, Math.ceil(s.x1 * bins)); i++) cover[i]++;
  // 先找完全没有内容压过的空白带；一条都没有再放宽到少数几行压过（通栏标题）
  const edges = [0];
  for (const allow of [0, segments.length * 0.05]) {
    for (let i = Math.floor(bins * 0.2), start = -1; i <= bins * 0.8; i++) {
      if (i < bins * 0.8 && cover[i] <= allow) { if (start < 0) start = i; continue; }
      if (start >= 0 && i - start >= bins * 0.012) edges.push((start + i) / 2 / bins);
      start = -1;
    }
    if (edges.length > 1) break;
  }
  edges.push(1);
  // 两侧都要有足够多、足够宽的内容才算分栏；公式编号、对齐的选项不算
  for (let i = 1; i < edges.length - 1;) {
    const solid = [[edges[i - 1], edges[i]], [edges[i], edges[i + 1]]].every(([a, b]) => {
      const inside = segments.filter(s => s.x0 >= a - 0.01 && s.x1 <= b + 0.01);
      return inside.length >= Math.max(2, segments.length * 0.15) && Math.max(...inside.map(s => s.x1)) - Math.min(...inside.map(s => s.x0)) >= 0.2
        && inside.some(s => s.x1 - s.x0 >= 0.15);
    });
    if (solid) i++; else edges.splice(i, 1);
  }
  return edges.slice(1).map((right, i) => [edges[i], right]);
}

/** 一页的小段 → 按阅读顺序排好的行。每行带可裁区域 [top, bottom]（和上下行在空隙中点分界）。 */
export function rowsOf({ page, width, height, segments, top = 0, bottom = 1 }) {
  if (!segments.length) return [];
  const cols = columns(segments);
  const colOf = s => cols.findIndex(([a, b]) => s.x0 >= a - 0.015 && s.x1 <= b + 0.015);
  const spanning = cols.length > 1 ? segments.filter(s => colOf(s) < 0).sort((a, b) => a.y0 - b.y0) : [];
  // 通栏的内容（大标题等）把页面分成上下几段，段内再分栏
  const zones = [];
  let from = top;
  for (const s of spanning) {
    const last = zones.at(-1);
    if (last?.full && overlap(last, s) > 0) { last.y1 = Math.max(last.y1, s.y1); last.list.push(s); from = last.y1; continue; }
    zones.push({ y0: from, y1: s.y0, list: null }, { full: true, y0: s.y0, y1: s.y1, list: [s] });
    from = s.y1;
  }
  zones.push({ y0: from, y1: bottom, list: null });
  const rows = [];
  for (const zone of zones) {
    const parts = zone.full ? [[0, 1]] : cols;
    for (const [i, [left, right]] of parts.entries()) {
      const list = (zone.list || segments.filter(s => colOf(s) === i && !spanning.includes(s) && (s.y0 + s.y1) / 2 >= zone.y0 && (s.y0 + s.y1) / 2 < zone.y1))
        .sort((a, b) => a.y0 + a.y1 - b.y0 - b.y1);
      const lines = [];
      for (const s of list) {
        const last = lines.at(-1);
        if (last && overlap(last, s) > 0.5 * Math.min(last.y1 - last.y0, s.y1 - s.y0)) {
          last.parts.push(s);
          last.y0 = Math.min(last.y0, s.y0);
          last.y1 = Math.max(last.y1, s.y1);
        } else lines.push({ page, left, right, y0: s.y0, y1: s.y1, parts: [s] });
      }
      const gaps = lines.slice(1).map((l, k) => Math.max(0, l.y0 - lines[k].y1));
      const gap = median(gaps), size = median(lines.map(l => l.y1 - l.y0));
      const unit = height / ((right - left) * width); // 页高比例 → 以栏宽为 1
      lines.forEach((line, k) => {
        line.parts.sort((a, b) => a.x0 - b.x0);
        line.text = line.parts.map(s => s.text).join(' ').trim();
        line.title = line.parts.some(s => s.title) || HEADING.test(line.text);
        line.block = line.parts.some(s => s.block); // 版面识别给的整段
        line.para = k === 0 || line.block || lines[k - 1].block || gaps[k - 1] > Math.max(gap * 1.6, gap + size * 0.25);
        line.top = k === 0 ? zone.y0 : (lines[k - 1].y1 + line.y0) / 2;
        line.bottom = k === lines.length - 1 ? zone.y1 : (line.y1 + lines[k + 1].y0) / 2;
        line.h = (line.y1 - line.y0 + (k ? Math.min(gaps[k - 1], 0.03) : 0)) * unit;
        line.span = (line.y1 - line.y0 + ((gaps[k - 1] || 0) + (gaps[k] || 0)) / 2) * unit; // 连上下空白在内
        delete line.parts;
      });
      rows.push(...lines);
    }
  }
  return rows;
}

const heightOf = rows => rows.reduce((s, r) => s + r.h, 0);

function piecesOf(rows) {
  const out = [];
  for (const r of rows) {
    const last = out.at(-1);
    if (last && last.page === r.page && last.x0 === r.left && last.x1 === r.right && Math.abs(last.y1 - r.top) < 1e-6) last.y1 = r.bottom;
    else out.push({ page: r.page, x0: r.left, x1: r.right, y0: r.top, y1: r.bottom });
  }
  return out;
}

const pageRange = rows => {
  const a = rows[0].page, b = rows.at(-1).page;
  if (!a) return '';
  return a === b ? `第 ${a} 页` : `第 ${Math.min(a, b)}–${Math.max(a, b)} 页`;
};
const inBrackets = text => text && `（${text}）`;

/** 把一串行切成高度合适的几份，只在 can(row) 为真处下刀；实在太长才在普通行间切。 */
function split(rows, can, prefer = () => false) {
  const out = [];
  let current = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i], h = heightOf(current);
    let ahead = row.h; // 到下一个可下刀处为止的高度
    for (let k = i + 1; k < rows.length && !can(rows[k]); k++) ahead += rows[k].h;
    if (current.length && ((prefer(row) && h >= TARGET * 0.35) || (can(row) && h >= TARGET * 0.35 && h + ahead > TARGET * 1.3) || h + row.h > LONG)) {
      out.push(current);
      current = [];
    }
    current.push(row);
  }
  if (current.length) {
    if (out.length && heightOf(current) < TARGET * 0.25 && heightOf(out.at(-1)) + heightOf(current) < LONG) out.at(-1).push(...current);
    else out.push(current);
  }
  return out;
}

const textOf = rows => rows.map(r => r.text).filter(Boolean).join('\n');
/** 片段的内容：有页面的记裁剪位置，没有的记插图。 */
const content = rows => ({ text: textOf(rows), ...(rows[0].page ? { pieces: piecesOf(rows) } : { figures: rows.flatMap(r => r.figures || []) }) });

function cutNotes(rows) {
  const out = [];
  for (const page of new Set(rows.map(r => r.page))) {
    const parts = split(rows.filter(r => r.page === page), r => r.para, r => r.title);
    let heading = ''; // 没有页码，用最近的标题帮人找位置
    parts.forEach((part, i) => {
      if (!page) heading = part.find(r => r.title)?.text.trim().replace(/^(.{24}).+$/s, '$1…') || heading;
      out.push({ label: page ? `第 ${page} 页` + (parts.length > 1 ? ` 第 ${i + 1} 段` : '') : `第 ${i + 1} 段${inBrackets(heading)}`, ...content(part) });
    });
  }
  return out;
}

const CHINESE = '一二三四五六七八九十';
const toNumber = s => /^[0-9]+$/.test(s) ? Number(s) : s.length === 1 ? CHINESE.indexOf(s) + 1
  : s[0] === '十' ? 10 + CHINESE.indexOf(s[1]) + 1 : (CHINESE.indexOf(s[0]) + 1) * 10 + (s[2] ? CHINESE.indexOf(s[2]) + 1 : 0);

/** 按题号切。认不出题号时返回 null。 */
function cutExam(rows) {
  const strong = rows.filter(r => STRONG.test(r.text)).length >= 2;
  const questions = []; // { section, from, to, rows }
  let section = '', last = 0, current = { rows: [] }, pending = [];
  for (const row of rows) {
    const m = row.text.match(strong ? STRONG : NUMBER);
    const n = m ? toNumber(m[1] || m[2]) : 0;
    if (!strong && SECTION.test(row.text) && !m) {
      if (pending.length) questions.push({ section, rows: pending });
      else if (current.rows.length) questions.push(current);
      section = row.text.trim().split(/[（(：:\n]/)[0].slice(0, 16);
      last = 0;
      current = { rows: [] };
      pending = [row];
      continue;
    }
    if (n && (strong ? n !== last : last === 0 ? n === 1 || !section : n > last && n <= last + 3)) {
      if (current.rows.length) questions.push(current);
      // 版面识别可能把几道短题并成一段：题号取到段内最后一个
      const inside = strong ? [] : row.text.split('\n').map(t => Number(t.match(NUMBER)?.[1] || 0)).filter(v => v > n);
      last = Math.max(n, ...inside);
      current = { section, from: n, to: last, rows: [...pending, row] };
      pending = [];
    } else if (pending.length) pending.push(row);
    else current.rows.push(row);
  }
  if (pending.length) questions.push({ section, rows: pending });
  if (current.rows.length) questions.push(current);
  if (questions.filter(q => q.from).length < 2) return null;
  // 同一页里紧挨着的一两行小题（判断题等）并到一起；留了答题空白的不并
  const tiny = q => {
    const own = q.rows.filter(r => !SECTION.test(r.text));
    return !strong && own.flatMap(r => r.text.split('\n')).length <= 2 && own.every(r => r.span < 0.12);
  };
  const merged = [];
  for (const q of questions) {
    const prev = merged.at(-1);
    if (q.from && prev?.from && prev.section === q.section && tiny(q) && prev.tiny && prev.rows.at(-1).page === q.rows[0].page && heightOf(prev.rows) < 0.3) {
      prev.rows.push(...q.rows);
      prev.to = q.to;
    } else merged.push({ ...q, tiny: tiny(q) });
  }
  return merged.flatMap((q, group) => {
    const name = q.from ? `${q.section ? q.section + ' ' : ''}第 ${q.from === q.to ? q.from : `${q.from}–${q.to}`} 题` : q.section || '卷首';
    const parts = split(q.rows, r => r.para || SUB.test(r.text));
    return parts.map((part, i) => ({
      label: `${name}${parts.length > 1 ? ` 第 ${i + 1} 部分` : ''}${inBrackets(pageRange(part))}`, group, ...content(part),
    }));
  });
}

/** 一个文件的各页 → 片段列表 [{ label, pieces, group? }]。pages: [{ page, width, height, segments }] */
export function cut(kind, pages) {
  return cutRows(kind, dropRunning(pages).flatMap(rowsOf));
}

/** 已经排好的行 → 片段。 */
export function cutRows(kind, rows) {
  return (kind === 'exam' && cutExam(rows)) || cutNotes(rows);
}

/** 文字资料的类型：只可能是笔记或试卷。 */
export const guessRows = (name, rows) => guessKind(name, Array.from({ length: Math.ceil(rows.length / 20) }, (_, i) => ({ width: 1, height: 1.4, segments: rows.slice(i * 20, i * 20 + 20) })));

/** 猜资料类型。pages 的 segments 为空表示没有文字层。 */
export function guessKind(name, pages) {
  const texts = pages.map(p => p.segments.map(s => s.text).join('\n'));
  const chars = median(texts.map(t => t.replace(/\s/g, '').length));
  const wide = pages.filter(p => p.width > p.height).length > pages.length / 2;
  const large = median(pages.map(p => Math.max(p.width, p.height))) > 1100 && Math.abs(median(pages.map(p => p.width / p.height)) - Math.SQRT2) < 0.03; // A3 横版
  if (wide && !(large && (chars > 300 || !chars))) return 'slides';
  const numbered = texts.join('\n').split('\n').filter(t => STRONG.test(t) || NUMBER.test(t)).length;
  return EXAM.test(name.replace(/[_-]/g, ' ') + '\n' + texts.slice(0, 2).join('\n')) && numbered >= 2 ? 'exam' : 'notes';
}
