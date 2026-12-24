// 读 Word、PPTX、Markdown、txt 的文字，不依赖 DOM，也不用第三方库。
// Word、md、txt → 行 [{ text, para, title, h, span, figures }]，交给 cut.js 的 cutRows 切成片段；PPTX → 每页文字，页面图片由 pptx.js 画。

const MAX_ENTRY = 300 * 1024 * 1024; // 解压后单个文件的上限，防压缩炸弹
export const MAX_CHARS = 1_000_000; // 一份文字资料最多多少字

// ---------- ZIP ----------

/** 返回 { names, bytes(name), text(name) }；不是 ZIP 时抛错。 */
export function openZip(buffer) {
  const data = new Uint8Array(buffer), view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let end = data.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('文件损坏，或者不是真正的 Office 文件');
  const entries = new Map(), decoder = new TextDecoder();
  for (let i = 0, at = view.getUint32(end + 16, true); i < view.getUint16(end + 10, true); i++) {
    if (at + 46 > data.length || view.getUint32(at, true) !== 0x02014b50) throw new Error('文件损坏');
    const nameSize = view.getUint16(at + 28, true);
    const name = decoder.decode(data.subarray(at + 46, at + 46 + nameSize)).replaceAll('\\', '/');
    entries.set(name, { method: view.getUint16(at + 10, true), packed: view.getUint32(at + 20, true), size: view.getUint32(at + 24, true), start: view.getUint32(at + 42, true) });
    at += 46 + nameSize + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  async function bytes(name) {
    const e = entries.get(name);
    if (!e) return null;
    if (e.size > MAX_ENTRY) throw new Error('文件里的内容太大');
    const from = e.start + 30 + view.getUint16(e.start + 26, true) + view.getUint16(e.start + 28, true);
    const packed = data.subarray(from, from + e.packed);
    if (e.method === 0) return packed;
    if (e.method !== 8) throw new Error('不支持的压缩方式');
    const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const out = new Uint8Array(e.size);
    for (let at = 0; ;) {
      const { done, value } = await reader.read();
      if (done) return out;
      if (at + value.length > e.size) { reader.cancel().catch(() => {}); throw new Error('文件损坏'); }
      out.set(value, at);
      at += value.length;
    }
  }
  return { names: [...entries.keys()], bytes, text: async name => { const b = await bytes(name); return b && decoder.decode(b); } };
}

// ---------- XML ----------

// 前缀由生成文件的软件决定，统一成常用的那几个
const SPACES = [[/wordprocessingml/, 'w'], [/drawingml\/(2006\/)?main$/, 'a'], [/officeDocument\/(2006\/)?math$/, 'm'], [/presentationml/, 'p'],
  [/officeDocument\/(2006\/)?relationships$/, 'r'], [/markup-compatibility/, 'mc'], [/schemas-microsoft-com:vml/, 'v'], [/drawingml\/(2006\/)?chart$/, 'c'], [/drawingml\/(2006\/)?diagram$/, 'dgm']];
const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const unescape = s => s.replace(/&(?:#x([0-9a-f]+)|#([0-9]+)|(\w+));/gi, (m, hex, dec, name) => {
  if (name) return ENTITIES[name] ?? m;
  const code = hex ? parseInt(hex, 16) : Number(dec);
  return code <= 0x10ffff ? String.fromCodePoint(code) : '';
});

/** OOXML 用的小解析器 → { name, attrs, children }，文字是字符串。 */
export function parseXml(source) {
  const root = { name: '', attrs: {}, children: [], ns: {} }, stack = [root];
  const token = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[^>]*>|<\/[^>]*>|<([^\s/>]+)((?:\s+[^\s=>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  for (const [whole, cdata, tag, attrText, closed, text] of source.matchAll(token)) {
    const parent = stack.at(-1);
    if (cdata !== undefined) parent.children.push(cdata);
    else if (text !== undefined) parent.children.push(unescape(text));
    else if (whole.startsWith('</')) { if (stack.length > 1) stack.pop(); }
    else if (tag) {
      const raw = [...attrText.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(m => [m[1], unescape(m[2] ?? m[3])]);
      let ns = parent.ns;
      for (const [k, v] of raw) if (k === 'xmlns' || k.startsWith('xmlns:')) {
        if (ns === parent.ns) ns = { ...ns };
        ns[k.slice(6)] = SPACES.find(([re]) => re.test(v))?.[1] ?? k.slice(6);
      }
      const named = (name, bare) => {
        const i = name.indexOf(':');
        if (i < 0) return bare && ns[''] ? `${ns['']}:${name}` : name;
        return `${ns[name.slice(0, i)] ?? name.slice(0, i)}:${name.slice(i + 1)}`;
      };
      const node = { name: named(tag, true), attrs: Object.fromEntries(raw.map(([k, v]) => [named(k), v])), children: [], ns };
      parent.children.push(node);
      if (!closed) stack.push(node);
    }
  }
  return root;
}

const kids = (node, name) => (node?.children || []).filter(c => c.name && (!name || c.name === name));
const kid = (node, name) => kids(node, name)[0];
const find = (node, name) => { for (const c of kids(node)) { const hit = c.name === name ? c : find(c, name); if (hit) return hit; } };
const val = (node, name, attr = 'w:val') => kid(node, name)?.attrs[attr];
const plain = node => (node?.children || []).map(c => typeof c === 'string' ? c : plain(c)).join('');

async function relations(zip, part) {
  const cut = part.lastIndexOf('/') + 1, dir = part.slice(0, cut);
  const xml = await zip.text(`${dir}_rels/${part.slice(cut)}.rels`), out = {};
  for (const r of xml ? kids(parseXml(xml).children.find(c => c.name)) : []) {
    if (r.attrs.TargetMode === 'External') continue;
    const target = r.attrs.Target || '', path = [];
    for (const step of (target.startsWith('/') ? target.slice(1) : dir + target).split('/')) if (step === '..') path.pop(); else if (step !== '.') path.push(step);
    out[r.attrs.Id] = { path: path.join('/'), type: (r.attrs.Type || '').split('/').pop() };
  }
  return out;
}

async function mainPart(zip, fallback) {
  const rel = Object.values(await relations(zip, '')).find(r => r.type === 'officeDocument');
  return rel && zip.names.includes(rel.path) ? rel.path : fallback;
}

// ---------- 公式（OMML → LaTeX） ----------

const CJK = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const FUNCTIONS = /^(?:arcsin|arccos|arctan|sin|cos|tan|cot|sec|csc|sinh|cosh|tanh|log|ln|lg|exp|max|min|sup|inf|lim|det|gcd|Pr|arg|dim|ker)$/;
const NARY = { '∑': '\\sum', '∏': '\\prod', '∫': '\\int', '∬': '\\iint', '∭': '\\iiint', '∮': '\\oint', '⋃': '\\bigcup', '⋂': '\\bigcap', '⋁': '\\bigvee', '⋀': '\\bigwedge' };
const ACCENTS = { '\u0302': '\\hat', '\u0303': '\\tilde', '\u0304': '\\bar', '\u0305': '\\overline', '¯': '\\bar', '\u0307': '\\dot', '\u0308': '\\ddot', '\u20d7': '\\vec', '→': '\\vec', '\u030c': '\\check', '\u0306': '\\breve', '^': '\\hat', '~': '\\tilde' };
const DELIMITERS = { '{': '\\{', '}': '\\}', '‖': '\\|', '〈': '\\langle ', '〉': '\\rangle ', '⟨': '\\langle ', '⟩': '\\rangle ', '⌈': '\\lceil ', '⌉': '\\rceil ', '⌊': '\\lfloor ', '⌋': '\\rfloor ', '': '.' };
const escapeTex = s => s.replace(/[\\{}$%#&_~^]/g, c => ({ '\\': '\\backslash ', '~': '\\sim ', '^': '\\hat{}' })[c] ?? '\\' + c);
const asText = s => `\\text{${s.replace(/[\\{}$%#&_~^]/g, c => '{}$%#&_'.includes(c) ? '\\' + c : ' ')}}`;

function mathRun(node) {
  const text = kids(node, 'm:t').map(plain).join('').replace(/[\u{1d400}-\u{1d7ff}]/gu, c => c.normalize('NFKC'));
  if (!text.trim()) return text && ' ';
  if (kid(kid(node, 'm:rPr'), 'm:nor') && !/^[\d\s.,+\-=()]+$/.test(text)) return asText(text);
  return text.split(/([\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]+)/).filter(Boolean).map(s => CJK.test(s) ? asText(s) : FUNCTIONS.test(s.trim()) ? `\\${s.trim()} ` : escapeTex(s)).join('');
}

/** 一个公式节点 → LaTeX。 */
export function latex(node) {
  if (typeof node === 'string') return '';
  const part = name => latex({ name: '', children: kids(kid(node, name)) });
  const prop = (group, name) => { const p = kid(kid(node, group), name); return p && (p.attrs['m:val'] ?? ''); };
  const off = v => v === undefined || v === '0' || v === 'off' || v === 'false';
  switch (node.name) {
    case 'm:r': return mathRun(node);
    case 'm:f': {
      const type = prop('m:fPr', 'm:type');
      if (type === 'lin' || type === 'skw') return `{${part('m:num')}}/{${part('m:den')}}`;
      return type === 'noBar' ? `\\genfrac{}{}{0pt}{}{${part('m:num')}}{${part('m:den')}}` : `\\frac{${part('m:num')}}{${part('m:den')}}`;
    }
    case 'm:sSup': return `{${part('m:e')}}^{${part('m:sup')}}`;
    case 'm:sSub': return `{${part('m:e')}}_{${part('m:sub')}}`;
    case 'm:sSubSup': return `{${part('m:e')}}_{${part('m:sub')}}^{${part('m:sup')}}`;
    case 'm:sPre': return `{}_{${part('m:sub')}}^{${part('m:sup')}}{${part('m:e')}}`;
    case 'm:rad': { const deg = part('m:deg'); return `\\sqrt${deg.trim() && off(prop('m:radPr', 'm:degHide')) ? `[${deg}]` : ''}{${part('m:e')}}`; }
    case 'm:nary': {
      const sub = part('m:sub'), sup = part('m:sup'), chr = prop('m:naryPr', 'm:chr') ?? '∫';
      return `${NARY[chr] || chr}${sub.trim() ? `_{${sub}}` : ''}${sup.trim() ? `^{${sup}}` : ''} ${part('m:e')}`;
    }
    case 'm:d': {
      const edge = (name, usual) => { const c = prop('m:dPr', name) ?? usual; return DELIMITERS[c] ?? c; };
      const parts = kids(node, 'm:e').map(e => latex({ name: '', children: e.children }));
      return `\\left${edge('m:begChr', '(')}${parts.join(edge('m:sepChr', '|'))}\\right${edge('m:endChr', ')')}`;
    }
    case 'm:func': return `${part('m:fName')}{${part('m:e')}}`;
    case 'm:limLow': { const e = part('m:e'); return /^\\(?:max|min|sup|inf|lim)\s*$/.test(e) ? `${e.trim()}_{${part('m:lim')}}` : `\\underset{${part('m:lim')}}{${e}}`; }
    case 'm:limUpp': return `\\overset{${part('m:lim')}}{${part('m:e')}}`;
    case 'm:acc': return `${ACCENTS[prop('m:accPr', 'm:chr') ?? '\u0302'] || '\\hat'}{${part('m:e')}}`;
    case 'm:bar': return `${prop('m:barPr', 'm:pos') === 'top' ? '\\overline' : '\\underline'}{${part('m:e')}}`;
    case 'm:groupChr': return `${prop('m:groupChrPr', 'm:pos') === 'top' ? '\\overbrace' : '\\underbrace'}{${part('m:e')}}`;
    case 'm:borderBox': return `\\boxed{${part('m:e')}}`;
    case 'm:m': return `\\begin{matrix}${kids(node, 'm:mr').map(r => kids(r, 'm:e').map(e => latex({ name: '', children: e.children })).join(' & ')).join(' \\\\ ')}\\end{matrix}`;
    case 'm:eqArr': return `\\begin{aligned}${kids(node, 'm:e').map(e => latex({ name: '', children: e.children }).replaceAll('\\&', '&')).join(' \\\\ ')}\\end{aligned}`;
    default: return /Pr$/.test(node.name) ? '' : kids(node).map(latex).join('');
  }
}

const inlineMath = node => { const t = latex(node).trim(); return t && `\\(${t}\\)`; };
const displayMath = node => kids(node, 'm:oMath').map(m => latex(m).trim()).filter(Boolean).map(t => `\\[${t}\\]`).join('\n');

// ---------- 行 ----------

const LINE = 0.035; // 一行字的高度，以栏宽为 1；一行按 45 个汉字算。和 cut.js 里 PDF 行的单位一致
const width = text => [...text].reduce((n, c) => n + (c > '\u2e7f' ? 1 : 0.5), 0);
const LONG_LINE = 700; // 一段再长就按句子拆开

function row(text, { para = true, title = false, figures = [] } = {}) {
  const lines = text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(width(l) / 45)), 0);
  const h = lines * LINE + figures.reduce((s, f) => s + Math.min(0.8, f.height || 0.25), 0);
  return { page: 0, text, para, title, h, span: h, figures };
}

/** 太长的一段拆成几行；公式不拆。 */
function sentences(text) {
  if (width(text) <= LONG_LINE) return [text];
  const out = [''];
  for (const part of text.match(/\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|[。！？；!?;]|\.(?=\s)|[^。！？；!?;.\\]+|[\s\S]/g)) {
    if (width(out.at(-1)) > LONG_LINE * 0.6 && /[。！？；!?;.\n]$/.test(out.at(-1))) out.push('');
    if (width(out.at(-1)) + width(part) > LONG_LINE * 1.5) out.push('');
    out[out.length - 1] += part;
  }
  // 没有标点的超长串（一整行数据之类）硬切
  return out.flatMap(t => width(t) > LONG_LINE * 2 && !/\\[([]/.test(t) ? t.match(new RegExp(`[\\s\\S]{1,${LONG_LINE}}`, 'g')) : [t]).filter(t => t.trim());
}

/** 表格太长时按行拆，每段都带表头。 */
function tableRows(lines, figures = []) {
  const [head, rule, ...body] = lines, out = [];
  let part = [];
  const flush = () => { if (part.length || !out.length) out.push([head, rule, ...part].join('\n')); part = []; };
  for (const line of body) {
    if (part.length && width(part.join('')) + width(line) > LONG_LINE) flush();
    part.push(line);
  }
  if (part.length || !out.length) flush();
  return out.map((t, i) => row(t, { para: i === 0, figures: figures.filter(f => t.includes(`[图${f.no}]`)) }));
}

/** 标题后面紧跟的一行不另起一段，免得标题落在片段末尾。 */
function settle(rows) {
  rows.forEach((r, i) => { if (i && rows[i - 1].title && !r.title) r.para = false; });
  if (rows.reduce((n, r) => n + r.text.length, 0) > MAX_CHARS) throw new Error(`文字超过 ${MAX_CHARS / 10000} 万字，请拆成几份再传`);
  return rows;
}

// ---------- txt、Markdown ----------

/** 按 BOM、UTF-8、GB18030 的顺序认编码。 */
export function decodeText(buffer) {
  const b = new Uint8Array(buffer);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { text = new TextDecoder('gb18030').decode(b); }
  const strange = (text.slice(0, 20000).match(/[\0-\x08\x0e-\x1f\ufffd]/g) || []).length;
  if (strange > Math.max(3, Math.min(text.length, 20000) * 0.01)) throw new Error('这不是文字文件，或者编码认不出来');
  return text;
}

const lineBlocks = text => text.replace(/\r\n?/g, '\n').split('\n');

export function readTxt(text) {
  const lines = lineBlocks(text), spaced = lines.filter(l => !l.trim()).length > 0;
  const rows = [];
  let fresh = true;
  for (const line of lines) {
    if (!line.trim()) { fresh = true; continue; }
    sentences(line.trimEnd()).forEach((t, i) => rows.push(row(t, { para: fresh || !spaced || i > 0 })));
    fresh = false;
  }
  return { rows: settle(rows), missing: 0 };
}

/** 行内：$ 公式改成 \( \)，去掉强调符号，图片只留说明。代码原样保留。 */
function inline(text, lost) {
  return text.split(/(`[^`]+`)/).map((s, i) => i % 2 ? s : s
    .replace(/!\[([^\]]*)\]\([^)]*\)|!\[\[([^\]|]+)[^\]]*\]\]|<img\b[^>]*>/gi, (m, alt, wiki) => { lost.count++; return `[图片${alt || wiki ? '：' + (alt || wiki) : ''}（没有读到）]`; })
    .split(/(\\\(.*?\\\)|\\\[.*?\\\]|(?<![\\$])\$\$[^$]+\$\$|(?<![\\$])\$(?=\S)(?:\\.|[^$\\])*?(?<=\S)\$(?!\d))/)
    .map((t, k) => k % 2 ? (t.startsWith('$$') ? `\\[${t.slice(2, -2)}\\]` : t.startsWith('$') ? `\\(${t.slice(1, -1)}\\)` : t)
      : t.replace(/\*\*(?=\S)(.+?)\*\*|__(?=\S)(.+?)__/g, '$1$2').replace(/\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/g, '$1').replace(/\\\$/g, '$')).join('')).join('');
}

export function readMarkdown(text) {
  const lines = lineBlocks(text.replace(/^\ufeff/, '')), rows = [], lost = { count: 0 };
  let i = 0, fresh = true;
  if (lines[0]?.trim() === '---') { const end = lines.findIndex((l, k) => k && /^(?:---|\.\.\.)\s*$/.test(l)); if (end > 0) i = end + 1; }
  for (; i < lines.length; i++) {
    const line = lines[i], trimmed = line.trim();
    if (!trimmed || /^<!--.*-->$/.test(trimmed)) { fresh = true; continue; }
    const fence = trimmed.match(/^(```+|~~~+)/)?.[1];
    if (fence) {
      const code = [line];
      while (++i < lines.length) { code.push(lines[i]); if (lines[i].trim().startsWith(fence)) break; }
      for (let k = 0; k < code.length; k += 40) rows.push(row(code.slice(k, k + 40).join('\n'), { para: k > 0 || fresh }));
      fresh = false;
      continue;
    }
    const open = trimmed.startsWith('$$') ? '$$' : trimmed.startsWith('\\[') ? '\\[' : '', close = open === '$$' ? '$$' : '\\]';
    if (open && !trimmed.slice(2).includes(close)) {
      const body = [trimmed.slice(2)];
      while (++i < lines.length && !lines[i].includes(close)) body.push(lines[i]);
      const [last = '', rest = ''] = (lines[i] || '').split(close);
      rows.push(row(`\\[${[...body, last].join('\n').trim()}\\]${rest}`, { para: false }));
      continue;
    }
    if (trimmed.includes('|') && /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] || '') && lines[i + 1].includes('|')) {
      const table = [];
      while (i < lines.length && lines[i].includes('|')) table.push(inline(lines[i++].trim(), lost));
      i--;
      rows.push(...tableRows(table));
      fresh = true;
      continue;
    }
    const heading = trimmed.match(/^#{1,6}\s+(.*?)\s*#*$/);
    if (heading) rows.push(row(inline(heading[1], lost) || ' ', { title: true }));
    else if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) { fresh = true; continue; }
    else sentences(inline(line.replace(/^\s*(?:>\s?)+/, ''), lost).trimEnd()).forEach((t, k) => rows.push(row(t, { para: fresh || k > 0 })));
    fresh = Boolean(heading);
  }
  return { rows: settle(rows.filter(r => r.text.trim())), missing: lost.count };
}

// ---------- Word ----------

const SUPER = Object.fromEntries([...'0123456789+-=()ni'].map((c, i) => [c, '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ'[i]]));
const SUB = Object.fromEntries([...'0123456789+-=()'].map((c, i) => [c, '₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎'[i]]));
/** 上下标：x2 和 x² 不是一回事。能用现成字符就用，否则写成 ^{…}、_{…}。 */
function raised(text, up) {
  if (!text.trim()) return text;
  const map = up ? SUPER : SUB;
  return [...text].every(c => map[c]) ? [...text].map(c => map[c]).join('') : `${up ? '^' : '_'}{${text}}`;
}

const DIGITS = '零一二三四五六七八九';
const chinese = n => n < 10 ? DIGITS[n] : n < 100 ? `${n < 20 ? '' : DIGITS[Math.floor(n / 10)]}十${n % 10 ? DIGITS[n % 10] : ''}` : String(n);
const letters = n => String.fromCharCode(97 + (n - 1) % 26).repeat(Math.ceil(n / 26));
const roman = n => [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]
  .reduce((s, [v, t]) => { while (n >= v) { s += t; n -= v; } return s; }, '');
function numeral(n, format = 'decimal') {
  if (/^chinese|^taiwanese|^ideographTraditional|^japanese/.test(format)) return chinese(n);
  if (format === 'decimalEnclosedCircle' || format === 'decimalEnclosedCircleChinese') return n >= 1 && n <= 20 ? String.fromCharCode(0x245f + n) : String(n);
  const text = { lowerLetter: letters, upperLetter: k => letters(k).toUpperCase(), lowerRoman: roman, upperRoman: k => roman(k).toUpperCase() }[format];
  return text ? text(Math.max(1, n)) : String(n);
}

/** 自动编号（题号、章节号多半是 Word 生成的，正文里没有）。返回 (段落属性) => 编号文字。 */
function numbering(xml, styles) {
  const root = xml ? kid(parseXml(xml), 'w:numbering') : null, abstracts = new Map(), nums = new Map(), counts = new Map();
  const level = l => ({ start: Number(val(l, 'w:start') ?? 1), format: val(l, 'w:numFmt'), text: val(l, 'w:lvlText') ?? '' });
  for (const a of kids(root, 'w:abstractNum')) abstracts.set(a.attrs['w:abstractNumId'], new Map(kids(a, 'w:lvl').map(l => [Number(l.attrs['w:ilvl']), level(l)])));
  for (const n of kids(root, 'w:num')) {
    const id = val(n, 'w:abstractNumId'), levels = new Map(abstracts.get(id));
    let own = false;
    for (const o of kids(n, 'w:lvlOverride')) {
      const i = Number(o.attrs['w:ilvl']), l = kid(o, 'w:lvl'), start = val(o, 'w:startOverride');
      if (l) levels.set(i, level(l));
      if (start !== undefined && levels.has(i)) { levels.set(i, { ...levels.get(i), start: Number(start) }); own = true; }
    }
    nums.set(n.attrs['w:numId'], { levels, key: own ? 'n' + n.attrs['w:numId'] : 'a' + id }); // 没有重新起头的几个列表接着数
  }
  return pPr => {
    const style = styles.get(val(pPr, 'w:pStyle')), direct = kid(pPr, 'w:numPr');
    const id = val(direct, 'w:numId') ?? style?.num, i = Number(val(direct, 'w:ilvl') ?? style?.level ?? 0), num = nums.get(id);
    const now = num?.levels.get(i);
    if (!now || now.format === 'none') return '';
    const count = counts.get(num.key) || [];
    counts.set(num.key, count);
    count[i] = (count[i] ?? now.start - 1) + 1;
    count.length = i + 1; // 下级重新数
    if (now.format === 'bullet') return '- ';
    const text = now.text.replace(/%([1-9])/g, (m, k) => { const l = num.levels.get(k - 1); return numeral(count[k - 1] ?? l?.start ?? 1, l?.format); });
    return text && text + ' ';
  };
}

function readStyles(xml) {
  const out = new Map(), root = xml ? kid(parseXml(xml), 'w:styles') : null;
  for (const s of kids(root, 'w:style')) {
    const pPr = kid(s, 'w:pPr'), num = kid(pPr, 'w:numPr'), outline = val(pPr, 'w:outlineLvl');
    out.set(s.attrs['w:styleId'], { base: val(s, 'w:basedOn'), heading: outline !== undefined ? Number(outline) < 9 : /^(?:heading|标题)\s*[1-9]$|^title$/i.test(val(s, 'w:name') || '') || undefined, num: val(num, 'w:numId'), level: val(num, 'w:ilvl') });
  }
  for (const s of out.values()) for (let b = out.get(s.base), hops = 0; b && hops < 10; b = out.get(b.base), hops++) for (const k of ['heading', 'num', 'level']) s[k] ??= b[k];
  return out;
}

const SKIP = new Set(['w:pPr', 'w:rPr', 'w:del', 'w:moveFrom', 'w:instrText', 'w:delText', 'w:sectPr', 'w:tblPr', 'w:tblGrid', 'w:trPr', 'w:tcPr', 'wp:docPr', 'wps:bodyPr']);
const PICTURE = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' };
const COLUMN = 5_300_000; // 正文栏宽，约 14.7 厘米（EMU）

/** → { rows, missing, media(path) }。插图在文字里留 [图N] 的位置；浏览器画不了的图（WMF、EMF、图表）记在 missing。 */
export async function readDocx(buffer) {
  const zip = openZip(buffer);
  if (zip.names.includes('EncryptedPackage')) throw new Error('Word 文件有密码，请先去掉密码');
  const main = await mainPart(zip, 'word/document.xml'), xml = await zip.text(main);
  if (!xml) throw new Error('不是 Word 文件');
  const rels = await relations(zip, main), of = type => Object.values(rels).find(r => r.type === type)?.path;
  const styles = readStyles(await zip.text(of('styles') || 'word/styles.xml'));
  const number = numbering(await zip.text(of('numbering') || 'word/numbering.xml'), styles);
  const figures = [];
  let missing = 0, box = [];

  const figure = (id, size) => {
    const path = rels[id]?.path, type = PICTURE[path?.split('.').pop().toLowerCase()];
    if (!type || !zip.names.includes(path)) { missing++; return '[图：没有读到]'; }
    const f = { no: figures.length + 1, path, type, width: size ? size[0] / COLUMN : 0, height: size ? size[1] / COLUMN : 0 };
    figures.push(f);
    box.push(f);
    return `[图${f.no}]`;
  };
  function text(node, size) {
    if (typeof node === 'string' || SKIP.has(node.name)) return '';
    const each = list => list.map(c => text(c, size)).join('');
    switch (node.name) {
      case 'w:t': return plain(node);
      case 'w:r': {
        const align = val(kid(node, 'w:rPr'), 'w:vertAlign'), inner = each(node.children);
        return (align === 'superscript' || align === 'subscript') && !inner.includes('[图') ? raised(inner, align === 'superscript') : inner;
      }
      case 'w:tab': return ' ';
      case 'w:br': case 'w:cr': return node.attrs['w:type'] === 'page' ? '' : '\n';
      case 'w:noBreakHyphen': return '-';
      case 'm:oMath': return inlineMath(node);
      case 'm:oMathPara': return `\n${displayMath(node)}\n`;
      case 'mc:AlternateContent': return each(kids(kid(node, 'mc:Choice') || kid(node, 'mc:Fallback')));
      case 'wp:inline': case 'wp:anchor': {
        const e = kid(node, 'wp:extent')?.attrs;
        size = e && [Number(e.cx), Number(e.cy)];
        return each(node.children);
      }
      case 'v:shape': { // 旧格式图片和 MathType 公式
        const unit = { pt: 12700, in: 914400, cm: 360000, mm: 36000, px: 9525, '': 9525 };
        const [w, h] = ['width', 'height'].map(k => { const m = (node.attrs.style || '').match(new RegExp(`(?:^|;)\\s*${k}:\\s*([\\d.]+)(pt|in|cm|mm|px|)`)); return m ? m[1] * unit[m[2]] : 0; });
        size = w && h ? [w, h] : undefined;
        return each(node.children);
      }
      case 'a:blip': return node.attrs['r:embed'] ? figure(node.attrs['r:embed'], size) : '';
      case 'v:imagedata': return figure(node.attrs['r:id'], size);
      case 'c:chart': case 'dgm:relIds': missing++; return '[图表：没有读到]';
      case 'w:p': return each(node.children) + '\n'; // 文本框里的段落
      default: return each(node.children);
    }
  }
  const tidy = s => s.replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n\s*/g, '\n').trim();
  const collect = run => { const before = box; box = []; const out = run(), mine = box; box = before; return [out, mine]; };

  function paragraph(p) {
    const pPr = kid(p, 'w:pPr'), [body, mine] = collect(() => tidy(text({ name: '', children: p.children })));
    if (!body) return [];
    const outline = val(pPr, 'w:outlineLvl');
    const title = body.length < 80 && (outline !== undefined ? Number(outline) < 9 : styles.get(val(pPr, 'w:pStyle'))?.heading === true);
    return (number(pPr) + body).split('\n').flatMap(sentences).map((t, i) => row(t, { para: i === 0 || width(t) > LONG_LINE / 2, title: title && i === 0, figures: mine.filter(f => t.includes(`[图${f.no}]`)) }));
  }
  function table(t) {
    const lines = kids(t, 'w:tr').map(tr => kids(tr).flatMap(c => c.name === 'w:sdt' ? kids(kid(c, 'w:sdtContent'), 'w:tc') : c.name === 'w:tc' ? [c] : []));
    if (lines.every(cells => cells.length <= 1)) return lines.flat().flatMap(body); // 只用来画框的单列表格
    const [grid, mine] = collect(() => lines.map(cells => cells.flatMap(c => {
      const pr = kid(c, 'w:tcPr'), merged = kid(pr, 'w:vMerge'), span = Math.min(60, Number(val(pr, 'w:gridSpan') ?? 1));
      const inner = merged && merged.attrs['w:val'] !== 'restart' ? '' : body(c).map(r => r.text).join(' ').replace(/\n/g, ' ')
        .split(/(\\\(.*?\\\)|\\\[.*?\\\])/).map((s, i) => i % 2 ? s : s.replaceAll('|', '\\|')).join('');
      return [inner, ...Array(Math.max(0, span - 1)).fill('')];
    })));
    const size = Math.max(...grid.map(r => r.length));
    const md = grid.filter(r => r.some(Boolean)).map(r => `| ${Array.from({ length: size }, (_, i) => r[i] || '').join(' | ')} |`);
    return md.length ? tableRows([md[0], `|${' --- |'.repeat(size)}`, ...md.slice(1)], mine) : [];
  }
  function body(node) {
    return kids(node).flatMap(c => {
      if (c.name === 'w:p') { const rows = paragraph(c); rows.forEach(r => box.push(...r.figures)); return rows; }
      if (c.name === 'w:tbl') { const rows = table(c); rows.forEach(r => box.push(...r.figures)); return rows; }
      if (c.name === 'mc:AlternateContent') return body(kid(c, 'mc:Choice') || kid(c, 'mc:Fallback'));
      return SKIP.has(c.name) ? [] : body(c);
    });
  }
  const rows = settle(body(find(parseXml(xml), 'w:body')));
  return { rows, missing, media: async f => new Blob([await zip.bytes(f.path)], { type: f.type }) };
}

// ---------- PPTX ----------

/** 每页的文字（公式是 LaTeX，表格是 Markdown），按放映顺序。 */
export async function readPptx(buffer) {
  const zip = openZip(buffer);
  if (zip.names.includes('EncryptedPackage')) throw new Error('PPT 有密码，请先去掉密码');
  const main = await mainPart(zip, 'ppt/presentation.xml'), xml = await zip.text(main);
  if (!xml) throw new Error('不是 PPTX 文件');
  const rels = await relations(zip, main), out = [];
  const line = node => {
    if (typeof node === 'string') return '';
    if (node.name === 'a:t') return plain(node);
    if (node.name === 'a:br') return '\n';
    if (node.name === 'a:r') { const shift = Number(kid(node, 'a:rPr')?.attrs.baseline || 0), t = plain(kid(node, 'a:t')); return shift ? raised(t, shift > 0) : t; }
    if (node.name === 'm:oMathPara') return displayMath(node);
    if (node.name === 'm:oMath') return inlineMath(node);
    if (node.name === 'mc:AlternateContent') return line(kid(node, 'mc:Choice') || kid(node, 'mc:Fallback') || '');
    return /Pr$/.test(node.name) ? '' : node.children.map(line).join('');
  };
  const paragraphs = node => kids(node).flatMap(c => {
    if (c.name === 'a:p') return [line(c).trim()];
    if (c.name === 'mc:AlternateContent') return paragraphs(kid(c, 'mc:Choice') || kid(c, 'mc:Fallback'));
    if (c.name !== 'a:tbl') return paragraphs(c);
    const rows = kids(c, 'a:tr').map(r => `| ${kids(r, 'a:tc').map(t => paragraphs(t).join(' ').replace(/\n/g, ' ')).join(' | ')} |`);
    return rows.length ? [rows[0], `|${' --- |'.repeat(kids(kids(c, 'a:tr')[0], 'a:tc').length)}`, ...rows.slice(1)] : [];
  }).filter(Boolean);
  for (const id of kids(find(parseXml(xml), 'p:sldIdLst'), 'p:sldId')) {
    const slide = await zip.text(rels[id.attrs['r:id']]?.path);
    out.push(slide ? paragraphs(find(parseXml(slide), 'p:cSld')).join('\n') : '');
  }
  return out;
}
