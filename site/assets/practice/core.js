// 课件练习的纯逻辑：提示词、JSON 解析、结构检查、复核判定、选页、网关调用。
// 浏览器、后端 server/practice-server.mjs 与测试共用，不依赖 DOM。出题流程移植自练习版（出题 → 盲做 + 带原页复核 → 不过即弃）。

export const LETTERS = 'ABCDE';
export const SUFFIX = '（本题为不定项选择题，一个或多个选项正确。）';
export const LEVELS = { 低阶: s => s === 1, 高阶: s => s >= 2 };
export const PAGES_PER_CHUNK = 8;

const LEVEL_TEXT = {
  混合: '   难度：至少一半是应用题——给出课件里没有的新情境或新数值，要学生推一两步或算出结果；不要出只复述定义或原句就能答的题。错误项要让没学透的学生觉得像对的，不能靠常识一眼排除。',
  低阶: '   层级：本套出低阶题，考知识掌握得准不准。每个选项只陈述一个结论，看到题干和该选项后一步即可判定，属于下列一类：公式、定义或事实辨识；由题给数据代入公式一次算出的数值；两个易混概念的区分。需要两步以上串联推理、权衡方案或诊断他人推理的内容不出，也不要把一条多步结论拆开凑数。选项里不写理由（不用“因为……所以……”这类句式）。错误项要对应真实的记错公式、代错数、混淆概念，不能靠常识一眼排除。',
  高阶: '   层级：本套出高阶题，考会不会用知识推理。每个选项都须两步以上推理才能判定，属于下列一类：多步推理（由题设推出中间结论，再推出最终结论）；方案评价（某种做法在题设约束下会带来什么后果）；错误定位（选项写出一段“先……再……因此……”的推理，并指出它错在哪一步、为什么；作为错误项时，指错出错的步骤）。套一个公式代一次数、复述定义、辨认单个概念只有一步，不得作为选项。题干给出支撑推理的具体情境（对象、做法、数据），但不写出能让学生跳步的中间结果。除错误定位外，选项只写最终结论；错误项错在推理链的中间环节（用错中间量、跳步、充分与必要混淆、漏掉题设约束、条件与无条件混淆等），不是最后一步的算术。每题先在 chains 里按 A–E 依次写出各选项的推理步骤，撑不起两步的换掉，再写选项。本段课件撑不起高阶题时少出几道，不用一步题凑数。',
};

const GEN = `你是大学经济金融课程的出题老师。上面是一段课件的页面图片，每张图片前标了页号。请只依据这些页面的内容，出 {{n}} 道不定项选择题，供学生课后练习。

出题要求：
1. 考课件的重点：定义、机制、公式的含义与适用条件、典型计算、图表的读法。不考页码、日期、作者、课程安排、案例里无关紧要的数字。封面、目录、纯标题页忽略。
2. 各题考点互不相同，尽量覆盖不同页面。
{{level}}
3. 题干自足：学生手边没有课件也能作答。学生只能看到题干和选项的文字，看不到课件和任何图表：需要的数据、设定、符号含义全部用文字和数字写进题干，不得让学生看图或看表，不得出现“如课件所示”“本例”这类指代。题干里不用写“不定项选择题”之类的提示语，系统会统一添加。
4. 每题恰好 5 个选项 A–E，正确项 1 至 4 个，按内容自然决定，各题个数不必相同。
5. 错误项要对应学生真实会犯的误解（混淆概念、颠倒方向、漏掉条件、套错公式），不要靠随意改数字或造荒唐说法；计算型错误项每题最多 1 个。
6. 正确项之间不得是同一结论的换种说法；任何选项的文字不得直接暴露另一选项的对错。
7. 每个选项的对错必须在题干条件下唯一确定，不能依赖题干没写的假设。
8. 凡涉及计算，先自己逐步算清楚再写选项。

解析要求（这是重点）：
- 每个选项单独写解析，让答错的学生看完能明白为什么。
- 正确项：说明依据的概念或公式，计算题写出代入与结果。
- 错误项：指出错在哪一步、混淆了什么，并给出正确说法。
- 解析里不要引用其他选项的字母（选项顺序会被打乱）。
- summary 用一两句话点明本题考什么、解题关键。
- pages 填本题依据的页号。

语言用简体中文，术语首次出现可附英文原词。数学公式用 \\( ... \\) 行内写法，不要用 $。输出 JSON，字符串里的反斜杠写成 \\\\。
{{avoid}}
只输出如下 JSON，不要其他文字：
{"questions":[{"topic":"考点短语","stem":"题干","pages":[页号],"summary":"本题考查要点",{{chain_field}}"options":[{"id":"A","content":"选项","isCorrect":true,"explanation":"解析"}, ... 共 5 个]}]}`;

const REVIEW = `上面是课件页面图片。下面是一道依据这些页面出的不定项选择题，含拟定答案和解析。请你当审题人，挑错，不要默认它是对的。

题目：
{{question}}

逐项检查：
1. truth：撇开拟定答案，根据题干条件和课件自己判断该选项是否正确（true/false）。计算必须自己重算。
2. explanation_ok：该选项解析的每一句是否都正确，且确实解释了为什么对/错。算式、数值、因果方向有一处错就是 false。
3. 整题：
   - self_contained：不看课件能否仅凭题干和常规课程知识作答（缺数据、缺设定、让学生看题目里并没有给出的图表、有“本例/如前”指代即 false）；
   - ambiguous：是否有选项在题干条件下对错不唯一，或两种合理理解给出不同答案；
   - redundant：是否有两个正确项实为同一结论，或某选项文字直接泄露另一项对错；
   - trivial：是否不值得练（考页码、无关数字、常识即可排除全部干扰项）。
另给 level：1 = 复述定义或原句就能答；2 = 需要辨析概念、判断机制；3 = 需要在新情境里推理或计算。{{steps_rule}}
发现问题在 problem 里用一句话写清；没有问题写空字符串。

只输出 JSON：
{"options":[{"id":"A","truth":true,"explanation_ok":true{{steps_field}}}, ... 共 5 个],"self_contained":true,"ambiguous":false,"redundant":false,"trivial":false,"level":2,"problem":""}`;

const STEPS_RULE = '另给每个选项填 steps：学过这门课的学生只看题干和该选项文字，判定它对错最少需要几步。1 = 回忆或识别一个公式、定义，做一次代入计算，或区分两个易混概念；2 及以上 = 必须先得出一个中间结论才能判出对错（多步推理、按约束评价做法、定位推理错在哪步）。按实际需要的最少步数填整数，不按选项写得长短判断。';

const BLIND = `下面是一道不定项选择题，一个或多个选项正确。请独立解答。

{{question}}

若题干缺少必要条件，或某个选项对错无法唯一确定，把原因写进 ambiguity；否则写空字符串。
只输出 JSON：{"selected":["A","C"],"ambiguity":""}`;

const fill = (text, values) => text.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in values ? values[k] : m));

// 笔记、试卷切成片段后出题：提示词同一套，只把“课件的页”换成“资料的片段”，再补几条
const KIND_TEXT = {
  notes: '上面的图片是一份笔记或讲义按段落切成的连续片段。依据跨几个片段时，pages 把涉及的片段号全部填上。',
  exam: `上面的图片是一份试卷按题切成的片段，可能带有答案或批改。
- 以原题考查的知识点为依据出新题：换情境、换数值或换问法，不得照抄原题，也不得只改几个字。
- 卷上的答案和批改可能有错，只作参考，一律自己重算。
- 考试说明、分值、姓名栏忽略；附带的公式表可以作为依据。
- 依据跨几个片段时，pages 把涉及的片段号全部填上。`,
};
const REVIEW_EXAM = '\n注意：资料是试卷，上面的答案可能有错，以你自己的推算为准。如果这道题照抄了卷上的原题（情境和数值都没变），trivial 记为 true。';
export const KINDS = ['slides', ...Object.keys(KIND_TEXT)];
const forKind = (text, kind) => kind in KIND_TEXT
  ? text.replaceAll('课件的页面图片', '资料的片段图片').replaceAll('课件页面图片', '资料片段图片').replaceAll('课件', '资料').replaceAll('页面', '片段').replaceAll('页号', '片段号') : text;
export const imageLabel = (no, kind) => kind in KIND_TEXT ? `【片段 ${no}】` : `【第 ${no} 页】`;

export function genPrompt(n, level, avoid = [], kind = 'slides') {
  return fill(forKind(GEN, kind), {
    n: String(n),
    level: forKind(LEVEL_TEXT[level] || LEVEL_TEXT.混合, kind),
    // chains 用字符串数组：原来的对象写法模型常漏掉 "steps": 键，整块 JSON 作废
    chain_field: level === '高阶' ? '"chains":["A：第一步→第二步", ... 共 5 条],' : '',
    avoid: (kind in KIND_TEXT ? `\n${KIND_TEXT[kind]}\n` : '') + (avoid.length ? `\n以下考点已经出过，换别的考点：${avoid.join('；')}\n` : ''),
  });
}

export function reviewPrompt(question, level, kind = 'slides') {
  const strict = level in LEVELS;
  return fill(forKind(REVIEW, kind), { question, steps_rule: (kind === 'exam' ? REVIEW_EXAM : '') + (strict ? '\n' + STEPS_RULE : ''), steps_field: strict ? ',"steps":1' : '' });
}

export const blindPrompt = question => fill(BLIND, { question });

export function publicText(q, options, withKey) {
  const lines = ['题干：' + q.stem];
  for (const o of options) {
    lines.push(`${o.id}. ${o.content}`);
    if (withKey) lines.push(`   拟定：${o.isCorrect ? '正确' : '错误'}；解析：${o.explanation}`);
  }
  return lines.join('\n');
}

const N_COMMANDS = new Set(['nabla', 'neq', 'ne', 'nu', 'not', 'notin', 'neg']);

/** 解析模型输出的 JSON：去掉围栏与前后废话，补好 LaTeX 反斜杠和字符串里的裸换行。 */
export function parseJson(content) {
  const text = String(content || '');
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('没有 JSON');
  const escaped = text.slice(start, end + 1).replace(/\\\\|\\"|\\\/|\\u[0-9a-fA-F]{4}|\\([a-zA-Z]*)|\\/g, (s, word) => {
    if (s === '\\\\' || s === '\\"' || s === '\\/' || (s.startsWith('\\u') && s.length === 6)) return s;
    if (word && word.startsWith('n') && !N_COMMANDS.has(word)) return s; // 真正的换行
    return '\\' + s; // \beta、\frac、\( 等补成合法转义
  });
  let out = '', inString = false;
  for (let i = 0; i < escaped.length; i++) {
    const c = escaped[i];
    if (inString && c === '\\') { out += c + escaped[++i]; continue; }
    if (c === '"') inString = !inString;
    out += inString && c < ' ' ? '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0') : c;
  }
  return JSON.parse(out);
}

/** 结构检查。返回问题或 null。 */
export function checkShape(q, validPages) {
  const opts = q?.options;
  if (!Array.isArray(opts) || opts.map(o => o?.id).join('') !== LETTERS) return '选项须为 A–E';
  if (opts.some(o => typeof o.isCorrect !== 'boolean' || !String(o.content ?? '').trim() || !String(o.explanation ?? '').trim())) return '选项字段不全';
  const right = opts.filter(o => o.isCorrect).length;
  if (right < 1 || right > 4) return '正确项个数不是 1–4';
  if (!String(q.stem ?? '').trim() || !Array.isArray(q.pages) || !q.pages.length || !q.pages.every(p => validPages.has(p))) return '题干或页号不合格';
  return null;
}

export function shuffled(options, random = Math.random) {
  const list = [...options];
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list.map((o, i) => ({ ...o, id: LETTERS[i] }));
}

/** 盲做与复核都通过才算数；返回不通过原因列表。层级不符的选项超过 tolerance 个即不通过。 */
export function judge(options, blind, review, level, tolerance = 1) {
  const bad = [];
  const key = options.filter(o => o.isCorrect).map(o => o.id).join('');
  const picked = [...new Set(Array.isArray(blind?.selected) ? blind.selected : [])].sort().join('');
  if (picked !== key) bad.push(`盲做选 ${picked}，答案键 ${key}`);
  if (String(blind?.ambiguity ?? '').trim()) bad.push('盲做报歧义');
  const got = new Map((Array.isArray(review?.options) ? review.options : []).map(o => [o?.id, o]));
  for (const o of options) {
    const v = got.get(o.id);
    if (!v) bad.push('复核缺选项 ' + o.id);
    else if (v.truth !== o.isCorrect) bad.push(`复核认为 ${o.id} 对错与答案键不符`);
    else if (v.explanation_ok !== true) bad.push(o.id + ' 解析有误');
  }
  if (level in LEVELS) {
    const off = options.filter(o => !(Number.isInteger(got.get(o.id)?.steps) && LEVELS[level](got.get(o.id).steps)));
    if (off.length > tolerance) bad.push(`层级不符：${off.map(o => o.id).join('')} 不是${level}`);
  }
  if (review?.self_contained !== true) bad.push('题干不自足');
  for (const [k, name] of [['ambiguous', '有歧义'], ['redundant', '重复或泄题'], ['trivial', '不值得练']]) {
    if (review?.[k] !== false) bad.push(name);
  }
  return bad;
}

/** 按顺序把出题单位（PPT 的页、笔记的片段、试卷的题）分块，返回序号（从 1 起）的二维数组。不跨文件；同一道题（group 相同）尽量不拆开。 */
export function blocksOf(units) {
  const blocks = [];
  let block = [];
  const close = () => { if (block.length) blocks.push(block); block = []; };
  for (let i = 0; i < units.length; i++) {
    const u = units[i], prev = units[i - 1];
    if (prev && prev.file !== u.file) close();
    if (block.length >= PAGES_PER_CHUNK) close();
    else if (block.length && u.group !== undefined && u.group !== prev.group) {
      let size = 1;
      while (units[i + size]?.file === u.file && units[i + size].group === u.group) size++;
      if (size <= PAGES_PER_CHUNK && block.length + size > PAGES_PER_CHUNK) close();
    }
    block.push(i + 1);
  }
  close();
  return blocks;
}

/**
 * 从分好的块里挑出本次要用的几块（均匀铺满整份资料），并给每块分题量。
 * used 是之前轮次用过的块序号，优先换没用过的。
 */
export function plan(blocks, want, used = new Set()) {
  const count = Math.min(blocks.length, Math.max(1, Math.ceil(want / 2)));
  let pool = blocks.map((_, i) => i).filter(i => !used.has(i));
  if (pool.length < count) pool = blocks.map((_, i) => i);
  const each = Math.max(1, Math.min(4, Math.ceil(want / count)));
  return Array.from({ length: count }, (_, i) => {
    const index = pool[Math.floor((i + 0.5) * pool.length / count)];
    return { index, pages: blocks[index], n: each };
  });
}

export class Fatal extends Error {}
export class Stopped extends Error {}

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new Stopped());
  const stop = () => { clearTimeout(t); reject(new Stopped()); };
  const t = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
  signal?.addEventListener('abort', stop, { once: true });
});

export function limiter(max) {
  let active = 0;
  const queue = [];
  return async task => {
    if (active >= max) await new Promise(r => queue.push(r));
    else active++;
    try { return await task(); }
    finally {
      if (queue.length) queue.shift()(); // 名额直接交给下一个
      else active--;
    }
  };
}

/** OpenAI 兼容网关调用：按角色限并发、瞬时错误重试、额度预留不足时等在途请求结算。 */
export function createClient({ baseUrl, apiKey, roles, fetch: fetcher = globalThis.fetch, wait = 8000, timeout = 240000 }) {
  const limits = Object.fromEntries(Object.entries(roles).map(([k, v]) => [k, limiter(v.concurrency)]));
  const inflight = {};

  async function request(cfg, body, signal) {
    const controller = new AbortController();
    const stop = () => controller.abort();
    signal?.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(stop, timeout);
    inflight[cfg.model] = (inflight[cfg.model] || 0) + 1;
    try {
      const res = await fetcher(baseUrl + '/chat/completions', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' },
        body, signal: controller.signal,
      });
      return { status: res.status, text: await res.text() };
    } catch (error) {
      return { status: 0, text: String(error.message || error) };
    } finally {
      inflight[cfg.model]--;
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
  }

  return async function call(role, content, { signal, meter = () => {} } = {}) {
    const cfg = roles[role];
    const payload = {
      model: cfg.model, max_tokens: cfg.max_tokens,
      thinking: { type: cfg.thinking ? 'enabled' : 'disabled' },
      messages: [{ role: 'user', content }],
    };
    if (cfg.effort) payload.reasoning_effort = cfg.effort;
    const body = JSON.stringify(payload);
    return limits[role](async () => {
      let problem = '';
      for (let attempt = 0, waited = 0; attempt < 3;) {
        if (signal?.aborted) throw new Stopped();
        const { status, text } = await request(cfg, body, signal);
        if (signal?.aborted) throw new Stopped();
        let data = null;
        try { data = JSON.parse(text); } catch { /* 非 JSON 错误页 */ }
        meter(data?.usage?.total_tokens || 0);
        const detail = data?.detail?.error || data?.error?.code || data?.error?.type || '';
        if (detail === 'insufficient_tokens') {
          // 网关按 max_tokens 为在途请求预留额度：还有别的在途请求就等它结算
          if (inflight[cfg.model] === 0 && waited >= 2) throw new Fatal(`额度不足（${cfg.model}）`);
          if (++waited > 40) throw new Fatal(`额度不足（${cfg.model}）`);
          await sleep(wait, signal);
          continue;
        }
        if (status === 401 || status === 402 || status === 403) throw new Fatal(`Key 无效或额度用尽（HTTP ${status}）`);
        const answer = data?.choices?.[0]?.message?.content;
        if (status === 200 && answer) {
          try { return parseJson(answer); }
          catch (error) { problem = '模型输出不是合法 JSON：' + error.message; }
        } else problem = `HTTP ${status} ${text.slice(0, 160)}`;
        attempt++;
        if (status === 404 || status === 400) break; // 模型名或参数错，重试无用
        if (attempt < 3) await sleep(wait / 4 * attempt, signal);
      }
      throw new Error(problem);
    });
  };
}
