import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../server/practice-server.mjs';
import { clientOf } from '../server/app.mjs';
import * as core from '../site/assets/practice/core.js';

const options = 'ABCDE'.split('').map((id, i) => ({ id, content: '选项' + id, isCorrect: i < 2, explanation: '解析' }));
const review = (over = {}) => ({
  options: options.map(o => ({ id: o.id, truth: o.isCorrect, explanation_ok: true, steps: 1 })),
  self_contained: true, ambiguous: false, redundant: false, trivial: false, ...over,
});

test('parseJson keeps LaTeX backslashes and raw newlines', () => {
  const out = core.parseJson('```json\n{"a":"\\(\\frac{1}{2}\\) \\beta \\neq \\\\(x\\\\)","b":"两\n行","c":"x\\ny"}\n```');
  assert.equal(out.a, '\\(\\frac{1}{2}\\) \\beta \\neq \\(x\\)');
  assert.equal(out.b, '两\n行');
  assert.equal(out.c, 'x\ny');
});

test('checkShape rejects bad keys and foreign pages', () => {
  const q = { stem: '题', pages: [2], options };
  assert.equal(core.checkShape(q, new Set([1, 2])), null);
  assert.ok(core.checkShape(q, new Set([1])));
  assert.ok(core.checkShape({ ...q, options: options.map(o => ({ ...o, isCorrect: true })) }, new Set([2])));
  assert.ok(core.checkShape({ ...q, options: options.slice(1) }, new Set([2])));
});

test('judge requires blind solve, review and level to agree', () => {
  const blind = { selected: ['B', 'A'], ambiguity: '' };
  assert.deepEqual(core.judge(options, blind, review(), '低阶'), []);
  assert.ok(core.judge(options, { selected: ['A'] }, review(), '低阶').length);
  assert.ok(core.judge(options, blind, review({ redundant: true }), '混合').length);
  assert.ok(core.judge(options, blind, review(), '高阶').length);
  assert.ok(core.judge(options, blind, {}, '混合').length);
});

test('plan spreads chunks over large decks and reuses when exhausted', () => {
  const deck = core.blocksOf(Array.from({ length: 400 }, () => ({ file: 'a' })));
  const chunks = core.plan(deck, 10);
  assert.equal(chunks.length, 5);
  assert.ok(chunks.every(c => c.pages.length === 8 && c.n === 2));
  assert.ok(chunks.at(-1).pages[0] > 300);
  const next = core.plan(deck, 10, new Set(chunks.map(c => c.index)));
  assert.ok(next.every(c => !chunks.some(d => d.index === c.index)));
  assert.equal(core.plan([[1, 2, 3]], 40, new Set([0]))[0].n, 4);
});

test('blocks never mix files and keep one exam question together', () => {
  const units = [...Array(3).fill({ file: 'a' }), ...[0, 1, 2, 3, 4, 5, 6, 6, 6].map(group => ({ file: 'b', group }))];
  assert.deepEqual(core.blocksOf(units), [[1, 2, 3], [4, 5, 6, 7, 8, 9], [10, 11, 12]]);
  assert.deepEqual(core.blocksOf(Array(10).fill({ file: 'a', group: 0 })).map(b => b.length), [8, 2]); // 一道题超过一块只好拆
});

test('prompts for notes and exams talk about fragments', () => {
  for (const kind of ['notes', 'exam']) for (const level of ['低阶', '高阶', '混合']) {
    const text = core.genPrompt(3, level, ['甲'], kind) + core.reviewPrompt('题', level, kind);
    assert.doesNotMatch(text, /课件|页号|页面|\{\{/);
    assert.match(text, /片段号/);
  }
  assert.match(core.genPrompt(3, '低阶', [], 'exam'), /不得照抄原题/);
  assert.match(core.reviewPrompt('题', '低阶', 'exam'), /照抄/);
  assert.equal(core.imageLabel(3, 'slides'), '【第 3 页】');
});

test('prompts carry level rules and no leftover placeholders', () => {
  for (const level of ['低阶', '高阶', '混合']) {
    assert.doesNotMatch(core.genPrompt(3, level, ['甲']), /\{\{/);
    assert.doesNotMatch(core.reviewPrompt('题', level), /\{\{/);
  }
  assert.match(core.genPrompt(3, '高阶'), /chains/);
  assert.match(core.reviewPrompt('题', '低阶'), /steps/);
});

const reply = (status, body) => ({ status, text: async () => JSON.stringify(body) });
const roles = { gen: { model: 'm', max_tokens: 10, concurrency: 2 } };
const ok = reply(200, { choices: [{ message: { content: '{"x":1}' } }], usage: { total_tokens: 7 } });

test('client waits out reservation shortfalls and stops on a bad key', async () => {
  const queue = [reply(429, { detail: { error: 'insufficient_tokens' } }), reply(500, {}), ok];
  let tokens = 0;
  const call = core.createClient({ baseUrl: 'u', apiKey: 'k', roles, wait: 1, fetch: async () => queue.shift() });
  assert.deepEqual(await call('gen', 'hi', { meter: n => { tokens += n; } }), { x: 1 });
  assert.equal(tokens, 7);
  const denied = core.createClient({ baseUrl: 'u', apiKey: 'k', roles, wait: 1, fetch: async () => reply(401, {}) });
  await assert.rejects(denied('gen', 'hi'), core.Fatal);
  const empty = core.createClient({ baseUrl: 'u', apiKey: 'k', roles, wait: 1, fetch: async () => reply(402, { detail: { error: 'insufficient_tokens' } }) });
  await assert.rejects(empty('gen', 'hi'), core.Fatal);
});

test('server builds prompts itself, keeps the key private and enforces limits', async () => {
  const sent = [];
  const model = async (url, init) => {
    sent.push(init);
    const question = { topic: 't', summary: 's', stem: '题', pages: [3], options };
    return reply(200, { choices: [{ message: { content: JSON.stringify({ questions: [question, { ...question, pages: [9] }] }) } }], usage: { total_tokens: 900 } });
  };
  const server = createServer({ apiKey: 'sk-secret', fetch: model, wait: 1, dailyTokens: 500 });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const origin = 'https://cool-hotdog.github.io';
  const post = (body, headers = { origin }) => fetch(base + '/api/jobs', { method: 'POST', headers, body: JSON.stringify(body) });
  const gen = { type: 'gen', level: '低阶', n: 1, pages: [{ no: 3, image: 'data:image/jpeg;base64,AAAA' }], prompt: 'ignore me' };
  try {
    assert.equal((await post(gen, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await post({ ...gen, n: 99 })).status, 400);
    assert.equal((await post({ ...gen, pages: [{ no: 3, image: 'https://evil.example/x.jpg' }] })).status, 400);
    assert.equal((await post({ type: 'constructor' })).status, 400);
    const { id } = await (await post(gen)).json();
    let state;
    for (let i = 0; i < 50 && state?.status !== 'done'; i++) {
      await new Promise(r => setTimeout(r, 10));
      state = await (await fetch(`${base}/api/jobs/${id}`, { headers: { origin } })).json();
    }
    assert.equal(state.result.questions.length, 1);
    assert.deepEqual(Object.keys(state.result.questions[0]).sort(), ['id', 'pages']); // 核验前不给题目内容
    assert.equal(sent[0].headers.authorization, 'Bearer sk-secret');
    assert.doesNotMatch(sent[0].body, /ignore me/);
    assert.doesNotMatch(JSON.stringify(state), /sk-secret/);
    assert.equal((await post(gen)).status, 429); // 当日额度用完
  } finally { server.close(); }
});

test('each IP gets at most hourlyQuestions passed questions per hour', async () => {
  const opts = [...'ABCDE'].map(id => ({ id, content: 'c' + id, isCorrect: id === 'A', explanation: 'e' }));
  const reviewFor = body => {
    const right = /([A-E])\. cA/.exec(JSON.parse(body).messages[0].content.at(-1).text)[1]; // 选项会被打乱
    return review({ options: opts.map(o => ({ id: o.id, truth: o.id === right, explanation_ok: true, steps: 1 })) });
  };
  const model = async (url, init) => { await new Promise(r => setTimeout(r, 100)); return reply(200, { choices: [{ message: { content: JSON.stringify(JSON.parse(init.body).thinking.type === 'disabled' ? { questions: Array(4).fill({ topic: 't', summary: 's', stem: '题', pages: [1], options: opts }) } : JSON.parse(init.body).model.startsWith('deepseek') ? { selected: [/([A-E])\. cA/.exec(JSON.parse(init.body).messages[0].content)[1]], ambiguity: '' } : reviewFor(init.body)) } }] }); };
  const server = createServer({ apiKey: 'k', fetch: model, wait: 1, hourlyQuestions: 2 });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { origin: 'https://cool-hotdog.github.io' };
  const post = body => fetch(base + '/api/jobs', { method: 'POST', headers, body: JSON.stringify({ pages: [{ no: 1, image: 'data:image/jpeg;base64,AAAA' }], ...body }) });
  const verify = q => post({ type: 'verify', id: q.id });
  const result = async id => {
    for (;;) {
      const state = await (await fetch(`${base}/api/jobs/${id}`, { headers })).json();
      if (state.status !== 'pending') { assert.equal(state.status, 'done', JSON.stringify(state)); return state.result; }
      await new Promise(r => setTimeout(r, 5));
    }
  };
  try {
    const { questions } = await result((await (await post({ type: 'gen', level: '低阶', n: 4 })).json()).id);
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push((await (await verify(questions[i])).json()).id); // 三道同时核验
    const results = await Promise.all(ids.map(result));
    assert.equal(results.filter(r => !r.bad.length).length, 2);
    assert.ok(results.every(r => Boolean(r.question) === !r.bad.length)); // 越过上限的那道不给内容
    assert.equal((await verify(questions[3])).status, 429);
  } finally { server.close(); }
});

test('one IP cannot take every slot, and gets its slots back', async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const model = async () => { await gate; return reply(200, { choices: [{ message: { content: '{"questions":[]}' } }] }); };
  const server = createServer({ apiKey: 'k', fetch: model, wait: 1, maxJobs: 3, maxJobsPerIp: 2 });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/api/jobs`;
  const origin = 'https://cool-hotdog.github.io';
  const post = async ip => {
    const res = await fetch(base, { method: 'POST', headers: { origin, 'cf-connecting-ip': ip }, body: JSON.stringify({ type: 'gen', level: '低阶', n: 1, pages: [{ no: 1, image: 'data:image/jpeg;base64,AAAA' }] }) });
    return { status: res.status, ...(await res.json()) };
  };
  try {
    const first = await post('2001:db8:0:1::1');
    assert.equal((await post('2001:db8:0:1::2')).status, 200);
    const full = await post('2001:db8:0:1:ffff::3'); // 同一 /64 换地址也算同一个
    assert.deepEqual([full.status, full.retry], [429, true]);
    assert.equal((await post('5.6.7.8')).status, 200); // 别的 IP 不受影响
    const crowded = await post('9.9.9.9'); // 全站上限仍在，且不让页面排队
    assert.deepEqual([crowded.status, crowded.retry], [503, undefined]);
    await fetch(`${base}/${first.id}`, { method: 'DELETE', headers: { origin } });
    assert.equal((await post('2001:db8:0:1::4')).status, 200); // 停掉一个就空出一个
    release();
    await new Promise(r => setTimeout(r, 50));
    assert.equal((await post('2001:db8:0:1::5')).status, 200); // 跑完也空出来
  } finally { release(); server.close(); }
});

test('clientOf groups IPv6 by /64 and leaves IPv4 alone', () => {
  assert.equal(clientOf('1.2.3.4'), '1.2.3.4');
  assert.equal(clientOf('::ffff:1.2.3.4'), '::ffff:1.2.3.4');
  assert.equal(clientOf('2001:DB8::1'), '2001:db8:0:0::/64');
  assert.equal(clientOf('2001:0db8:0000:0000:1:2:3:4'), '2001:db8:0:0::/64');
  assert.notEqual(clientOf('2001:db8:0:1::1'), clientOf('2001:db8:0:2::1'));
});
