import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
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
  const chunks = core.plan(400, 10);
  assert.equal(chunks.length, 5);
  assert.ok(chunks.every(c => c.pages.length === 8 && c.n === 2));
  assert.ok(chunks.at(-1).pages[0] > 300);
  const next = core.plan(400, 10, new Set(chunks.map(c => c.index)));
  assert.ok(next.every(c => !chunks.some(d => d.index === c.index)));
  assert.equal(core.plan(3, 40, new Set([0]))[0].n, 4);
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
  const client = core.createClient({ baseUrl: 'u', apiKey: 'k', roles, wait: 1, fetch: async () => queue.shift() });
  assert.deepEqual(await client.call('gen', 'hi'), { x: 1 });
  assert.equal(client.usage.tokens, 7);
  const denied = core.createClient({ baseUrl: 'u', apiKey: 'k', roles, wait: 1, fetch: async () => reply(401, {}) });
  await assert.rejects(denied.call('gen', 'hi'), core.Fatal);
  const empty = core.createClient({ baseUrl: 'u', apiKey: 'k', roles, wait: 1, fetch: async () => reply(402, { detail: { error: 'insufficient_tokens' } }) });
  await assert.rejects(empty.call('gen', 'hi'), core.Fatal);
});

test('the key script writes a vault that only the access code opens', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'practice-'));
  try {
    for (const name of ['scripts/set-practice-key.mjs', 'site/assets/practice/config.json']) {
      await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
      await fs.copyFile(new URL('../' + name, import.meta.url), path.join(root, name));
    }
    execFileSync(process.execPath, [path.join(root, 'scripts/set-practice-key.mjs')], { env: { PRACTICE_KEY: 'sk-test', PRACTICE_CODE: 'correct-horse-battery' } });
    const text = await fs.readFile(path.join(root, 'site/assets/practice/config.json'), 'utf8');
    assert.doesNotMatch(text, /sk-test/);
    const { vault } = JSON.parse(text);
    assert.equal(await core.openVault(vault, 'correct-horse-battery'), 'sk-test');
    await assert.rejects(core.openVault(vault, 'wrong-code-123'));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
