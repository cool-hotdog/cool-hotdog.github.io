import test from 'node:test';
import assert from 'node:assert/strict';
import { cut, guessKind, inkSegments, textSegments } from '../site/assets/practice/cut.js';
import { createLayout, readLayout } from '../server/layout.mjs';
import { Fatal } from '../site/assets/practice/core.js';
import { SCAN_HOURLY, SCAN_PAGES, pageRanges, scanError, scanReport } from '../site/assets/practice/scan.js';
import { renderPractice } from '../site/practice.mjs';
import { createServer } from '../server/practice-server.mjs';

const line = (y, text, x0 = 0.1, x1 = 0.45, h = 0.015) => ({ x0, x1, y0: y, y1: y + h, text });
const page = (n, segments, width = 595, height = 842) => ({ page: n, width, height, segments });
const labels = units => units.map(u => u.label);

test('exam: two columns, sections restart numbering, question crosses columns and pages', () => {
  const right = (y, text) => line(y, text, 0.55, 0.9);
  const units = cut('exam', [
    page(1, [
      line(0.05, '期末考试试卷', 0.3, 0.45), line(0.1, '一、选择题（每题 3 分）'),
      line(0.15, '1. 甲'), line(0.18, 'A. 一'), line(0.21, 'B. 二'), line(0.3, '2. 乙'), line(0.33, 'A. 三'), line(0.36, 'B. 四'),
      line(0.8, '二、计算题'), right(0.1, '1.（10 分）丙'), right(0.2, '（1）求 3.5% 时的价格'), right(0.4, '3.5 这一行不是题号'), right(0.8, '2.（10 分）丁'),
    ], 1191, 842),
    page(2, [line(0.1, '（1）跨页的小问'), line(0.2, '（2）还有一问')], 1191, 842),
  ]);
  assert.deepEqual(labels(units), ['卷首（第 1 页）', '一、选择题 第 1 题（第 1 页）', '一、选择题 第 2 题（第 1 页）', '二、计算题 第 1 题（第 1 页）', '二、计算题 第 2 题（第 1–2 页）']);
  assert.equal(units[3].pieces.length, 2); // 标题在左栏底，题在右栏
  assert.ok(units[3].pieces[0].x1 <= 0.55 && units[3].pieces[1].x0 >= 0.45);
  assert.deepEqual(units[4].pieces.map(p => p.page), [1, 2]);
});

test('exam: English "Question N" wins over numbered lists; short items are merged', () => {
  const units = cut('exam', [page(1, [line(0.1, 'Question 1 (10 points):'), line(0.13, '1. first'), line(0.16, '2. second'), line(0.5, 'Question 2 (10 points):'), line(0.53, 'text')])]);
  assert.deepEqual(labels(units), ['第 1 题（第 1 页）', '第 2 题（第 1 页）']);
  const short = cut('exam', [page(1, [1, 2, 3, 4].map(n => line(0.1 + 0.03 * n, `${n}. 判断`)))]);
  assert.deepEqual(labels(short), ['第 1–4 题（第 1 页）']);
  const spaced = cut('exam', [page(1, [1, 2, 3, 4].map(n => line(0.2 * n, `${n}. 简答`)))]);
  assert.equal(spaced.length, 4);
});

test('exam without question numbers falls back to paragraphs', () => {
  assert.deepEqual(labels(cut('exam', [page(1, [line(0.1, '没有题号'), line(0.2, '的文字')])])), ['第 1 页']);
});

test('notes: cuts only between paragraphs, starts at headings, covers the page without overlap', () => {
  const body = [];
  for (let s = 0; s < 3; s++) {
    body.push(line(0.05 + s * 0.3, `3.${s + 1} 标题`, 0.1, 0.4));
    for (let i = 0; i < 9; i++) body.push(line(0.08 + s * 0.3 + i * 0.02, '正文', 0.1, 0.9));
  }
  const units = cut('notes', [page(1, body)]);
  assert.deepEqual(labels(units), ['第 1 页 第 1 段', '第 1 页 第 2 段', '第 1 页 第 3 段']);
  const pieces = units.flatMap(u => u.pieces);
  assert.equal(pieces[0].y0, 0);
  assert.equal(pieces.at(-1).y1, 1);
  for (let i = 1; i < pieces.length; i++) assert.equal(pieces[i].y0, pieces[i - 1].y1);
  for (const s of body) assert.ok(pieces.some(p => p.y0 <= s.y0 && p.y1 >= s.y1), '有一行被切断');
});

test('running headers and page numbers are dropped', () => {
  const pages = [1, 2, 3, 4].map(n => page(n, [line(0.03, 'Name:'), line(0.2, `Question ${n}`), line(0.3, '内容'), line(0.95, `Page ${n} of 4`)]));
  const units = cut('exam', pages);
  assert.equal(units.length, 4);
  assert.ok(units.every(u => u.pieces[0].y0 > 0.04 && u.pieces[0].y1 <= 0.95));
});

test('text layer: radicals are normalised and one line stays one segment', () => {
  const viewport = { width: 600, height: 800, convertToViewportPoint: (x, y) => [x, 800 - y] };
  const item = (str, x, y, width) => ({ str, width, transform: [10, 0, 0, 10, x, y] });
  const out = textSegments([item('⼀、选择', 60, 700, 50), item('题', 111, 700, 10), item('右栏', 400, 700, 20)], viewport);
  assert.deepEqual(out.map(s => s.text), ['一、选择题', '右栏']);
});

test('blank-row fallback finds columns and lines', () => {
  const w = 400, h = 300, gray = new Uint8Array(w * h).fill(240);
  for (const [x0, x1] of [[30, 180], [220, 370]]) for (const y0 of [40, 80, 200]) for (let y = y0; y < y0 + 10; y++) for (let x = x0; x < x1; x++) gray[y * w + x] = 20;
  const out = inkSegments(gray, w, h);
  assert.equal(out.length, 6);
  assert.ok(out.slice(0, 3).every(s => s.x1 <= 0.5) && out.slice(3).every(s => s.x0 >= 0.5));
  assert.deepEqual(inkSegments(new Uint8Array(w * h).fill(240), w, h), []);
});

test('kind is guessed from shape and text', () => {
  const p = (w, h, text) => page(1, text ? [line(0.1, text)] : [], w, h);
  assert.equal(guessKind('lec04.pdf', [p(960, 540, '1. 债券')]), 'slides');
  assert.equal(guessKind('a.pdf', [p(595, 842, '第三章 笔记')]), 'notes');
  assert.equal(guessKind('a.pdf', [p(595, 842, '期末考试试卷\n1. 甲\n2. 乙')]), 'exam');
  assert.equal(guessKind('扫描.pdf', [p(1191, 842, '')]), 'notes'); // A3 横版扫描件，识别后再判
});

const result = { width: 1000, height: 2000, parsing_res_list: [
  { block_label: 'header', block_content: 'Name', block_bbox: [0, 0, 100, 20] },
  { block_label: 'text', block_content: '1. 题', block_bbox: [100, 200, 500, 400] },
  { block_label: 'text', block_content: '', block_bbox: [600, 200, 900, 210] },
  { block_label: 'image', block_content: '<img>', block_bbox: [100, 500, 500, 900] },
] };
const reply = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const paddle = seen => async (url, init = {}) => {
  seen.push([String(url), init]);
  if (init.method === 'POST') return seen.length === 1 ? reply(429, { code: 12002 }) : reply(200, { code: 0, data: { jobId: 'j1' } });
  if (String(url).endsWith('/j1')) return reply(200, { data: { state: 'done', resultUrl: { jsonUrl: 'https://store.example/r' } } });
  return reply(200, JSON.stringify({ result: { layoutParsingResults: [{ prunedResult: result }] } }) + '\n');
};

test('layout client retries, polls and normalises coordinates', async () => {
  const seen = [];
  const out = await createLayout({ token: 't', fetch: paddle(seen), poll: 1 })('AAAA');
  assert.deepEqual(out, readLayout(result));
  assert.deepEqual(out.map(s => [s.text, s.skip]), [['Name', true], ['1. 题', false], ['', false]]);
  assert.deepEqual([out[1].x0, out[1].y1], [0.1, 0.2]);
  assert.equal(seen.at(-1)[1].headers, undefined); // 令牌不发给存储地址
});

test('layout jobs: separate limit, no token spend, refused when not configured', async () => {
  const origin = 'https://cool-hotdog.github.io';
  const run = async (options, check) => {
    const server = createServer({ apiKey: 'k', wait: 1, ...options });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      await check(body => fetch(base + '/api/jobs', { method: 'POST', headers: { origin }, body: JSON.stringify(body) }), path => fetch(base + path, { headers: { origin } }).then(r => r.json()));
    } finally { server.close(); }
  };
  const body = { type: 'layout', image: 'data:image/jpeg;base64,AAAA' };
  await run({}, async post => assert.equal((await post(body)).status, 503));
  await run({ layoutToken: 'secret-token', fetch: paddle([]), layoutPoll: 1, hourlyLayouts: 1 }, async (post, get) => {
    assert.equal((await post({ ...body, image: 'https://evil.example' })).status, 400);
    const { id } = await (await post(body)).json();
    let state;
    for (let i = 0; i < 100 && state?.status !== 'done'; i++) { await new Promise(r => setTimeout(r, 5)); state = await get('/api/jobs/' + id); }
    assert.equal(state.result.segments.length, 3);
    assert.equal(state.tokens, 0);
    assert.doesNotMatch(JSON.stringify(state), /secret-token/);
    const refused = await post(body);
    assert.equal(refused.status, 429);
    assert.match((await refused.json()).error, /每小时最多识别 1 个扫描页/);
  });
  const denied = async () => reply(401, { code: 401, msg: 'Unauthorized' });
  await run({ layoutToken: 'secret-token', fetch: denied, layoutPoll: 1 }, async (post, get) => {
    const { id } = await (await post(body)).json();
    let state;
    for (let i = 0; i < 100 && state?.status !== 'error'; i++) { await new Promise(r => setTimeout(r, 5)); state = await get('/api/jobs/' + id); }
    assert.match(state.error, /HTTP 401/); // 原因说清楚，但不带令牌
    assert.doesNotMatch(JSON.stringify(state), /secret-token/);
  });
});

test('layout client stops when the daily PaddleOCR quota is used up', async () => {
  let calls = 0;
  const used = async () => { calls++; return reply(403, { code: 12001, msg: 'limit' }); };
  await assert.rejects(createLayout({ token: 't', fetch: used, poll: 1 })('AAAA'), e => e instanceof Fatal && /今天的识别额度已用完/.test(e.message));
  assert.equal(calls, 1);
});

test('scan report says which pages were not recognised and why', () => {
  assert.equal(pageRanges([3, 1, 2, 7]), '第 1–3、7 页');
  assert.equal(pageRanges([1, 3, 5, 7, 9, 11]), '共 6 页');
  assert.equal(scanError(new TypeError('Failed to fetch')), '网络连接失败');
  assert.equal(scanError(new Error('请一小时后再上传。')), '请一小时后再上传');
  const pages = [{ page: 1, read: true }, { page: 2, rough: true, why: '版面识别超时' }, { page: 3, rough: true, why: '超限' }, { page: 4, rough: true, why: '超限' }];
  assert.equal(scanReport([{ file: 'a.pdf', pages: [{ page: 1, read: true }] }]), '');
  assert.equal(scanReport([{ file: 'b.pdf', pages }]), 'b.pdf 识别了 1 个扫描页，另有 3 页没能识别，改按空白行切割，请看一下预览（第 2 页：版面识别超时；第 3–4 页：超限）。');
  assert.match(renderPractice(), new RegExp(`每份最多识别 ${SCAN_PAGES} 页，同一网络每小时最多 ${SCAN_HOURLY} 页`));
});
