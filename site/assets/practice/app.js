// 课件练习页面：读 PDF、调度出题、作答批改。课件只在浏览器里读取，出题用到的页面图片发给模型网关。
import * as core from './core.js';

const PDFJS = '/assets/vendor/pdfjs/';
const MAX_FILE = 200 * 1024 * 1024;
const MAX_TOTAL = 300 * 1024 * 1024;
const SAVED = 'practice-last-set';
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

async function apiKey() {
  const own = $('own-key')?.value.trim();
  if (own) return own;
  const code = $('code').value.trim();
  if (config.vault) {
    if (!code) throw new Error('请输入访问码。');
    try {
      const key = await core.openVault(config.vault, code);
      sessionStorage.setItem('practice-code', code);
      return key;
    } catch { throw new Error('访问码不对。'); }
  }
  throw new Error('本站还没有配置访问码，请在“使用自己的 API Key”里填入算力市场 Key。');
}

async function generate() {
  if (running) return;
  const want = Math.round(Number($('count').value));
  if (!(want >= 1 && want <= 50)) return say('run-status', '题目数量请填 1–50。', true);
  const level = document.querySelector('input[name=level]:checked').value;
  const controller = running = new AbortController();
  $('start').disabled = true;
  let key;
  try { key = await apiKey(); }
  catch (error) {
    running = null;
    $('start').disabled = false;
    return say('run-status', error.message, true);
  }
  const roles = structuredClone(config.roles);
  if (level === '高阶') roles.gen.max_tokens = config.highLevelGenMaxTokens;
  const client = core.createClient({ baseUrl: config.baseUrl, apiKey: key, roles, signal: controller.signal });

  reset();
  $('stop').hidden = false;
  $('results').hidden = false;
  const started = Date.now();
  let generated = 0, passed = 0, failures = 0, fatal = null, lastProblem = '';
  const status = () => say('run-status',
    `已通过 ${passed} / ${want} 题 · 候选 ${generated} 道 · 用时 ${Math.round((Date.now() - started) / 1000)} 秒 · ${(client.usage.tokens / 10000).toFixed(1)} 万 token`);
  const ticker = setInterval(status, 1000);
  status();

  const fail = error => {
    if (error instanceof core.Stopped) return;
    if (error instanceof core.Fatal) { fatal ||= error; controller.abort(); return; }
    failures++;
    lastProblem = error.message;
    console.warn(error);
  };

  async function verify(q, options) {
    if (passed >= want || controller.signal.aborted) return;
    const numbers = [...new Set(q.pages)].sort((a, b) => a - b).slice(0, 6);
    const [blind, review] = await Promise.all([
      client.call('blind', core.blindPrompt(core.publicText(q, options, false))),
      client.call('review', [...await pageParts(numbers), { type: 'text', text: core.reviewPrompt(core.publicText(q, options, true), level) }]),
    ]);
    const bad = core.judge(options, blind, review, level, config.levelTolerance);
    if (bad.length) return console.info('丢弃：', q.topic, bad);
    if (passed >= want) return;
    passed++;
    const item = {
      topic: String(q.topic || ''), summary: String(q.summary || ''),
      stem: String(q.stem).replace(core.SUFFIX, '').trim() + core.SUFFIX,
      options, refs: numbers.map(n => ({ file: pages[n - 1].file, page: pages[n - 1].page, no: n })),
    };
    items.push(item);
    show(item);
    save(level);
    status();
  }

  const used = new Set();
  const topics = [];
  try {
    for (let wave = 0; wave < WAVES && passed < want && !controller.signal.aborted; wave++) {
      const chunks = core.plan(pages.length, Math.ceil((want - passed) * (level === '高阶' ? 2.2 : 1.8)), used);
      chunks.forEach(c => used.add(c.index));
      const avoid = topics.slice(-30);
      const checks = [];
      await Promise.all(chunks.map(async chunk => {
        try {
          if (passed >= want) return;
          const content = [...await pageParts(chunk.pages), { type: 'text', text: core.genPrompt(chunk.n, level, avoid) }];
          const reply = await client.call('gen', content);
          for (const q of Array.isArray(reply.questions) ? reply.questions : []) {
            if (core.checkShape(q, new Set(chunk.pages))) continue;
            generated++;
            if (q.topic) topics.push(q.topic);
            checks.push(verify(q, core.shuffled(q.options)).catch(fail));
          }
          status();
        } catch (error) { fail(error); }
      }));
      await Promise.all(checks);
      if (!generated && failures) break; // 一轮全部失败，不再重复花钱
    }
  } finally {
    clearInterval(ticker);
    running = null;
    $('stop').hidden = true;
    $('start').disabled = !pages.length;
  }
  const spent = `用时 ${Math.round((Date.now() - started) / 1000)} 秒，${(client.usage.tokens / 10000).toFixed(1)} 万 token`;
  if (fatal) say('run-status', `${fatal.message}。已通过 ${passed} 题（${spent}）。`, true);
  else if (controller.signal.aborted) say('run-status', `已停止。保留 ${passed} 题（${spent}）。`);
  else if (!passed) say('run-status', `没有题目通过核验（${spent}）。${lastProblem ? '最后一个错误：' + lastProblem : '换一份课件或换个层级再试。'}`, true);
  else say('run-status', passed < want ? `只有 ${passed} 题通过核验（要 ${want} 题），${spent}。` : `出题完成：${passed} 题，${spent}。`);
}

function reset() {
  items = [];
  answered.clear();
  $('questions').replaceChildren();
  score();
}

function score() {
  const right = [...answered.values()].filter(Boolean).length;
  $('score').textContent = `已答 ${answered.size} / ${items.length} 题 · 全对 ${right} 题`;
}

function save(level) {
  try { localStorage.setItem(SAVED, JSON.stringify({ level, items })); } catch { /* 存不下就不存 */ }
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
  math(box);
  score();
}

function restore() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(SAVED)); } catch { return; }
  if (!saved?.items?.length) return;
  $('restore').hidden = false;
  $('restore').textContent = `打开上次的 ${saved.items.length} 道题（${saved.level}）`;
  $('restore').addEventListener('click', () => {
    if (running) return;
    reset();
    items = saved.items;
    $('results').hidden = false;
    items.forEach(show);
    $('results').scrollIntoView();
  });
}

async function init() {
  config = await (await fetch('/assets/practice/config.json', { cache: 'no-store' })).json();
  $('code-row').hidden = !config.vault;
  if (!config.vault) $('own').open = true;
  $('code').value = sessionStorage.getItem('practice-code') || '';
  $('files').addEventListener('change', e => addFiles(e.target.files));
  const drop = $('drop');
  for (const type of ['dragenter', 'dragover']) drop.addEventListener(type, e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer.files); });
  $('start').addEventListener('click', () => generate().catch(error => say('run-status', error.message, true)));
  $('stop').addEventListener('click', () => running?.abort());
  $('submit-all').addEventListener('click', () => [...$('questions').children].forEach(box => box.grade()));
  restore();
}

init().catch(error => say('run-status', '页面加载失败：' + error.message, true));
