import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from '../server/practice-server.mjs';
import { TEMPLATE, blindTestPrompt, score, stars, runPanel } from '../server/difficulty.mjs';
import { BLIND_TRIES } from '../server/bank.mjs';
import { SUFFIX } from '../site/assets/practice/core.js';

const origin = 'https://cool-hotdog.github.io';
const page = { no: 3, image: 'data:image/jpeg;base64,AAAA' };
const options = 'ABCDE'.split('').map((id, i) => ({ id, content: '选项' + id, isCorrect: i < 2, explanation: '解析' + id }));
const answer = (selected, judged = selected) => ({ judgements: 'ABCDE'.split('').map(id => ({ id, correct: judged.includes(id), why: 'w' })), selected_options: selected });

/** 假模型。state.panel(model, thinking, key) 决定盲测考生怎么答；key 是这道题打乱后的正确项。 */
async function start(state, extra = {}) {
  const calls = [];
  const fetchModel = async (url, init) => {
    if (url.endsWith('/balance')) {
      const data = ['doubao-seed-2.1-pro', 'deepseek-v4-flash', LITE].map(model => ({ model, available_tokens: state.balance?.[model] ?? 5_000_000 }));
      return { status: 200, text: async () => JSON.stringify({ data }) };
    }
    const { model, thinking, max_tokens, messages } = JSON.parse(init.body);
    const content = messages[0].content;
    const last = typeof content === 'string' ? content : content.at(-1).text;
    const right = [...last.matchAll(/^([A-E])\. 选项([A-E])/gm)].filter(m => 'AB'.includes(m[2])).map(m => m[1]).sort();
    let out;
    if (last.startsWith('你是一名正在参加考试的学生')) {
      calls.push({ model, thinking: thinking.type === 'enabled', max_tokens, prompt: last });
      if (state.broke) return { status: 402, text: async () => '{}' };
      if (state.hang) return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => { state.aborted++; reject(new Error('aborted')); }, { once: true }));
      out = state.panel(model, thinking.type === 'enabled', right);
    } else if (last.includes('出题要求：')) { await state.hold; out = { questions: [{ topic: '考点甲', summary: 's', stem: '题干', pages: [3], options }] }; }
    else if (model.startsWith('deepseek')) out = { selected: right, ambiguity: '' };
    else out = { options: 'ABCDE'.split('').map(id => ({ id, truth: right.includes(id), explanation_ok: true, steps: 1 })), self_contained: true, ambiguous: false, redundant: false, trivial: false, labels: state.labels };
    return { status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }], usage: { total_tokens: 10 } }) };
  };
  const server = createServer({ apiKey: 'k', bankToken: 'secret', fetch: fetchModel, wait: 1, blindDelay: 1, blindBackoff: 1, quietMs: 0, ...extra });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const job = async body => {
    const { id } = await (await fetch(base + '/api/jobs', { method: 'POST', headers: { origin }, body: JSON.stringify({ level: '低阶', pages: [page], ...body }) })).json();
    for (;;) {
      const out = await (await fetch(`${base}/api/jobs/${id}`, { headers: { origin } })).json();
      if (out.status !== 'pending') return out;
      await new Promise(r => setTimeout(r, 2));
    }
  };
  const make = async () => job({ type: 'verify', id: (await job({ type: 'gen', n: 1 })).result.questions[0].id });
  const bank = async (query = '', init = {}) => (await fetch(base + '/api/bank' + query, { ...init, headers: { authorization: 'Bearer secret' } })).json();
  const until = async ready => {
    for (let i = 0; i < 400; i++) {
      const { questions } = await bank();
      if (questions.length && questions.every(ready)) return questions;
      await new Promise(r => setTimeout(r, 5));
    }
    assert.fail('盲测没有在规定时间内到达预期状态');
  };
  return { server, job, make, bank, until, calls };
}

const labels = { difficulty: 2, category: '概率统计', points: ['贝叶斯公式'], material: '课件' };
const LITE = 'doubao-seed-2.1-lite', PRO = 'doubao-seed-2.1-pro';
// lite 全对（1 分）、flash 漏一个（0.5）、pro 选错（0）：均分 0.5 → 4 星
const mixed = (model, thinking, right) => answer(thinking ? right : model === LITE ? right : model === PRO ? ['A', 'B', 'C', 'D', 'E'] : right.slice(0, 1));

test('the prompt and scoring match the main pipeline', () => {
  // 主流程 prompt模板/manifest.json 里 difficulty.sha256。改了模板两边要一起改
  assert.equal(createHash('sha256').update(TEMPLATE).digest('hex'), 'd0e498f30552fadef20ad56c7e3d3598bce3ea1088b16555d0e932657a0d7c6c');
  const prompt = blindTestPrompt({ stem: '题干' + SUFFIX, options });
  assert.ok(prompt.includes('【题目】\n题干' + SUFFIX + '\n\n【选项】\nA. 选项A\n') && prompt.includes('E. 选项E\nF. 选择不作答'));
  assert.ok(!/\{\{/.test(prompt) && prompt.split(SUFFIX).length === 2);
  assert.ok(blindTestPrompt({ stem: '|a|\n|-|', options }).includes('|-|\n\n' + SUFFIX));
  assert.deepEqual([['A', 'B'], ['A'], ['A', 'C'], ['F'], []].map(s => score(s, ['A', 'B'])), [1, 0.5, 0, 0, 0]);
  assert.deepEqual([1, 0.9, 0.89, 0.75, 0.55, 0.3, 0.29].map(stars), [1, 1, 2, 2, 3, 4, 5]);
});

test('bad formats are retried, a solver needs one valid run, the key check needs all', async () => {
  const question = { stem: '题', options };
  const good = answer(['A', 'B']);
  const seen = [];
  // 每个角色第一次都交不合格的答卷，带着说明重问后交对的
  const ok = await runPanel(question, async (role, prompt) => { seen.push(prompt); return prompt.includes('上一次输出不合格') ? good : { selected_options: ['A', 'F'] }; });
  assert.deepEqual([ok.stars, ok.score, ok.keyCheckOk, seen.length], [1, 1, true, 16]);
  let lite = 0;
  const one = await runPanel(question, async role => { if (role === 'panelLite' && lite++ === 0) throw new Error('网关 500'); return good; });
  assert.equal(one.solvers.lite, 1);
  assert.equal(await runPanel(question, async role => (role === 'panelPro' ? {} : good)), null);
  let check = 0;
  assert.equal(await runPanel(question, async role => (role === 'keyCheck' && check++ !== 1 ? {} : good)), null); // 一次复核始终不合格
  // 强模型自相矛盾：选错了，但逐项判断和答案键一致，算通过
  const odd = await runPanel(question, async role => (role === 'keyCheck' ? answer(['A'], ['A', 'B']) : good));
  assert.equal(odd.keyCheckOk, true);
});

test('banked questions are blind-tested in the background and the measured stars replace the estimate', async () => {
  const state = { labels, panel: mixed };
  const { server, make, until, bank, calls } = await start(state);
  try {
    await make();
    const [q] = await until(x => x.blindState === 'done');
    assert.deepEqual([q.difficulty, q.difficultySource, q.blind.score, q.blind.solvers, q.blind.keyCheckOk, q.blind.reviewEstimate],
      [4, 'blind', 0.5, { lite: 1, dsflash: 0.5, dbpro: 0 }, true, 2]);
    assert.equal(calls.length, 8);
    assert.deepEqual(calls.filter(c => c.thinking).map(c => [c.model, c.max_tokens]), [['deepseek-v4-flash', 24000], ['deepseek-v4-flash', 24000]]);
    const count = async query => (await bank(query)).questions.length;
    assert.deepEqual([await count('?difficultySource=blind'), await count('?keyCheck=1'), await count('?keyCheck=0'), await count('?difficulty=4')], [1, 1, 0, 1]);
    await new Promise(r => setTimeout(r, 30));
    assert.equal(calls.length, 8); // 测过的不再测
  } finally { server.close(); }
});

test('testing waits until nobody is generating questions, then a quiet spell', async () => {
  const state = { labels, panel: mixed };
  const { server, job, make, until, calls } = await start(state, { quietMs: 150 });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  try {
    await make(); // 第一道已入库
    let release;
    state.hold = new Promise(r => { release = r; });
    const next = job({ type: 'gen', n: 1 }); // 同一套题还在出
    await sleep(300);
    assert.equal(calls.length, 0);
    release();
    await next;
    await sleep(60);
    assert.equal(calls.length, 0); // 刚出完，还在安静期内
    await until(x => x.blindState === 'done');
    assert.equal(calls.length, 8);
  } finally { server.close(); }
});

test('a new generation job cuts the running test off at once, without using up tries', async () => {
  const state = { labels, panel: mixed, hang: true, aborted: 0 };
  const { server, job, make, bank, until, calls } = await start(state, { quietMs: 30 });
  const reach = async n => {
    for (let i = 0; i < 400 && calls.length < n; i++) await new Promise(r => setTimeout(r, 5));
    assert.equal(calls.length, n);
  };
  try {
    await make();
    for (let round = 1; round <= BLIND_TRIES + 1; round++) { // 打断次数超过可试次数，题仍然待测
      await reach(round * 8);
      await job({ type: 'gen', n: 1 });
      assert.equal(state.aborted, round * 8);
      assert.equal((await bank()).questions[0].blindState, 'pending');
    }
    await reach((BLIND_TRIES + 2) * 8);
    state.hang = false;
    await job({ type: 'gen', n: 1 });
    await until(x => x.blindState === 'done');
  } finally { server.close(); }
});

test('testing leaves the quota to question generation when it runs low', async () => {
  const idle = async (state, extra) => {
    const { server, make, bank, calls } = await start(state, extra);
    try {
      await make();
      await new Promise(r => setTimeout(r, 50));
      assert.deepEqual([calls.length, (await bank()).questions[0].blindState], [0, 'pending']);
    } finally { server.close(); }
  };
  await idle({ labels, panel: mixed, balance: { 'doubao-seed-2.1-pro': 2_999_999 } });
  await idle({ labels, panel: mixed, balance: { 'deepseek-v4-flash': 0 } });
  await idle({ labels, panel: mixed }, { dailyTokens: 50 }); // 出题用了 30，剩下不到一半
  // lite 只有盲测用，余额低不拦
  const { server, make, until } = await start({ labels, panel: mixed, balance: { [LITE]: 100_000 } });
  try {
    await make();
    await until(x => x.blindState === 'done');
  } finally { server.close(); }
});

test('a hand-set difficulty is kept, and a disputed answer key is flagged', async () => {
  const state = { labels, panel: (model, thinking, right) => answer(thinking ? ['E'] : right) };
  const { server, make, bank, until } = await start(state, { blindDelay: 200 });
  try {
    await make();
    const [before] = (await bank()).questions;
    assert.deepEqual([before.blindState, before.difficultySource, before.blind], ['pending', 'review', null]);
    await bank('/' + before.id, { method: 'PATCH', body: JSON.stringify({ difficulty: 5 }) });
    const [q] = await until(x => x.blindState === 'done');
    assert.deepEqual([q.difficulty, q.difficultySource, q.blind.stars, q.blind.keyCheckOk], [5, 'manual', 1, false]);
    assert.equal((await bank('?keyCheck=0')).questions.length, 1);
  } finally { server.close(); }
});

test('a question that cannot be tested gives up after a few tries and keeps the estimate', async () => {
  const state = { labels, panel: () => ({}) };
  const { server, make, until, calls } = await start(state);
  try {
    await make();
    const [q] = await until(x => x.blindState === 'failed');
    assert.deepEqual([q.difficulty, q.difficultySource, q.blind], [2, 'review', null]);
    const total = BLIND_TRIES * 8 * 3;
    for (let i = 0; i < 400 && calls.length < total; i++) await new Promise(r => setTimeout(r, 5));
    await new Promise(r => setTimeout(r, 30)); // 放弃之后不再测
    assert.equal(calls.length, total);
  } finally { server.close(); }
});

test('running out of quota pauses the testing without using up tries', async () => {
  const state = { labels, broke: true, panel: mixed };
  const { server, make, bank, calls } = await start(state);
  try {
    await make();
    await new Promise(r => setTimeout(r, 60));
    assert.equal((await bank()).questions[0].blindState, 'pending');
    assert.equal(calls.length, 8); // 之后要等一小时，不会接着打网关
  } finally { server.close(); }
});

test('an existing bank is upgraded in place and its old questions get tested', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-'));
  const file = path.join(dir, 'bank.sqlite');
  const db = new DatabaseSync(file);
  // 上线版本的表结构
  db.exec(`CREATE TABLE questions (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, level TEXT NOT NULL,
    difficulty INTEGER, category TEXT, tags TEXT NOT NULL, material TEXT, source_type TEXT, source_label TEXT, body TEXT NOT NULL)`);
  const insert = db.prepare('INSERT INTO questions (id, created_at, level, difficulty, tags, body) VALUES (?, ?, ?, ?, ?, ?)');
  for (const difficulty of [3, null, 1]) insert.run(crypto.randomUUID(), '2026-12-01T00:00:00Z', '低阶', difficulty, '[]', JSON.stringify({ stem: '旧题', options }));
  db.close();
  for (let restart = 0; restart < 2; restart++) { // 第二次启动时列已经在了
    const { server, until } = await start({ panel: mixed }, { bankFile: file });
    try {
      const questions = await until(x => x.blindState === 'done');
      assert.deepEqual(questions.map(q => [q.difficulty, q.difficultySource, q.blind.reviewEstimate]), [[4, 'blind', 3], [4, 'blind', null], [4, 'blind', 1]]);
    } finally { server.close(); }
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
