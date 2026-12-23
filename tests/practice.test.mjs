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
  assert.ok(core.checkShape({ ...q, stem: '下列正确的是？\nA. 甲\nB. 乙' }, new Set([2])));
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

test('focus order covers every page once, spread out, thin pages last', () => {
  const units = Array.from({ length: 66 }, (_, i) => ({ file: 'a', text: i === 0 ? '封面' : '正文'.repeat(30) }));
  const order = core.focusOrder(units);
  assert.deepEqual([...order].sort((a, b) => a - b), units.map((_, i) => i + 1));
  assert.equal(order.at(-1), 1);
  const first = order.slice(0, 8).sort((a, b) => a - b);
  assert.ok(first.at(-1) - first[0] > 40);
  assert.deepEqual(core.focusOrder([{ file: 'a' }]), [1]);
});

test('context never mixes files and keeps one exam question together', () => {
  const units = [...Array(3).fill({ file: 'a' }), ...[0, 1, 1, 1, 2].map(group => ({ file: 'b', group }))];
  assert.deepEqual(core.around(units, 3), [2, 3]);
  assert.deepEqual(core.around(units, 5, 0), [5, 6, 7]);
  assert.deepEqual(core.around(units, 5), [4, 5, 6, 7]);
  assert.ok(core.around(Array(30).fill({ file: 'a', group: 0 }), 10).length <= core.PAGES_PER_CHUNK);
});

test('produce keeps refilling on a tiny deck until there are enough questions', async () => {
  let n = 0, active = 0, peak = 0;
  const run = (want, pass, extra = {}) => {
    const controller = new AbortController(), got = [];
    return core.produce({
      targets: core.targetsOf(Array(3).fill({ file: 'a' }), [], '低阶'), want, level: '低阶', signal: controller.signal,
      gen: async () => { peak = Math.max(peak, ++active); await new Promise(r => setTimeout(r, 1)); active--; return [++n]; },
      verify: async q => (pass(q) ? q : null), accept: q => got.push(q) > 0, ...extra,
    }).then(out => ({ ...out, got }));
  };
  const enough = await run(20, q => q % 3 === 0);
  assert.equal(enough.got.length, 20);
  assert.ok(peak <= 18);
  let left = 3;
  const thin = await run(10, () => true, { accept: async () => left-- > 0 }); // 收了 3 道后全是重复
  assert.deepEqual([thin.passed, thin.exhausted, enough.exhausted], [3, true, false]);
  assert.ok(thin.launched < 40);
  let busy = 0;
  const slow = await run(6, () => true, { accept: async () => { assert.equal(++busy, 1); await new Promise(r => setTimeout(r, 2)); busy--; return true; } });
  assert.equal(slow.passed, 6); // 收题一道一道来，不会多收
  assert.equal((await run(4, () => false)).launched, 26); // 上限 want * 5 + 6
  const broken = await run(10, () => true, { gen: async () => { throw new Error('x'); } });
  assert.ok(broken.launched < 40 && broken.passed === 0);
});

test('targets give every point one question before any second aspect', () => {
  const units = Array.from({ length: 20 }, (_, i) => ({ file: 'a', text: i === 19 ? '' : '正文' }));
  const points = [{ id: 'p', pages: [2], aspects: 3, high: false }, { id: 'q', pages: [9, 10], aspects: 1, high: true }, { id: 'r', pages: [15], aspects: 2, high: true }];
  const low = core.targetsOf(units, points, '低阶');
  assert.equal(low.length, 7); // 3 + 1 + 2 个角度，再加没有文字的第 20 页
  assert.deepEqual(new Set(low.slice(0, 4).map(t => t.point)), new Set(['p', 'q', 'r', undefined]));
  assert.ok(low.every(t => t.pages.includes(t.focus) && t.pages.length <= 5));
  assert.deepEqual(new Set(core.targetsOf(units, points, '高阶').map(t => t.point)), new Set(['q', 'r', undefined]));
  assert.equal(core.targetsOf(units, [], '低阶').length, 20);
  assert.deepEqual(core.outlineChunks([...units, { file: 'b', text: 'x' }], 10).map(c => c.length), [10, 9, 1]);
});

test('readPoints drops junk', () => {
  const valid = new Set([1, 2]);
  assert.deepEqual(core.readPoints({ points: [null, { topic: '久期', pages: [2, 9, 2], aspects: ['a', 'a', 3], high: 1 }, { topic: '空', pages: [7] }] }, valid),
    [{ topic: '久期', pages: [2], aspects: ['a'], high: false }]);
  assert.deepEqual(core.readPoints({}, valid), []);
});

test('contradicts spots a review that flips truth yet approves the explanation', () => {
  const all = over => review({ problem: '', options: options.map(o => ({ id: o.id, truth: true, explanation_ok: true, steps: 2 })), ...over });
  const blind = { selected: ['A', 'B'] };
  assert.equal(core.contradicts(options, blind, all()), true);
  assert.equal(core.contradicts(options, blind, review()), false); // 正常复核
  assert.equal(core.contradicts(options, { selected: ['A'] }, all()), false); // 盲做也不同意答案：照常淘汰
  assert.equal(core.contradicts(options, blind, all({ problem: 'C 其实正确' })), false); // 说得出理由：照常淘汰
  assert.equal(core.contradicts(options, blind, all({ options: options.map(o => ({ id: o.id, truth: true, explanation_ok: false })) })), false);
});

test('applyRewrite replaces exactly the named options', () => {
  const q = { stem: '题', pages: [1], options };
  const n = id => ({ id, content: '新' + id, isCorrect: false, explanation: '新解析' });
  const out = core.applyRewrite(q, { stem: '题。补充条件', options: [n('B'), n('C')] }, ['B', 'C']);
  assert.deepEqual(out.options.map(o => o.content), ['选项A', '新B', '新C', '选项D', '选项E']);
  assert.equal(out.stem, '题。补充条件');
  assert.equal(core.applyRewrite(q, { options: [n('B')] }, ['B', 'C']), null);
  assert.equal(core.applyRewrite(q, { options: [n('B'), n('D')] }, ['B', 'C']), null);
  assert.deepEqual(core.applyRewrite(q, { options: [...'ABCDE'].map(n) }, ['C', 'D']).options.map(o => o.content), ['选项A', '选项B', '新C', '新D', '选项E']); // 多给的不理会
  assert.equal(core.applyRewrite(q, { options: [n('A'), n('B')] }, ['A', 'B']), null); // 一个正确项都不剩
  assert.doesNotMatch(core.rewritePrompt('题', ['B'], 'exam') + core.outlinePrompt([{ no: 1, text: 'x' }], 'notes'), /课件|页号|页面|\{\{/);
});

test('repair swaps in rewritten explanations only when the answer itself is agreed', () => {
  const make = () => options.map(o => ({ ...o }));
  const marks = over => review({ options: options.map(o => ({ id: o.id, truth: o.isCorrect, explanation_ok: true, steps: 1, ...over(o.id) })) });
  const blind = { selected: ['A', 'B'], ambiguity: '' };
  const fixed = make(), one = marks(id => (id === 'C' ? { explanation_ok: false, fix: '这里是重写后的完整解析。' } : {}));
  assert.equal(core.repair(fixed, one), 1);
  assert.equal(fixed[2].explanation, '这里是重写后的完整解析。');
  assert.deepEqual(core.judge(fixed, blind, one, '低阶'), []);
  for (const over of [
    id => (id === 'C' ? { explanation_ok: false } : {}), // 没给改正
    id => (id === 'C' ? { truth: true, explanation_ok: false, fix: '这里是重写后的完整解析。' } : {}), // 答案不一致
    () => ({ explanation_ok: false, fix: '这里是重写后的完整解析。' }), // 错太多
  ]) {
    const opts = make(), r = marks(over);
    assert.equal(core.repair(opts, r), 0);
    assert.ok(core.judge(opts, blind, r, '低阶').length);
  }
});

test('similar catches near copies only', () => {
  const q = (topic, stem) => ({ topic, stem, options: [{ content: '价格上升' }, { content: '收益率下降' }] });
  assert.ok(core.similar(q('久期', '甲'), q('久期', '乙')));
  assert.ok(core.similar(q('a', '某债券面值1000元票息5%求价格'), q('b', '某债券面值1000元，票息5%，求价格')));
  assert.ok(!core.similar(q('a', '某公司发行股票融资的信号效应是什么'), q('b', '关于远期利率与即期利率关系的说法')));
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
    assert.equal((await post({ ...gen, focus: 4 })).status, 400);
    assert.equal((await post({ ...gen, angle: 99 })).status, 400);
    assert.equal((await post({ ...gen, pages: [{ ...gen.pages[0], text: 'x'.repeat(core.MAX_TEXT + 1) }] })).status, 400);
    gen.pages[0].text = '本页文字内容';
    const { id } = await (await post(gen)).json();
    const state = await (await fetch(`${base}/api/jobs/${id}?wait=1`, { headers: { origin } })).json(); // 长轮询，一次就等到结果
    assert.equal(state.status, 'done');
    assert.match(sent[0].body, /本页文字内容/);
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
