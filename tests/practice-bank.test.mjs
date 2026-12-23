import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../server/practice-server.mjs';
import { readLabels } from '../server/bank.mjs';

const origin = 'https://cool-hotdog.github.io';
const page = { no: 3, image: 'data:image/jpeg;base64,AAAA' };
const options = 'ABCDE'.split('').map((id, i) => ({ id, content: '选项' + id, isCorrect: i < 2, explanation: '解析' + id }));
const labels = { difficulty: 4, category: '概率统计', points: ['贝叶斯公式', '全概率公式'], material: '往年题' };

/** 假模型：出一道题；盲做和复核照答案键回答，labels 与是否放行由测试控制。 */
async function start(state, extra = {}) {
  const prompts = [];
  let count = 0;
  const fetchModel = async (url, init) => {
    const { model, thinking, messages } = JSON.parse(init.body);
    const content = messages[0].content;
    let answer;
    if (thinking.type === 'disabled') answer = { questions: [{ topic: 't', summary: 's', stem: '题' + ++count, pages: [3], options }] };
    else {
      const text = typeof content === 'string' ? content : content.at(-1).text;
      const right = [...text.matchAll(/^([A-E])\. 选项([A-E])/gm)].filter(m => 'AB'.includes(m[2])).map(m => m[1]);
      if (model.startsWith('deepseek')) answer = { selected: right, ambiguity: '' };
      else {
        prompts.push(text);
        answer = {
          options: 'ABCDE'.split('').map(id => ({ id, truth: right.includes(id), explanation_ok: true, steps: 1 })),
          self_contained: true, ambiguous: false, redundant: false, trivial: state.trivial ?? false, labels: state.labels,
        };
      }
    }
    return { status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }], usage: { total_tokens: 1 } }) };
  };
  const server = createServer({ apiKey: 'k', bankToken: ' secret\n', fetch: fetchModel, wait: 1, ...extra });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const job = async body => {
    const res = await fetch(base + '/api/jobs', { method: 'POST', headers: { origin }, body: JSON.stringify({ level: '低阶', pages: [page], ...body }) });
    const { id, error } = await res.json();
    if (error) return { status: res.status, error };
    for (let i = 0; i < 100; i++) {
      await new Promise(r => setTimeout(r, 5));
      const out = await (await fetch(`${base}/api/jobs/${id}`, { headers: { origin } })).json();
      if (out.status !== 'pending') return out;
    }
  };
  const bank = async (path = '', init = {}, token = 'secret') => {
    const res = await fetch(base + '/api/bank' + path, { ...init, headers: { authorization: 'Bearer ' + token } });
    return { status: res.status, ...(await res.json()) };
  };
  const make = async (body = {}) => {
    const question = (await job({ type: 'gen', n: 1 })).result.questions[0];
    return { question, out: await job({ type: 'verify', question, ...body }) };
  };
  return { server, job, bank, make, prompts };
}

test('passing questions are banked once with labels; source stays empty until filled in', async () => {
  const state = { labels };
  const { server, job, bank, make, prompts } = await start(state);
  try {
    const { question, out } = await make({ refs: [{ file: '2023期末.pdf', page: 7, no: 3 }] });
    assert.deepEqual(out.result, { bad: [] });
    assert.match(prompts[0], /labels[\s\S]*2023期末\.pdf/);
    const { questions: [saved], next } = await bank();
    assert.equal(next, null);
    assert.deepEqual(
      [saved.difficulty, saved.category, saved.tags, saved.material, saved.sourceType, saved.level],
      [4, '概率统计', ['贝叶斯公式', '全概率公式', '概率统计'], '往年题', null, '低阶']);
    assert.deepEqual([saved.stem, saved.options, saved.refs], [question.stem, question.options, [{ file: '2023期末.pdf', page: 7 }]]);

    await job({ type: 'verify', question }); // 重复核验
    await job({ type: 'verify', question: { ...question, stem: '别人塞进来的题' } });
    state.trivial = true;
    assert.ok((await make()).out.result.bad.length); // 没通过
    assert.equal((await bank()).questions.length, 1);

    const patch = body => bank('/' + saved.id, { method: 'PATCH', body: JSON.stringify(body) });
    const updated = await patch({ sourceType: '010', sourceLabel: '某校 2023 期末', difficulty: 3 });
    assert.deepEqual([updated.sourceTypeLabel, updated.sourceLabel, updated.difficulty, updated.category], ['公开题库', '某校 2023 期末', 3, '概率统计']);
    for (const bad of [{ sourceType: '999' }, { difficulty: 6 }, { tags: [] }, { id: 'x' }, { constructor: 1 }, {}, []]) assert.equal((await patch(bad)).status, 400);
    assert.equal((await bank('/' + crypto.randomUUID())).status, 404);
  } finally { server.close(); }
});

test('bad labels never block banking, and listing filters and pages', async () => {
  const state = { labels };
  const { server, bank, make } = await start(state);
  try {
    await make();
    state.labels = { difficulty: 9, category: '资产定价', points: 'CAPM' };
    await make();
    state.labels = undefined;
    await make();
    const all = (await bank()).questions;
    assert.deepEqual(all.map(q => [q.difficulty, q.category, q.tags]), [[4, '概率统计', ['贝叶斯公式', '全概率公式', '概率统计']], [null, '资产定价', ['资产定价']], [null, null, []]]);
    const count = async query => (await bank('?' + new URLSearchParams(query))).questions.length;
    assert.equal(await count({ tag: '贝叶斯公式' }), 1);
    assert.equal(await count({ category: '资产定价' }), 1);
    assert.equal(await count({ difficulty: '4', level: '低阶' }), 1);
    assert.equal(await count({ category: "' OR 1=1 --" }), 0);
    assert.equal(await count({ sourced: '0' }), 3);
    assert.equal(await count({ sourced: '1' }), 0);
    const first = await bank('?limit=2');
    const second = await bank('?limit=2&after=' + first.next);
    assert.deepEqual([...first.questions, ...second.questions].map(q => q.id), all.map(q => q.id));
    assert.equal(second.next, null);
  } finally { server.close(); }
});

test('the bank needs its token', async () => {
  const locked = await start({ labels });
  const open = await start({ labels }, { bankToken: undefined });
  try {
    assert.equal((await locked.bank('', {}, 'wrong')).status, 401);
    assert.equal((await locked.bank('', {}, '')).status, 401);
    assert.equal((await open.bank('', {}, 'undefined')).status, 503);
  } finally { locked.server.close(); open.server.close(); }
});

test('readLabels tolerates junk', () => {
  for (const junk of [undefined, null, 'x', 3, [], { points: [1, null, ' '] }]) {
    assert.deepEqual(readLabels(junk), { difficulty: null, category: null, tags: [], material: null });
  }
});
