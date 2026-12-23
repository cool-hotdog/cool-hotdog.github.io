// 课件练习页面：读 PDF、调度出题、作答批改。课件只在浏览器里读取，出题用到的页面图片发给模型网关。
import * as core from './core.js';

const PDFJS = '/assets/vendor/pdfjs/';
const MAX_FILE = 200 * 1024 * 1024;
const MAX_TOTAL = 300 * 1024 * 1024;
const WAVES = 3;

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

let config;
let pages = []; // [{ doc, file, page, image }]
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
  $('start').disabled = true;
  const wrong = files.find(f => !/\.pdf$/i.test(f.name));
  if (wrong) return say('file-status', `只支持 PDF：${wrong.name}（PPT/Word 请先另存为 PDF）`, true);
  const big = files.find(f => f.size > MAX_FILE);
  if (big) return say('file-status', `${big.name} 超过单个文件 200 MB 上限。`, true);
  if (files.reduce((s, f) => s + f.size, 0) > MAX_TOTAL) return say('file-status', '这批课件合计超过 300 MB 上限。', true);
  say('file-status', '正在读取课件…');
  try {
    const lib = await loadPdfjs();
    const next = [];
    for (const file of files.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))) {
      const doc = await lib.getDocument({
        data: new Uint8Array(await file.arrayBuffer()),
        cMapUrl: PDFJS + 'cmaps/', cMapPacked: true,
        standardFontDataUrl: PDFJS + 'standard_fonts/',
        isEvalSupported: false,
      }).promise;
      if (token !== loading) return;
      for (let i = 1; i <= doc.numPages; i++) next.push({ doc, file: file.name, page: i, image: null });
    }
    pages = next;
    const size = files.reduce((s, f) => s + f.size, 0) / 1048576;
    say('file-status', `已读取 ${files.length} 个文件、${pages.length} 页（${size.toFixed(1)} MB）。`);
    $('start').disabled = false;
  } catch (error) {
    if (token === loading) say('file-status', '读取失败：' + (error.name === 'PasswordException' ? 'PDF 有密码，请先去掉密码。' : error.message), true);
  }
}

const renderQueue = core.limiter(2);
function pageImage(entry) {
  entry.image ||= renderQueue(async () => {
    const page = await entry.doc.getPage(entry.page);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: config.imageLongSide / Math.max(base.width, base.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: '#fff' }).promise;
    const url = canvas.toDataURL('image/jpeg', 0.7);
    canvas.width = canvas.height = 0;
    return url;
  });
  return entry.image;
}

async function pageParts(numbers) {
  const images = await Promise.all(numbers.map(n => pageImage(pages[n - 1])));
  return numbers.flatMap((n, i) => [
    { type: 'text', text: `【第 ${n} 页】` },
    { type: 'image_url', image_url: { url: images[i] } },
  ]);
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
    throw error;
  }
  return data;
}

// 出题和核验在后端跑，这里提交任务后轮询结果
async function job(body, signal, meter) {
  if (signal.aborted) throw new core.Stopped();
  let id;
  try {
    ({ id } = await api('/api/jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  } catch (error) {
    if (signal.aborted) throw new core.Stopped();
    if (error.status === 429 || error.status === 503) throw new core.Fatal(error.message);
    throw error;
  }
  for (let misses = 0; ;) {
    await pause(2000, signal);
    if (signal.aborted) {
      api('/api/jobs/' + id, { method: 'DELETE' }).catch(() => {});
      throw new core.Stopped();
    }
    let state;
    try { state = await api('/api/jobs/' + id); misses = 0; }
    catch (error) {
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
  return Promise.all(numbers.map(async no => ({ no, image: await pageImage(pages[no - 1]) })));
}

async function generate() {
  if (running) return;
  const want = Math.round(Number($('count').value));
  if (!(want >= 1 && want <= 50)) return say('run-status', '题目数量请填 1–50。', true);
  const level = document.querySelector('input[name=level]:checked').value;
  const controller = running = new AbortController();
  const signal = controller.signal;
  $('start').disabled = true;

  reset();
  $('stop').disabled = false;
  $('results').hidden = false;
  const started = Date.now();
  let generated = 0, passed = 0, failures = 0, fatal = null, lastProblem = '', tokens = 0;
  const meter = n => { tokens += n; };
  const spent = () => `用时 ${Math.round((Date.now() - started) / 1000)} 秒`;
  const status = () => say('run-status', `已通过 ${passed} / ${want} 题 · 候选 ${generated} 道 · ${spent()}`);
  const ticker = setInterval(status, 1000);
  status();

  const fail = error => {
    if (error instanceof core.Stopped) return;
    if (error instanceof core.Fatal) { fatal ||= error; controller.abort(); return; }
    failures++;
    lastProblem = error.message;
    console.warn(error);
  };

  const checking = core.limiter(6); // 凑够题数后，排队中的候选不再核验，省额度
  async function verify(q) {
    if (passed >= want || signal.aborted) return;
    const numbers = [...new Set(q.pages)].sort((a, b) => a - b).slice(0, 6);
    const { bad } = await job({ type: 'verify', level, question: q, pages: await pageData(numbers) }, signal, meter);
    if (bad.length) return console.info('丢弃：', q.topic, bad);
    if (passed >= want) return;
    passed++;
    const item = {
      topic: q.topic, summary: q.summary,
      stem: q.stem.replace(core.SUFFIX, '').trim() + core.SUFFIX,
      options: q.options, refs: numbers.map(n => ({ file: pages[n - 1].file, page: pages[n - 1].page, no: n })),
    };
    items.push(item);
    show(item);
    status();
    if (passed >= want) controller.abort(); // 够数了：停掉还在跑的出题和核验任务
  }

  const used = new Set();
  const topics = [];
  const generating = core.limiter(3);
  try {
    for (let wave = 0; wave < WAVES && passed < want && !signal.aborted; wave++) {
      const chunks = core.plan(pages.length, Math.ceil((want - passed) * (level === '高阶' ? 2.2 : 1.8)), used);
      chunks.forEach(c => used.add(c.index));
      const avoid = topics.slice(-30);
      const checks = [];
      await Promise.all(chunks.map(chunk => generating(async () => {
        try {
          if (passed >= want || signal.aborted) return;
          const { questions } = await job({ type: 'gen', level, n: chunk.n, avoid, pages: await pageData(chunk.pages) }, signal, meter);
          for (const q of questions) {
            generated++;
            if (q.topic) topics.push(q.topic);
            checks.push(checking(() => verify(q)).catch(fail));
          }
          status();
        } catch (error) { fail(error); }
      })));
      await Promise.all(checks);
      if (!generated && failures) break; // 一轮全部失败，不再重复花额度
    }
  } finally {
    clearInterval(ticker);
    running = null;
    $('stop').disabled = true;
    $('start').disabled = !pages.length;
    console.info('本次消耗 token', tokens);
  }
  if (passed >= want) say('run-status', `出题完成：${passed} 题，${spent()}。`);
  else if (fatal) say('run-status', `${fatal.message.replace(/。$/, '')}。已通过 ${passed} 题（${spent()}）。`, true);
  else if (signal.aborted) say('run-status', `已停止。保留 ${passed} 题（${spent()}）。`);
  else if (!passed) say('run-status', `没有题目通过核验（${spent()}）。${lastProblem ? '最后一个错误：' + lastProblem : '换一份课件或换个层级再试。'}`, true);
  else say('run-status', `只有 ${passed} 题通过核验（要 ${want} 题），${spent()}。`);
}

function reset() {
  items = [];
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
    `依据：${q.refs.map(r => `${r.file} 第 ${r.page} 页`).join('；')}`,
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
  box.append(el('div', 'meta', `${number}. ${item.topic}`), el('p', 'stem', item.stem));
  const rows = item.options.map(o => {
    const label = el('label', 'option'), input = el('input');
    input.type = 'checkbox';
    const text = el('span');
    text.append(`${o.id}. `, o.content);
    label.append(input, text);
    const why = el('div', 'explanation', (o.isCorrect ? '✔ 正确。' : '✘ 错误。') + o.explanation);
    why.hidden = true;
    box.append(label, why);
    return { o, input, label, why };
  });
  const bar = el('div', 'answer-bar'), submit = el('button', 'button small', '提交'), verdict = el('span', 'meta');
  submit.type = 'button';
  const after = el('div', 'after');
  after.hidden = true;
  after.append(el('p', '', '考查要点：' + item.summary));
  for (const ref of item.refs) {
    const title = `课件依据：${ref.file} 第 ${ref.page} 页`;
    const entry = pages[ref.no - 1];
    if (!entry || entry.file !== ref.file || entry.page !== ref.page) { after.append(el('div', 'meta', title)); continue; }
    const details = el('details');
    details.append(el('summary', '', title));
    details.addEventListener('toggle', async () => {
      if (!details.open || details.querySelector('img')) return;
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
  $('files').addEventListener('change', e => addFiles(e.target.files));
  const drop = $('drop');
  for (const type of ['dragenter', 'dragover']) drop.addEventListener(type, e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer.files); });
  $('start').addEventListener('click', () => generate().catch(error => say('run-status', error.message, true)));
  $('stop').addEventListener('click', () => { running?.abort(); $('stop').disabled = true; });
  $('submit-all').addEventListener('click', () => [...$('questions').children].forEach(box => box.grade()));
  $('download').addEventListener('click', download);
  try { localStorage.removeItem('practice-last-set'); } catch { /* 清掉旧版存的题 */ }
  if (!config.apiBase || !(await fetch(config.apiBase + '/health').then(r => r.ok, () => false))) say('run-status', '出题服务现在连不上，请稍后再试或联系页面作者。', true);
}

init().catch(error => say('run-status', '页面加载失败：' + error.message, true));
