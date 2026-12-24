// 难度盲测：移植自金科题库主流程 scripts/jinke/difficulty.py（v2）。
// 模板、考生面板、作答次数、计分和星级分界须与主流程一致，两边的星级才可比；改主流程时同步改这里。
import { Fatal, Stopped, SUFFIX } from '../site/assets/practice/core.js';

export const TEMPLATE = `你是一名正在参加考试的学生，请独立作答下面这道不定项选择题（一个或多个选项正确）。

作答要求：
1. 逐项判断 A–E 每个说法在题干条件下是否正确，选出所有正确的选项。
2. F“选择不作答”表示放弃本题：只有完全无法判断时才选 F，且 F 不能与其他选项同时选。
3. {{ANSWER_STYLE}}

只输出合法 JSON，不要 Markdown 或代码围栏：
{{OUTPUT_FORMAT}}

【题目】
{{QUESTION}}

【选项】
{{OPTIONS}}
`;
const VALUES = {
  ANSWER_STYLE: '对每个选项用一句话写出判断依据，再给出答案；selected_options 必须与各项判断一致。',
  OUTPUT_FORMAT: '{"judgements": [{"id": "A", "correct": true, "why": "一句话依据"}], "selected_options": ["选出的选项字母"]}',
};

export const PANEL_ROLES = {
  panelLite: { model: 'doubao-seed-2.1-lite', thinking: false, max_tokens: 6000, concurrency: 4 },
  panelFlash: { model: 'deepseek-v4-flash', thinking: false, max_tokens: 6000, concurrency: 4 },
  panelPro: { model: 'doubao-seed-2.1-pro', thinking: false, max_tokens: 6000, concurrency: 4 },
  keyCheck: { model: 'deepseek-v4-flash', thinking: true, max_tokens: 24000, concurrency: 4 },
};
const SOLVERS = { lite: 'panelLite', dsflash: 'panelFlash', dbpro: 'panelPro' }; // 参与难度计算
const RUNS = 2; // 每个考生、答案键复核各做几次
export const STAR_CUTS = [0.9, 0.75, 0.55, 0.3];
export const CONFIG = 'v2';

export function blindTestPrompt(question) {
  const stem = question.stem.replace(SUFFIX, '').trim();
  const values = {
    ...VALUES,
    QUESTION: stem + (stem.endsWith('|') ? '\n\n' : '') + SUFFIX, // 提示语不能接在表格最后一行上
    OPTIONS: [...question.options.map(o => `${o.id}. ${o.content}`), 'F. 选择不作答'].join('\n'),
  };
  return TEMPLATE.replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => values[k]);
}

/** 完全答对 1 分；只漏选、没有错选 0.5 分；有错选、选 F 或空选 0 分。 */
export function score(selected, key) {
  if (!selected.length || selected.includes('F') || selected.some(x => !key.includes(x))) return 0;
  return selected.length === key.length ? 1 : 0.5;
}

/** 面板平均得分 → 1–5 星。 */
export function stars(p) {
  const i = STAR_CUTS.findIndex(cut => p >= cut);
  return i < 0 ? 5 : i + 1;
}

function problemsOf(parsed) {
  const sel = parsed?.selected_options;
  if (!(Array.isArray(sel) && sel.every(x => typeof x === 'string' && /^[A-F]$/.test(x)) && new Set(sel).size === sel.length)) return 'selected_options 须为 A–F 中不重复的字母数组';
  if (sel.includes('F') && sel.length > 1) return 'F 不能与其他选项同时选';
  const list = parsed.judgements;
  const judged = Array.isArray(list) && list.every(j => j && typeof j === 'object') ? list.filter(j => /^[A-E]$/.test(j.id)) : [];
  if (new Set(judged.map(j => j.id)).size !== 5 || judged.some(j => typeof j.correct !== 'boolean')) return 'judgements 须逐项覆盖 A–E，correct 为 true/false';
  return '';
}

/** 一次盲做，格式不合格最多做 3 次。仍不行返回 null。 */
async function solve(ask, role, prompt) {
  let next = prompt;
  for (let t = 0; t < 3; t++) {
    let parsed;
    try { parsed = await ask(role, next); }
    catch (error) {
      if (error instanceof Fatal || error instanceof Stopped) throw error;
      console.error('盲测作答失败', role, error.message);
      return null;
    }
    const problem = problemsOf(parsed);
    if (!problem) {
      return {
        selected: [...parsed.selected_options].sort(),
        judged: parsed.judgements.filter(j => /^[A-E]$/.test(j.id) && j.correct).map(j => j.id).sort(),
      };
    }
    next = `${prompt}\n\n上一次输出不合格：${problem}。请严格按要求只输出合法 JSON。`;
  }
  return null;
}

const round = x => Math.round(x * 1000) / 1000;
const mean = list => list.reduce((a, b) => a + b, 0) / list.length;

/**
 * 对一道题做完整盲测。ask(角色, 提示词) 返回模型给出的 JSON。
 * 返回 { config, stars, score, solvers, keyCheckOk }；某个考生一次有效作答都没有、或答案键复核有一次无效时返回 null。
 */
export async function runPanel(question, ask) {
  const prompt = blindTestPrompt(question);
  const key = question.options.filter(o => o.isCorrect).map(o => o.id);
  const roles = [...Object.values(SOLVERS), 'keyCheck'].flatMap(role => Array(RUNS).fill(role));
  const settled = await Promise.allSettled(roles.map(role => solve(ask, role, prompt)));
  const failed = settled.find(s => s.status === 'rejected');
  if (failed) throw failed.reason; // 等其余作答结束再抛，免得调用方以为已经停了
  const of = role => settled.filter((s, i) => roles[i] === role).map(s => s.value);

  const solvers = {};
  for (const [name, role] of Object.entries(SOLVERS)) {
    const got = of(role).filter(Boolean).map(run => score(run.selected, key));
    if (!got.length) return null;
    solvers[name] = round(mean(got));
  }
  const checks = of('keyCheck');
  if (checks.some(run => !run)) return null;
  const same = list => list.join() === key.join();
  const p = round(mean(Object.values(solvers)));
  // 作答与答案键一致算通过；作答与自己的逐项判断矛盾、但逐项判断与答案键一致，也算通过
  return { config: CONFIG, stars: stars(p), score: p, solvers, keyCheckOk: checks.every(run => same(run.selected) || same(run.judged)) };
}
