// 课件练习页面：读资料、调度出题、作答批改。文件只在浏览器里读取，出题用到的页面图片和文字发给模型网关。
import * as core from './core.js';
import { SCAN_PAGES, scanError, scanReport } from './scan.js';
import { KINDS, cut, cutRows, guessKind, guessRows, inkSegments, textSegments } from './cut.js';
import { decodeText, readDocx, readMarkdown, readTxt } from './office.js';
import { openPptx } from './pptx.js';
import { cropImage, figureSheet, grayPage, pageCanvas } from './render.js';
import { blocks } from './table.js';

const PDFJS = '/assets/vendor/pdfjs/';
const MAX_FILE = 200 * 1024 * 1024;
const MAX_TOTAL = 300 * 1024 * 1024;
const MAX_QUESTIONS = 30; // 一次最多出几道，和 site/practice.mjs 的输入框一致

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const math = node => window.renderMathInElement?.(node, {
  delimiters: [{ left: '\\(', right: '\\)', display: false }, { left: '\\[', right: '\\]', display: true }],
  throwOnError: false,
});

/** 题干、选项、解析：保留换行，Markdown 表格画成表格。prefix 是接在最前面的序号或对错标记。 */
function rich(cls, source, prefix = '') {
  const box = el('div', cls), list = blocks(source);
  if (prefix) {
    if (list[0]?.type === 'text') list[0].text = prefix + list[0].text;
    else list.unshift({ type: 'text', text: prefix });
  }
  for (const block of list) {
    if (block.type === 'text') {
      box.append(el('div', 'md-text', block.text));
      continue;
    }
    const wrap = el('div', 'md-table'), table = el('table');
    const row = (values, tag) => {
      const tr = el('tr');
      values.forEach((value, i) => {
        const cell = el(tag, '', value);
        cell.style.textAlign = block.align[i];
        tr.append(cell);
      });
      return tr;
    };
    const head = el('thead'), body = el('tbody');
    head.append(row(block.head, 'th'));
    block.rows.forEach(values => body.append(row(values, 'td')));
    table.append(head, body);
    wrap.append(table);
    box.append(wrap);
  }
  return box;
}

let config;
// 上传的文件 [{ doc, file, type, kind, pages: [{ page, width, height, segments, scan }], units }]；Word、md、txt 没有 doc，pages 为空，内容在 rows
let sources = [];
// 出题单位：PPT 是页，笔记、试卷是切出来的片段 [{ doc, file, kind, page | pieces | figures, label, group, text, image }]
let pages = [];
let retired = []; // 换掉的 PPTX：旧题还可能要看它的页面，下次出题时才释放
let running = null; // AbortController
let loading = 0;
const answered = new Map();
let items = []; // 已展示的题

function say(id, text, bad = false) {
  $(id).textContent = text;
  $(id).classList.toggle('error', bad);
}

async function loadPdfjs() {
  const lib = await import(PDFJS + 'pdf.min.mjs');
  lib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs';
  return lib;
}

async function addFiles(list) {
  if (running) return say('file-status', '正在出题，请先停止再换课件。', true);
  const files = [...list];
  if (!files.length) return;
  const token = ++loading;
  pages.forEach(p => { p.image = null; });
  pages = [];
  retired.push(...sources.map(s => s.doc).filter(d => d?.destroy && d.canvas));
  sources = [];
  if (!items.length) release();
  preparing++; // 上一批还在切的作废
  layoutAbort?.abort();
  $('file-list').replaceChildren();
  $('start').disabled = true;
  const wrong = files.find(f => !READERS[typeOf(f.name)]);
  if (wrong) return say('file-status', `${wrong.name} 的格式不支持。${/\.(?:doc|ppt|wps|dps|pages|key|rtf|odt|odp)$/i.test(wrong.name) ? '请先另存为 PDF、.docx 或 .pptx。' : '可以传 PDF、.docx、.pptx、.md、.txt。'}`, true);
  const big = files.find(f => f.size > MAX_FILE);
  if (big) return say('file-status', `${big.name} 超过单个文件 200 MB 上限。`, true);
  if (files.reduce((s, f) => s + f.size, 0) > MAX_TOTAL) return say('file-status', '这批课件合计超过 300 MB 上限。', true);
  say('file-status', '正在读取课件…');
  try {
    const next = [];
    for (const file of files.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))) {
      const type = typeOf(file.name);
      let source;
      try { source = await READERS[type](file, () => token === loading); }
      catch (error) { throw new Error(`${file.name}：${error.name === 'PasswordException' ? 'PDF 有密码，请先去掉密码' : error.message}`); }
      if (token !== loading) { source?.doc?.destroy?.(); next.forEach(s => s.doc?.destroy?.()); return; }
      next.push({ file: file.name, type, units: [], ...source });
    }
    sources = next;
    const size = files.reduce((s, f) => s + f.size, 0) / 1048576;
    sizeText = `${size.toFixed(1)} MB`;
    sources.forEach(listFile);
    await prepare();
  } catch (error) {
    if (token === loading) say('file-status', `读取失败。${error.message.replace(/。$/, '')}。`, true);
  }
}

const typeOf = name => name.match(/\.(\w+)$/)?.[1].toLowerCase().replace('markdown', 'md');

/** 各种文件 → { kind, pages, doc } 或 { kind, pages: [], rows }。live() 为假表示用户已经换了文件。 */
const READERS = {
  async pdf(file, live) {
    const lib = await loadPdfjs();
    const doc = await lib.getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      cMapUrl: PDFJS + 'cmaps/', cMapPacked: true,
      standardFontDataUrl: PDFJS + 'standard_fonts/',
      isEvalSupported: false,
    }).promise;
    const list = [];
    for (let i = 1; i <= doc.numPages && live(); i++) {
      const page = await doc.getPage(i), viewport = page.getViewport({ scale: 1 });
      const segments = textSegments((await page.getTextContent()).items, viewport);
      const chars = segments.reduce((s, x) => s + x.text.replace(/\s/g, '').length, 0);
      list.push({ page: i, width: viewport.width, height: viewport.height, segments: chars < 20 ? [] : segments, scan: chars < 20 });
    }
    return { doc, pages: list, kind: guessKind(file.name, list) };
  },
  async pptx(file) {
    const doc = await openPptx(await file.arrayBuffer());
    const list = Array.from({ length: doc.numPages }, (_, i) => ({ page: i + 1, width: doc.width, height: doc.height, segments: doc.texts[i] ? [{ text: doc.texts[i] }] : [] }));
    return { doc, pages: list, kind: 'slides' };
  },
  docx: async file => written(file, await readDocx(await file.arrayBuffer())),
  md: async file => written(file, readMarkdown(decodeText(await file.arrayBuffer()))),
  txt: async file => written(file, readTxt(decodeText(await file.arrayBuffer()))),
};

function written(file, { rows, missing, media }) {
  if (!rows.length) throw new Error('里面没有读到文字');
  return { pages: [], rows, missing, media, kind: guessRows(file.name, rows) };
}

function release() {
  retired.forEach(doc => doc.destroy());
  retired = [];
}

let sizeText = '';
let layoutAbort = null;
let preparing = 0;

/** 按各文件的类型切好，更新出题单位。改类型时也走这里。 */
async function prepare() {
  const turn = ++preparing;
  layoutAbort?.abort();
  const { signal } = layoutAbort = new AbortController();
  $('start').disabled = true;
  for (const source of sources) {
    if (source.kind !== 'slides' && !source.rows) await readScans(source, signal);
    if (turn !== preparing) return;
    const guess = source.chosen || source.rows || source.kind === 'slides' ? source.kind : guessKind(source.file, source.pages); // 扫描件识别出文字后再猜一次
    if (guess !== 'slides') source.kind = guess;
    source.units = source.rows ? cutRows(source.kind, source.rows) : source.kind === 'slides' ? source.pages.map(p => ({ page: p.page, label: `第 ${p.page} 页`, text: p.segments.map(s => s.text).join('\n') })) : cut(source.kind, source.pages);
    source.units = source.units.map(u => ({ ...u, doc: source.doc, media: source.media, file: source.file, kind: source.kind, image: null }));
    source.refresh();
  }
  pages = sources.flatMap(s => s.units);
  const total = sources.reduce((s, x) => s + x.pages.length, 0);
  const parts = sources.filter(s => s.kind !== 'slides').reduce((s, x) => s + x.units.length, 0);
  const missing = sources.filter(s => s.missing).map(s => `${s.file} 有 ${s.missing} 处图片或图表读不到${s.type === 'md' ? '（md 里只有图片的地址）' : ''}，它们重要的话请改传 PDF。`).join('');
  say('file-status', `已读取 ${sources.length} 个文件${total ? `、${total} 页` : ''}（${sizeText}）${parts ? `，笔记和试卷切成 ${parts} 个片段` : ''}。${scanReport(sources.filter(s => s.kind !== 'slides'))}${missing}`);
  $('start').disabled = !pages.length;
  warmUp(turn);
}

let urgent = false; // 出题正在要页面图片
/** PPTX 画一页要零点几秒：趁选题量、列考点的工夫先画好，按出题的取页顺序均匀铺开。出题要图时让路，换了文件就停。 */
async function warmUp(turn) {
  const units = pages;
  for (const no of core.focusOrder(units)) {
    const entry = units[no - 1];
    if (!entry.doc?.canvas || entry.image) continue;
    do await new Promise(r => setTimeout(r, urgent ? 500 : 30)); while (urgent && turn === preparing);
    if (turn !== preparing) return;
    await pageImage(entry).catch(() => {});
  }
}

/** 扫描页没有文字层：交后端识别版面，失败或超过上限就按空白行切，并记下原因。 */
async function readScans(source, signal) {
  const todo = source.pages.filter(p => p.scan && !p.segments.length);
  let done = 0, stop = '', sent = source.pages.filter(p => p.read).length;
  const slots = core.limiter(4);
  await Promise.all(todo.map(p => slots(async () => {
    if (signal.aborted) return;
    const { gray, width, height } = await renderQueue(() => grayPage(source.doc, p.page));
    const rough = inkSegments(gray, width, height); // 空白页不用送去识别
    let why = stop;
    if (rough.length && !stop && sent >= SCAN_PAGES) why = `超过每份 ${SCAN_PAGES} 页的识别上限`;
    else if (rough.length && !stop) {
      sent++;
      try {
        const image = await renderQueue(() => pageCanvas(source.doc, p.page, 1600).then(c => jpeg(c, 0.8)));
        const result = await job({ type: 'layout', image }, signal, () => {});
        p.segments = result.segments;
        p.read = p.segments.length > 0;
        why = '飞桨没有识别出内容';
      } catch (error) {
        if (signal.aborted) return;
        console.warn('版面识别失败', error);
        why = scanError(error);
        if (error instanceof core.Fatal) stop = why; // 没配置、限流或额度用完：剩下的不再试
      }
    }
    if (!p.segments.length) {
      p.segments = rough;
      p.rough = p.segments.length > 0;
      p.why = why;
    }
    if (!signal.aborted) say('file-status', `正在识别扫描页版面：${source.file} ${++done} / ${todo.length} 页…`);
  })));
}

const jpeg = (canvas, quality) => {
  const url = canvas.toDataURL('image/jpeg', quality);
  canvas.width = canvas.height = 0;
  return url;
};

/** 文件列表的一行：类型可以改，切出来的片段能预览；PPTX 是重新画的，也能翻看。 */
function listFile(source) {
  const row = el('div', 'file-row'), select = el('select'), preview = el('details'), view = el('div');
  select.setAttribute('aria-label', `${source.file} 的类型`);
  const kinds = source.type === 'pptx' ? ['slides'] : source.rows ? ['notes', 'exam'] : Object.keys(KINDS);
  for (const value of kinds) select.append(new Option(KINDS[value], value));
  select.addEventListener('change', () => {
    source.kind = select.value;
    source.chosen = true;
    prepare().catch(error => say('file-status', '切割失败：' + error.message, true));
  });
  const summary = el('summary', 'meta');
  preview.append(summary, view);
  row.append(el('span', 'file-name', source.file), select, preview);
  $('file-list').append(row);
  let at = 1, drawing = 0;
  async function draw() {
    if (!preview.open || preview.hidden) return;
    const turn = ++drawing;
    const count = source.rows ? source.units.length : source.pages.length;
    at = Math.min(at, count);
    const bar = el('div', 'answer-bar');
    const step = (name, to) => {
      const b = el('button', 'plain', name);
      b.type = 'button';
      b.disabled = to < 1 || to > count;
      b.addEventListener('click', () => { at = to; draw().catch(failed); });
      return b;
    };
    const what = source.rows ? '段' : '页';
    bar.append(step(`上一${what}`, at - 1), el('span', 'meta', `第 ${at} / ${count} ${what}`), step(`下一${what}`, at + 1));
    if (source.rows) {
      const unit = source.units[at - 1], body = await fragment(unit);
      if (turn === drawing) view.replaceChildren(bar, el('div', 'meta', unit.label), body);
      return;
    }
    const canvas = await renderQueue(() => pageCanvas(source.doc, at, 1100));
    if (turn !== drawing) return;
    const ctx = canvas.getContext('2d'), { width, height } = canvas;
    const color = getComputedStyle(row).getPropertyValue('--accent') || '#c33';
    ctx.font = '600 17px sans-serif';
    source.units.forEach((u, i) => (u.pieces || []).filter(p => p.page === at).forEach(p => {
      const x = p.x0 * width + 3, y = p.y0 * height + 2, w = (p.x1 - p.x0) * width - 6, h = (p.y1 - p.y0) * height - 4;
      ctx.strokeStyle = ctx.fillStyle = color;
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, w, h);
      const text = `${i + 1}. ${u.label.replace(/（第 [^（]*页）$/, '')}`, tag = ctx.measureText(text).width + 12;
      ctx.fillRect(x + w - tag, y, tag, 24);
      ctx.fillStyle = '#fff';
      ctx.fillText(text, x + w - tag + 6, y + 18);
    }));
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', source.type === 'pptx' ? `第 ${at} 页` : `第 ${at} 页的切割位置`);
    view.replaceChildren(bar, canvas);
  }
  const failed = error => view.replaceChildren(el('p', 'meta', '预览失败：' + error.message));
  preview.addEventListener('toggle', () => draw().catch(failed));
  source.refresh = () => {
    select.value = source.kind;
    preview.hidden = source.kind === 'slides' && source.type !== 'pptx';
    summary.textContent = source.type === 'pptx' ? '查看页面（和 PowerPoint 里可能略有出入）' : `查看${source.rows ? '切分结果' : '切割位置'}（${source.units.length} 个片段）`;
    draw().catch(failed);
  };
  select.value = source.kind;
  preview.hidden = true;
}

const renderQueue = core.limiter(2);
/** 出题单位的图片。文字资料只有插图，没有插图时是 null。 */
function pageImage(entry) {
  entry.image ||= renderQueue(async () => entry.figures ? (entry.figures.length ? figureSheet(entry.figures, entry.media, config.imageLongSide) : null) : entry.pieces
    ? cropImage(entry.doc, entry.pieces, config.imageLongSide)
    : jpeg(await pageCanvas(entry.doc, entry.page, config.imageLongSide), 0.7))
    .catch(error => { entry.image = null; throw error; }); // 下次再试
  return entry.image;
}

/** 文字片段的样子：原文加插图。 */
async function fragment(entry) {
  const box = rich('fragment', entry.text), src = await pageImage(entry);
  math(box);
  if (src) {
    const image = el('img');
    image.alt = '这段里的插图';
    image.src = src;
    box.append(image);
  }
  return box;
}

// 停止时立刻结束等待
const pause = (ms, signal) => new Promise(resolve => {
  const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
  const timer = setTimeout(done, ms);
  signal.addEventListener('abort', done);
  if (signal.aborted) done();
});

async function api(path, options = {}) {
  const res = await fetch(config.apiBase + path, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data.error || `出题服务出错（HTTP ${res.status}）`);
    error.status = res.status;
    error.retry = data.retry === true;
    throw error;
  }
  return data;
}

// 出题和核验在后端跑，这里提交任务后轮询结果
async function job(body, signal, meter) {
  if (signal.aborted) throw new core.Stopped();
  let id;
  for (let waits = 0; !id;) try {
    ({ id } = await api('/api/jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  } catch (error) {
    if (signal.aborted) throw new core.Stopped();
    if (error.retry && ++waits <= 60) { // 同一网络的并发满了：最多排队等 10 分钟
      await pause(10000, signal);
      if (signal.aborted) throw new core.Stopped();
      continue;
    }
    if (error.status === 429 || error.status === 503) throw new core.Fatal(error.message);
    throw error;
  }
  for (let misses = 0; ;) {
    if (misses) await pause(2000, signal);
    if (signal.aborted) {
      api('/api/jobs/' + id, { method: 'DELETE' }).catch(() => {});
      throw new core.Stopped();
    }
    let state;
    try { state = await api(`/api/jobs/${id}?wait=1`, { signal }); misses = 0; }
    catch (error) {
      if (signal.aborted) continue;
      if (error.status === 404 || ++misses > 10) throw new Error('和出题服务的连接断开了');
      continue;
    }
    if (state.status === 'pending') continue;
    meter(state.tokens || 0);
    if (state.status === 'done') return state.result;
    throw state.fatal ? new core.Fatal(state.error) : new Error(state.error);
  }
}

async function pageData(numbers) {
  return Promise.all(numbers.map(async no => {
    const entry = pages[no - 1], image = await pageImage(entry);
    return { no, text: (entry.text || '').slice(0, core.MAX_TEXT), ...(image ? { image } : {}), ...(entry.figures ? { figures: true } : {}) };
  }));
}

async function generate() {
  if (running) return;
  const want = Math.round(Number($('count').value));
  if (!(want >= 1 && want <= MAX_QUESTIONS)) return say('run-status', `题目数量请填 1–${MAX_QUESTIONS}。`, true);
  const level = document.querySelector('input[name=level]:checked').value;
  const controller = running = new AbortController();
  const signal = controller.signal;
  $('start').disabled = true;

  reset();
  $('file-list').querySelectorAll('select').forEach(s => { s.disabled = true; });
  $('stop').disabled = false;
  $('results').hidden = false;
  const started = Date.now();
  let generated = 0, passed = 0, failures = 0, fatal = null, lastProblem = '', tokens = 0;
  const meter = n => { tokens += n; };
  const spent = () => `用时 ${Math.round((Date.now() - started) / 1000)} 秒`;
  let outlining = false, exhausted = false;
  const status = () => say('run-status', outlining ? `正在梳理考点… · ${spent()}` : `已通过 ${passed} / ${want} 题 · 候选 ${generated} 道 · ${spent()}`);
  const ticker = setInterval(status, 1000);
  status();

  const fail = error => {
    if (error instanceof core.Stopped) return;
    if (error instanceof core.Fatal) { fatal ||= error; controller.abort(); return; }
    failures++;
    lastProblem = error.message;
    console.warn(error);
  };

  const ids = [];
  try {
    // 先从文字里列考点，再按考点平均分配；列不出来（扫描件、调用失败）就按页出
    outlining = true;
    status();
    const listed = await Promise.all(core.outlineChunks(pages).map(chunk => job({
      type: 'outline', kind: pages[chunk[0] - 1].kind, pages: chunk.map(no => ({ no, text: pages[no - 1].text.slice(0, core.MAX_TEXT) })),
    }, signal, meter).then(r => r.points, error => { if (error instanceof core.Fatal) fail(error); else console.warn('列考点失败', error); return []; })));
    outlining = false;
    urgent = true;
    ({ exhausted } = await core.produce({
      targets: core.targetsOf(pages, listed.flat(), level), want, level, signal,
      async gen({ focus, pages: numbers, point, aspect, angle }) {
        const { questions } = await job({ type: 'gen', level, kind: pages[focus - 1].kind, n: 1, focus, point, aspect, angle, avoid: ids.slice(-30), pages: await pageData(numbers) }, signal, meter);
        generated += questions.length;
        ids.push(...questions.map(q => q.id));
        return questions;
      },
      async verify(q) {
        const { bad, question } = await job({ type: 'verify', id: q.id, pages: await pageData(q.pages) }, signal, meter);
        if (bad.length) console.info('丢弃：', q.id, bad);
        return bad.length ? null : { ...question, id: q.id };
      },
      async accept(question) {
        if (items.some(x => core.similar(x, question))) return false;
        if (items.length) {
          const { same } = await job({ type: 'same', id: question.id, shown: items.map(x => x.id) }, signal, meter)
            .catch(error => { if (error instanceof core.Stopped || error instanceof core.Fatal) throw error; return {}; }); // 查重失败不耽误出题
          if (same) { console.info('重复：', question.id); return false; }
        }
        passed++;
        const stem = question.stem.replace(core.SUFFIX, '').trim();
        const gap = blocks(stem).at(-1)?.type === 'table' ? '\n\n' : ''; // 提示语不能接在表格最后一行上
        const item = {
          id: question.id, topic: question.topic, summary: question.summary,
          stem: stem + gap + core.SUFFIX,
          options: question.options, refs: question.pages.map(n => ({ file: pages[n - 1].file, label: pages[n - 1].label, entry: pages[n - 1] })),
        };
        items.push(item);
        show(item);
        status();
        if (passed >= want) controller.abort(); // 够数了：停掉还在跑的出题和核验任务
        return true;
      },
      onError: fail,
    }));
    if (exhausted) controller.abort(); // 停掉在途的，省额度
  } finally {
    clearInterval(ticker);
    running = null;
    urgent = false;
    $('stop').disabled = true;
    $('start').disabled = !pages.length;
    $('file-list').querySelectorAll('select').forEach(s => { s.disabled = false; });
    console.info('本次消耗 token', tokens);
  }
  if (passed >= want) say('run-status', `出题完成：${passed} 题，${spent()}。`);
  else if (fatal) say('run-status', `${fatal.message.replace(/。$/, '')}。已通过 ${passed} 题（${spent()}）。`, true);
  else if (exhausted) say('run-status', `这份资料里能出的${level === '混合' ? '' : level}题基本出完了：共 ${passed} 题（要 ${want} 题），再出就会重复，${spent()}。想要更多，可以多传些资料${level === '混合' ? '' : '或换个层级'}。`);
  else if (signal.aborted) say('run-status', `已停止。保留 ${passed} 题（${spent()}）。`);
  else if (!passed) say('run-status', `没有题目通过核验（${spent()}）。${lastProblem ? '最后一个错误：' + lastProblem : '换一份课件或换个层级再试。'}`, true);
  else say('run-status', `只有 ${passed} 题通过核验（要 ${want} 题），${spent()}。`);
}

function reset() {
  items = [];
  release();
  answered.clear();
  $('questions').replaceChildren();
  $('download').disabled = true;
  score();
}

function score() {
  const right = [...answered.values()].filter(Boolean).length;
  $('score').textContent = `已答 ${answered.size} / ${items.length} 题 · 全对 ${right} 题`;
}

// Markdown：题目在前、答案解析在后，可以打印了先做。公式改成 $ 写法，Obsidian / Typora 能直接渲染
function markdown() {
  const md = t => String(t).replaceAll('$', '\\$').replace(/\\[()]/g, '$').replace(/\\[[\]]/g, '$$$$');
  const questions = items.map((q, i) => `### ${i + 1}. ${md(q.topic)}\n\n${md(q.stem)}\n\n${q.options.map(o => `- ${o.id}. ${md(o.content)}`).join('\n')}`);
  const answers = items.map((q, i) => [
    `### ${i + 1}. 答案：${q.options.filter(o => o.isCorrect).map(o => o.id).join('')}`,
    q.options.map(o => `- ${o.id}. ${o.isCorrect ? '✔' : '✘'} ${md(o.explanation)}`).join('\n'),
    `考查要点：${md(q.summary)}`,
    `依据：${q.refs.map(r => `${r.file} ${r.label}`).join('；')}`,
  ].join('\n\n'));
  return `# AI出题练习（${items.length} 题）\n\n${questions.join('\n\n')}\n\n---\n\n## 答案与解析\n\n${answers.join('\n\n')}\n`;
}

function download() {
  if (!items.length) return;
  const link = el('a');
  link.href = URL.createObjectURL(new Blob([markdown()], { type: 'text/markdown;charset=utf-8' }));
  link.download = `AI出题练习-${items.length}题.md`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function show(item) {
  const number = items.indexOf(item) + 1;
  const box = el('article', 'question');
  box.append(el('div', 'meta', `${number}. ${item.topic}`), rich('stem', item.stem));
  const rows = item.options.map(o => {
    const label = el('label', 'option'), input = el('input');
    input.type = 'checkbox';
    const text = rich('option-text', o.content, `${o.id}. `);
    label.append(input, text);
    const why = rich('explanation', o.explanation, o.isCorrect ? '✔ 正确。' : '✘ 错误。');
    why.hidden = true;
    box.append(label, why);
    return { o, input, label, why };
  });
  const bar = el('div', 'answer-bar'), submit = el('button', 'button small', '提交'), verdict = el('span', 'meta');
  submit.type = 'button';
  const after = el('div', 'after');
  after.hidden = true;
  after.append(rich('summary', item.summary, '考查要点：'));
  for (const ref of item.refs) {
    const title = `${ref.entry.kind === 'slides' ? '课件' : '资料'}依据：${ref.file} ${ref.label}`;
    const { entry } = ref;
    if (!pages.includes(entry)) { after.append(el('div', 'meta', title)); continue; }
    const details = el('details');
    details.append(el('summary', '', title));
    details.addEventListener('toggle', async () => {
      if (!details.open || details.children.length > 1) return;
      if (entry.figures) { details.append(await fragment(entry)); return; }
      const image = el('img');
      image.alt = title;
      image.src = await pageImage(entry);
      details.append(image);
    });
    after.append(details);
  }
  const grade = () => {
    if (answered.has(item)) return;
    let ok = true;
    for (const { o, input, label, why } of rows) {
      why.hidden = false;
      input.disabled = true;
      if (o.isCorrect) label.classList.add('right');
      else if (input.checked) label.classList.add('wrong');
      if (input.checked !== o.isCorrect) ok = false;
    }
    answered.set(item, ok);
    after.hidden = false;
    submit.hidden = true;
    verdict.textContent = ok ? '全对' : '有错选或漏选，看下面解析';
    score();
  };
  submit.addEventListener('click', () => {
    if (!rows.some(r => r.input.checked)) return void (verdict.textContent = '请至少选一项。');
    grade();
  });
  box.grade = () => { if (rows.some(r => r.input.checked)) grade(); };
  bar.append(submit, verdict);
  box.append(bar, after);
  $('questions').append(box);
  $('download').disabled = false;
  math(box);
  score();
}

async function init() {
  config = await (await fetch('/assets/practice/config.json', { cache: 'no-store' })).json();
  if (config.apiBase === 'same-origin') config.apiBase = location.origin; // 开发环境
  $('files').addEventListener('change', e => addFiles(e.target.files));
  const drop = $('drop');
  for (const type of ['dragenter', 'dragover']) drop.addEventListener(type, e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer.files); });
  // 题目数量硬约束：只收数字，超过 30 立刻改成 30，空着或小于 1 离开时改成 1
  const count = $('count');
  count.addEventListener('input', () => {
    const digits = count.value.replace(/\D/g, '');
    const value = digits && String(Math.min(MAX_QUESTIONS, Number(digits)));
    if (value !== count.value) count.value = value;
  });
  count.addEventListener('change', () => { if (!(Number(count.value) >= 1)) count.value = '1'; });
  $('start').addEventListener('click', () => generate().catch(error => say('run-status', error.message, true)));
  $('stop').addEventListener('click', () => { running?.abort(); $('stop').disabled = true; });
  $('submit-all').addEventListener('click', () => [...$('questions').children].forEach(box => box.grade()));
  $('download').addEventListener('click', download);
  try { localStorage.removeItem('practice-last-set'); } catch { /* 清掉旧版存的题 */ }
  if (!config.apiBase || !(await fetch(config.apiBase + '/health').then(r => r.ok, () => false))) say('run-status', '出题服务现在连不上，请稍后再试或联系页面作者。', true);
}

init().catch(error => say('run-status', '页面加载失败：' + error.message, true));
